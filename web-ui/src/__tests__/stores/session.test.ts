import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createComponent, createMemo, createRoot, createSignal, flush, onSettled, Show } from 'solid-js';
import { createPiWebSurface } from '../../hooks/usePiWebSurface';
import { getPiWebStatus } from '../../api/pi-web';
import InitProgress from '../../components/InitProgress';
import ClonePicker from '../../components/github/ClonePicker';

const terminalLifecycle = vi.hoisted(() => ({
  ownedSessionIds: new Set<string>(),
  stoppedCallback: null as ((sessionId: string) => void) | null,
}));

// MOCK-DRIFT RISK: terminalStore is a shallow stub. Real store manages WebSocket
// connections per session/terminal, xterm instances, FitAddon registration, and
// reconnection logic. dispose() in the real store tears down WebSockets and xterm;
// here it's a no-op. sendInputToTerminal writes to the WebSocket in production.
vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    dispose: vi.fn(),
    disposeSession: vi.fn((sessionId: string) => { terminalLifecycle.ownedSessionIds.delete(sessionId); }),
    triggerLayoutResize: vi.fn(),
    ownsSession: vi.fn((sessionId: string) => terminalLifecycle.ownedSessionIds.has(sessionId)),
    registerSessionStoppedCallback: vi.fn((callback: (sessionId: string) => void) => {
      terminalLifecycle.stoppedCallback = callback;
    }),
  },
  sendInputToTerminal: vi.fn(() => false),
  registerProcessNameCallback: vi.fn(),
}));

// MOCK-DRIFT RISK: Overrides polling/timing constants to speed up tests.
// Real values are much larger (e.g. STARTUP_POLL_INTERVAL_MS is ~2000ms).
// Uses importOriginal to preserve non-overridden exports and reduce drift.
vi.mock('../../lib/constants', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    STARTUP_POLL_INTERVAL_MS: 1500,
    MAX_STARTUP_POLL_ERRORS: 10,
    MAX_TERMINALS_PER_SESSION: 6,
  };
});

// MOCK-DRIFT RISK: API client is fully stubbed. Real functions call baseFetch
// which sends HTTP requests with Zod validation, redirect detection, and auth
// headers. Any new API functions added to client.ts must be added here too,
// or tests importing sessionStore will fail with missing exports.
vi.mock('../../api/client', () => ({
  getSessions: vi.fn().mockResolvedValue([]),
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  updateSession: vi.fn(),
  getBatchSessionStatus: vi.fn().mockResolvedValue({ statuses: {} }),
  getSessionAncillaryStatus: vi.fn().mockResolvedValue({ maxSessions: 3 }),
  getStartupStatus: vi.fn(),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  killSession: vi.fn().mockResolvedValue(undefined),
  getPreferences: vi.fn().mockResolvedValue({}),
  updatePreferences: vi.fn().mockResolvedValue({}),
  getR2Status: vi.fn().mockResolvedValue({ ready: false }),
  ensureR2Token: vi.fn().mockResolvedValue({ ready: false }),
}));

vi.mock('../../api/pi-web', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/pi-web')>(),
  getPiWebStatus: vi.fn(),
}));

vi.mock('../../api/storage', () => ({
  recreateAgentConfigs: vi.fn().mockResolvedValue({ success: true, written: [], skipped: [], deleted: [], warnings: [] }),
  upgradeAgentConfigs: vi.fn().mockResolvedValue({ success: true, written: [], skipped: [], deleted: [], warnings: [] }),
}));

vi.mock('../../lib/vault-cache', () => ({
  cleanupSessionVaultCache: vi.fn().mockResolvedValue(undefined),
  sweepOrphanVaultCaches: vi.fn().mockResolvedValue(undefined),
}));

// Import after mocks
import { sessionStore } from '../../stores/session';
import { beginVibeStartWarning, clearVibeStartWarning, getVibeStartWarning } from '../../stores/vibe-start-warnings';
import { cloneAttempt, setCloneAttempt } from '../../stores/clone-attempts';
import { applyMetricsUpdate, getUsageState } from '../../stores/session';
import * as api from '../../api/client';
import * as storageApi from '../../api/storage';
import * as terminal from '../../stores/terminal';
import * as vaultCache from '../../lib/vault-cache';
import {
  MAX_STOP_POLL_ATTEMPTS,
  MAX_STOP_POLL_ERRORS,
  SESSION_POLL_STABLE_MS,
  SESSION_POLL_TRANSITION_MS,
  STOP_POLL_INTERVAL_MS,
} from '../../lib/constants';

// Get typed mocks
const mockGetSessions = vi.mocked(api.getSessions);
const mockCreateSession = vi.mocked(api.createSession);
const mockDeleteSession = vi.mocked(api.deleteSession);
const mockGetBatchSessionStatus = vi.mocked(api.getBatchSessionStatus) as any;
const mockGetSessionAncillaryStatus = vi.mocked(api.getSessionAncillaryStatus);
const mockGetStartupStatus = vi.mocked(api.getStartupStatus);
const mockStopSession = vi.mocked(api.stopSession);
const mockRecreateAgentConfigs = vi.mocked(storageApi.recreateAgentConfigs);
const mockUpgradeAgentConfigs = vi.mocked((storageApi as typeof storageApi & { upgradeAgentConfigs: typeof storageApi.recreateAgentConfigs }).upgradeAgentConfigs);
const mockCleanupSessionVaultCache = vi.mocked(vaultCache.cleanupSessionVaultCache);
const mockSweepOrphanVaultCaches = vi.mocked(vaultCache.sweepOrphanVaultCaches);

// REQ-SESSION-006: User can stop, restart, and delete sessions
// REQ-SESSION-010: Session status observable from dashboard
// REQ-SESSION-012: Wake-loop prevention
// REQ-VAULT-034: Legacy session vault marker cleanup

describe('Session Store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    terminalLifecycle.ownedSessionIds.clear();
    localStorage.clear();
    vi.useFakeTimers();

    // Default mock implementations
    mockGetSessions.mockResolvedValue([]);
    mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
    mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3 });
    mockGetStartupStatus.mockRejectedValue(new Error('Not found'));
    sessionStore.setActiveSession(null);
    sessionStore._resetMissCounters();
    sessionStore._resetStartupGuards();
    sessionStore._resetAuthExpired();
    sessionStore._resetManagedCheckState();
  });

  afterEach(() => {
    vi.useRealTimers();
    sessionStore.stopAllPolling();
  });

  it('allocates and persists distinct tabs during a single settled callback', () => {
    const id = 'settled-tabs';
    const added: Array<string | null> = [];
    const dispose = createRoot(dispose => {
      onSettled(() => {
        sessionStore.initializeTerminalsForSession(id);
        added.push(sessionStore.addTerminalTab(id), sessionStore.addTerminalTab(id));
        sessionStore.setTilingLayout(id, '3-split');
      });
      return dispose;
    });
    try {
      flush();
      expect(added).toEqual(['2', '3']);
      expect(sessionStore.getTabOrder(id)).toEqual(['1', '2', '3']);
      expect(JSON.parse(localStorage.getItem('codeflare:terminalsPerSession')!)[id].tiling)
        .toEqual({ enabled: true, layout: '3-split' });
    } finally {
      dispose();
      sessionStore.cleanupTerminalsForSession(id);
    }
  });

  it('persists each same-turn tab change and retains tabs across catalog replacement', async () => {
    const id = 'same-turn-tabs';
    const saved = () => JSON.parse(localStorage.getItem('codeflare:terminalsPerSession')!)[id];
    sessionStore.initializeTerminalsForSession(id);
    expect(sessionStore.addTerminalTab(id)).toBe('2');
    expect(sessionStore.setTilingLayout(id, '2-split')).toBe(true);
    expect(sessionStore.addTerminalTab(id)).toBe('3');
    expect(saved()).toMatchObject({ activeTabId: '3', tabOrder: ['1', '2', '3'], tiling: { enabled: false } });
    await sessionStore.loadSessions();
    expect(sessionStore.removeTerminalTab(id, '3')).toBe(true);
    expect(saved()).toMatchObject({ activeTabId: '1', tabOrder: ['1', '2'] });
    sessionStore.cleanupTerminalsForSession(id);
    expect(saved()).toBeUndefined();
  });

  describe('running-session repository clone notices', () => {
    const repo = { full_name: 'octocat/hello', name: 'hello', owner: 'octocat', private: false,
      visibility: 'public' as const, default_branch: 'main', updated_at: '2026-01-01T00:00:00Z' };
    let requests: Array<{ path: string; body: unknown; resolve: (response: Response) => void; reject: (error: Error) => void }>;

    beforeEach(async () => {
      requests = [];
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
        requests.push({ path: String(input), body: JSON.parse(String(init?.body)), resolve, reject });
      }));
      mockGetSessions.mockResolvedValue(['clone-a', 'clone-b'].map(id => ({ id, name: id,
        status: 'running' as const, lifecycle: 'running' as const, generation: 1, revision: 1,
        createdAt: '2026-01-01', lastAccessedAt: '2026-01-01' })));
      await sessionStore.loadSessions();
      sessionStore.setActiveSession('clone-b');
    });

    afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

    it('REQ-GITHUB-320 AC6: Dashboard clone notification survives picker dismissal and clears after success', async () => {
      const [pickerOpen, setPickerOpen] = createSignal(true);
      render(() => Show<boolean>({
        keyed: true,
        get when() { return pickerOpen(); },
        get children() { return createComponent(ClonePicker, { repo, onClose: () => setPickerOpen(false) }); },
      }));
      fireEvent.click(screen.getAllByTestId('clone-picker-session-row')
        .find(row => row.getAttribute('data-session-id') === 'clone-a')!);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toMatchObject({ status: 'restoring', repo: repo.full_name });
      expect(requests.map(({ path, body }) => ({ path, body }))).toEqual([
        { path: '/api/github/clone', body: { repo: repo.full_name, sessionId: 'clone-a' } },
      ]);
      expect(screen.queryByRole('dialog', { name: 'Clone repository' })).not.toBeInTheDocument();
      requests[0].resolve(Response.json({ status: 'cloned', path: '/home/user/workspace/hello' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toMatchObject({ status: 'complete', outcome: 'cloned' });
      expect(sessionStore.activeSessionId).toBe('clone-b');
      expect(sessionStore.isSessionInitializing('clone-a')).toBe(false);
      expect(sessionStore.getInitProgressForSession('clone-a')).toBeNull();
      expect(sessionStore.sessions.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: 'clone-a', status: 'running' }, { id: 'clone-b', status: 'running' },
      ]);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeDefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeUndefined();
    });

    it.each(['exists', 'failed', 'network', 'tracking-unconfirmed'] as const)('REQ-GITHUB-320 AC6: %s clone outcomes remain dismissible', async outcome => {
      const pending = sessionStore.cloneRepositoryIntoSession({ repo: repo.full_name, sessionId: 'clone-a' });
      if (outcome === 'network') requests[0].reject(new Error('private transport diagnostic'));
      else requests[0].resolve(Response.json({ code: outcome === 'exists' ? 'CLONE_TARGET_EXISTS'
        : outcome === 'tracking-unconfirmed' ? 'CLONE_TRACKING_UNCONFIRMED' : 'CLONE_FAILED' },
        { status: outcome === 'failed' ? 500 : 409 }));
      const expected = outcome === 'network' ? 'failed' : outcome;
      expect((await pending).outcome).toBe(expected);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toEqual({ status: 'issues', repo: repo.full_name, outcome: expected });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeDefined();
      sessionStore.dismissRepositoryRestore('clone-a');
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeUndefined();
    });

    it('REQ-GITHUB-320 AC7: dismissed and superseded clone responses cannot replace the current notice', async () => {
      const dismissed = sessionStore.cloneRepositoryIntoSession({ repo: 'octocat/dismissed', sessionId: 'clone-a' });
      sessionStore.dismissRepositoryRestore('clone-a');
      requests[0].resolve(Response.json({ status: 'cloned', path: '/workspace/dismissed' }));
      await dismissed;
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeUndefined();

      const old = sessionStore.cloneRepositoryIntoSession({ repo: 'octocat/old', sessionId: 'clone-a' });
      const latest = sessionStore.cloneRepositoryIntoSession({ repo: 'octocat/latest', sessionId: 'clone-a' });
      requests[2].resolve(Response.json({ code: 'CLONE_FAILED' }, { status: 500 }));
      await latest;
      requests[1].resolve(Response.json({ status: 'cloned', path: '/workspace/old' }));
      await old;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toEqual({ status: 'issues', repo: 'octocat/latest', outcome: 'failed' });
    });

    it('REQ-GITHUB-320 AC7: concurrent sessions keep independent clone notifications', async () => {
      const first = sessionStore.cloneRepositoryIntoSession({ repo: repo.full_name, sessionId: 'clone-a' });
      const second = sessionStore.cloneRepositoryIntoSession({ repo: 'octocat/second', sessionId: 'clone-b' });
      requests[0].resolve(Response.json({ status: 'cloned', path: '/workspace/hello' }));
      await first;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sessionStore.repositoryRestoreNotices['clone-a']).toBeUndefined();
      expect(sessionStore.repositoryRestoreNotices['clone-b']).toEqual({ status: 'restoring', repo: 'octocat/second' });
      requests[1].resolve(Response.json({ code: 'CLONE_TARGET_EXISTS' }, { status: 409 }));
      await second;
      expect(sessionStore.repositoryRestoreNotices['clone-b']).toMatchObject({ status: 'issues', outcome: 'exists' });
    });
  });

  describe('loadSessions', () => {
    // Public-store outcomes consumed directly by Dashboard's session-card list.
    const dashboardSession = {
      id: 'dashboard-regression', name: 'Dashboard regression',
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
      status: 'stopped' as const, lifecycle: 'stopped' as const, generation: 1, revision: 2,
    };
    let dashboardFixtureSequence = 0;
    beforeEach(() => {
      // The public store is module-scoped: isolate fixture identity without
      // bypassing lifecycle ordering or adding a test-only reset API.
      dashboardSession.id = `dashreg${++dashboardFixtureSequence}`;
    });
    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      return { promise, resolve, reject };
    }

    describe('REQ-SESSION-006 AC7 / SESSION-012 AC3 / TERM-045 AC6: 4503 is transport evidence, not session authority', () => {
      async function ownedWorkspace() {
        const running = { ...dashboardSession, status: 'running' as const, lifecycle: 'running' as const, revision: 3 };
        const other = { ...running, id: `${running.id}-other` };
        mockGetSessions.mockResolvedValue([running, other]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
          [running.id]: running, [other.id]: other,
        } });
        await sessionStore.loadSessions();
        sessionStore._resetStartupGuards();
        for (const session of [running, other]) {
          sessionStore.initializeTerminalsForSession(session.id);
          terminalLifecycle.ownedSessionIds.add(session.id);
        }
        sessionStore.addTerminalTab(running.id);
        sessionStore.setActiveSession(running.id);
        const savedTabs = JSON.parse(JSON.stringify(sessionStore.getTerminalsForSession(running.id)));
        return { running, other, savedTabs };
      }

      function expectRetained(id: string, otherId: string, savedTabs: unknown) {
        expect(sessionStore.activeSessionId).toBe(id);
        expect(sessionStore.getTerminalsForSession(id)).toEqual(savedTabs);
        expect(terminalLifecycle.ownedSessionIds.has(id)).toBe(true);
        expect(terminalLifecycle.ownedSessionIds.has(otherId)).toBe(true);
        expect(sessionStore.sessions.find(s => s.id === otherId)?.status).toBe('running');
      }

      it.each([
        { generation: 1, revision: 999 },
        { generation: 2, revision: 3 },
      ])('older close cannot dispose accepted generation 2/revision 4 with stale D1 %o', async stale => {
        const { running, other, savedTabs } = await ownedWorkspace();
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [running.id]: { status: 'running', lifecycle: 'running', generation: 2, revision: 4, editorReady: true },
          [other.id]: other,
        } });
        await sessionStore.refreshSessionStatuses();
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [running.id]: { status: 'stopped', lifecycle: 'stopped', ...stale, editorReady: false },
          [other.id]: other,
        } });
        terminalLifecycle.stoppedCallback?.(running.id);
        await vi.advanceTimersByTimeAsync(0);
        expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject({
          status: 'running', lifecycle: 'running', generation: 2, revision: 4, editorReady: true,
        });
        expectRetained(running.id, other.id, savedTabs);
      });

      it('a held close-triggered read cannot overwrite a newer accepted catalog/workspace', async () => {
        const { running, other, savedTabs } = await ownedWorkspace();
        const closeRead = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
        mockGetBatchSessionStatus.mockImplementation(() => closeRead.promise);
        terminalLifecycle.stoppedCallback?.(running.id);
        try {
          await vi.advanceTimersByTimeAsync(0);
          // Before D1 answers, the current workspace must remain alive.
          expect(sessionStore.sessions.find(s => s.id === running.id)?.status).toBe('running');
          expectRetained(running.id, other.id, savedTabs);
          const newer = { ...running, generation: 2, revision: 4, editorReady: true };
          // loadSessions is the existing independent catalog path: concurrent
          // refreshSessionStatuses calls intentionally share one in-flight read.
          mockGetSessions.mockResolvedValueOnce([newer, other]);
          mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: { [running.id]: newer, [other.id]: other } });
          await sessionStore.loadSessions();
          expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject(newer);
          closeRead.resolve({ statuses: {
            [running.id]: { status: 'stopped', lifecycle: 'stopped', generation: 1, revision: 999 },
            [other.id]: other,
          } });
          await vi.advanceTimersByTimeAsync(0);
          expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject(newer);
          expectRetained(running.id, other.id, savedTabs);
          mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
            [running.id]: { ...newer, revision: 5 }, [other.id]: other,
          } });
          await sessionStore.refreshSessionStatuses();
          expect(sessionStore.sessions.find(s => s.id === running.id)?.revision).toBe(5);
          expectRetained(running.id, other.id, savedTabs);
        } finally {
          closeRead.resolve({ statuses: {} });
          await vi.advanceTimersByTimeAsync(0);
        }
      });

      it('failed D1 refresh after 4503 retains lifecycle and workspace until recovery', async () => {
        const { running, other, savedTabs } = await ownedWorkspace();
        mockGetBatchSessionStatus.mockRejectedValueOnce(new Error('D1 unavailable'));
        terminalLifecycle.stoppedCallback?.(running.id);
        await vi.advanceTimersByTimeAsync(0);
        expect(sessionStore.statusUnavailable).toBe(true);
        expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject({ status: 'running', generation: 1, revision: 3 });
        expectRetained(running.id, other.id, savedTabs);
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [running.id]: { ...running, revision: 4 }, [other.id]: other,
        } });
        await sessionStore.refreshSessionStatuses();
        expect(sessionStore.statusUnavailable).toBe(false);
        expect(sessionStore.sessions.find(s => s.id === running.id)?.revision).toBe(4);
        expectRetained(running.id, other.id, savedTabs);
      });

      it('fresh ordered stopped after 4503 disposes only its session and preserves restart tabs', async () => {
        const { running, other, savedTabs } = await ownedWorkspace();
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [running.id]: { status: 'stopped', lifecycle: 'stopped', generation: 1, revision: 4 },
          [other.id]: other,
        } });
        terminalLifecycle.stoppedCallback?.(running.id);
        await vi.advanceTimersByTimeAsync(0);
        expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject({
          status: 'stopped', lifecycle: 'stopped', generation: 1, revision: 4,
        });
        expect(terminalLifecycle.ownedSessionIds.has(running.id)).toBe(false);
        expect(terminalLifecycle.ownedSessionIds.has(other.id)).toBe(true);
        expect(sessionStore.sessions.find(s => s.id === other.id)?.status).toBe('running');
        expect(sessionStore.getTerminalsForSession(running.id)).toEqual(savedTabs);
        expect(sessionStore.activeSessionId).toBe(running.id);
      });
    });

    it('REQ-SESSION-010/012/029: failed status reads retain workspace authority and expose unavailable until recovery', async () => {
      const running = { ...dashboardSession, status: 'running' as const, lifecycle: 'running' as const, revision: 3 };
      mockGetSessions.mockResolvedValueOnce([running]);
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [running.id]: { status: 'running', lifecycle: 'running', generation: 1, revision: 3,
          metrics: { cpu: '12%', mem: '24%', hdd: '2%', syncStatus: 'success' } },
      } });
      await sessionStore.loadSessions();
      sessionStore.initializeTerminalsForSession(running.id);
      terminalLifecycle.ownedSessionIds.add(running.id);
      const tabs = sessionStore.getTerminalsForSession(running.id)?.tabs.map(tab => tab.id);
      mockGetBatchSessionStatus.mockRejectedValueOnce(new Error('D1 read unavailable'));
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.statusUnavailable).toBe(true);
      expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject({ status: 'running', generation: 1, revision: 3 });
      expect(sessionStore.getMetricsForSession(running.id)).toMatchObject({ cpu: '12%', mem: '24%' });
      expect(sessionStore.getTerminalsForSession(running.id)?.tabs.map(tab => tab.id)).toEqual(tabs);
      expect(terminalLifecycle.ownedSessionIds.has(running.id)).toBe(true);
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [running.id]: { status: 'running', lifecycle: 'running', generation: 1, revision: 4 },
      } });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.statusUnavailable).toBe(false);
      expect(sessionStore.sessions.find(s => s.id === running.id)).toMatchObject({ status: 'running', revision: 4 });
      expect(terminalLifecycle.ownedSessionIds.has(running.id)).toBe(true);
    });

    it.each(['catalog', 'status', 'enrichment'] as const)('REQ-SESSION-029: %s authentication failure does not become a lifecycle availability warning', async source => {
      const { ApiError } = await import('../../api/fetch-helper');
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const error = new ApiError('Authentication expired', 401, 'Unauthorized');
      if (source === 'catalog') mockGetSessions.mockRejectedValueOnce(error);
      else mockGetBatchSessionStatus.mockRejectedValueOnce(error);
      if (source === 'status') await sessionStore.refreshSessionStatuses();
      else {
        if (source === 'enrichment') mockGetSessions.mockResolvedValueOnce([dashboardSession]);
        await sessionStore.loadSessions();
      }
      expect(sessionStore.statusUnavailable).toBe(false);
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);
      if (source === 'status') expect(sessionStore.authExpired).toBe(true);
    });

    it('REQ-SESSION-029 AC3: old poll failure cannot replace newer successful catalog availability', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const oldBatch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      mockGetBatchSessionStatus.mockReturnValueOnce(oldBatch.promise);
      const oldPoll = sessionStore.refreshSessionStatuses();
      mockGetSessions.mockResolvedValueOnce([{ ...dashboardSession, revision: 4 }]);
      await sessionStore.loadSessions();
      oldBatch.reject(new Error('Older status read failed'));
      await oldPoll;
      expect(sessionStore.statusUnavailable).toBe(false);
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)?.revision).toBe(4);
    });

    it('REQ-SESSION-029 AC3: old catalog failure cannot replace newer successful poll availability', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const oldList = deferred<Awaited<ReturnType<typeof api.getSessions>>>();
      mockGetSessions.mockReturnValueOnce(oldList.promise);
      const oldLoad = sessionStore.loadSessions();
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [dashboardSession.id]: { status: 'stopped', lifecycle: 'stopped', generation: 1, revision: 5 },
      } });
      await sessionStore.refreshSessionStatuses();
      oldList.reject(new Error('Older catalog read failed'));
      await oldLoad;
      expect(sessionStore.statusUnavailable).toBe(false);
      expect(sessionStore.error).toBeNull();
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)?.revision).toBe(5);
    });

    it('REQ-SESSION-029 AC7: initial authoritative cards appear before pending batch and ancillary reads', async () => {
      mockGetSessions.mockResolvedValueOnce([]);
      await sessionStore.loadSessions();
      const batch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      const ancillary = deferred<api.SessionAncillaryStatus>();
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      mockGetBatchSessionStatus.mockReturnValueOnce(batch.promise);
      mockGetSessionAncillaryStatus.mockReturnValueOnce(ancillary.promise);
      const loading = sessionStore.loadSessions();
      await vi.waitFor(() => {
        expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);
        expect(sessionStore.loading).toBe(false);
      });
      batch.resolve({ statuses: {} });
      await loading; // Ancillary is still unresolved: it cannot own catalog readiness.
      ancillary.resolve({ maxSessions: 3 });
      await sessionStore.refreshSessionAncillaryStatus();
    });

    it('REQ-ENTERPRISE-323: checks status after a poll already in flight when retry settles', async () => {
      const halted = deferred<api.SessionAncillaryStatus>();
      const running = deferred<api.SessionAncillaryStatus>();
      mockGetSessionAncillaryStatus.mockReturnValueOnce(halted.promise).mockReturnValueOnce(running.promise);
      const poll = sessionStore.refreshSessionAncillaryStatus();
      const retryRefresh = sessionStore.refreshSessionAncillaryStatus({ afterCurrent: true });
      const timestamp = '2026-11-21T14:23:45.678Z';
      halted.resolve({ maxSessions: 3, bucketMigrating: true, bucketMigrationHaltedAt: timestamp });
      await poll;
      expect(sessionStore.bucketMigrationHaltedAt).toBe(timestamp);

      running.resolve({ maxSessions: 3, bucketMigrating: true });
      await retryRefresh;
      expect(sessionStore.bucketMigrationHaltedAt).toBeNull();
      expect(sessionStore.bucketMigrating).toBe(true);
    });

    it.each(['starting', 'unreachable', 'stopping', 'running', 'stopped'] as const)(
      'REQ-SESSION-010 AC6: %s uses its transition or stable polling cadence', async status => {
        const baseline = { ...dashboardSession, status, lifecycle: status, generation: 2, revision: 8 };
        mockGetSessions.mockResolvedValueOnce([baseline]);
        await sessionStore.loadSessions();
        await sessionStore.refreshSessionAncillaryStatus();
        sessionStore.stopSessionListPolling();
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [baseline.id]: { status, lifecycle: status, generation: 2, revision: 9 },
        } });
        const interval = ['starting', 'unreachable', 'stopping'].includes(status) ? SESSION_POLL_TRANSITION_MS : SESSION_POLL_STABLE_MS;
        sessionStore.startSessionListPolling();
        try {
          await vi.advanceTimersByTimeAsync(interval - 1);
          expect(sessionStore.sessions.find(session => session.id === baseline.id)?.revision).toBe(8);
          await vi.advanceTimersByTimeAsync(1);
          expect(sessionStore.sessions.find(session => session.id === baseline.id)?.revision).toBe(9);
        } finally { sessionStore.stopSessionListPolling(); }
      },
    );

    it('REQ-SESSION-010/029 AC6: hidden polling pauses and repeated visible refreshes remain serialized', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      sessionStore.stopSessionListPolling();
      const descriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      const visibility = (value: 'hidden' | 'visible') => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      const pending = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      try {
        visibility('hidden');
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
          [dashboardSession.id]: { status: 'stopped', generation: 1, revision: 9 },
        } });
        sessionStore.startSessionListPolling();
        await vi.advanceTimersByTimeAsync(2 * SESSION_POLL_STABLE_MS);
        expect(sessionStore.sessions.find(session => session.id === dashboardSession.id)?.revision).toBe(2);
        mockGetBatchSessionStatus.mockReturnValueOnce(pending.promise).mockResolvedValue({ statuses: {} });
        visibility('visible'); visibility('visible'); visibility('visible');
        await vi.advanceTimersByTimeAsync(SESSION_POLL_STABLE_MS);
        expect(sessionStore.sessions.some(session => session.id === dashboardSession.id)).toBe(true);
        pending.resolve({ statuses: {} });
        await sessionStore.refreshSessionStatuses();
        sessionStore.stopSessionListPolling();
        expect(sessionStore.sessions.some(session => session.id === dashboardSession.id)).toBe(true);
        await sessionStore.refreshSessionStatuses();
        expect(sessionStore.sessions.some(session => session.id === dashboardSession.id)).toBe(true);
        await sessionStore.refreshSessionStatuses();
        expect(sessionStore.sessions.some(session => session.id === dashboardSession.id)).toBe(false);
      } finally {
        pending.resolve({ statuses: {} });
        sessionStore.stopSessionListPolling();
        if (descriptor) Object.defineProperty(document, 'visibilityState', descriptor);
        else Reflect.deleteProperty(document, 'visibilityState');
      }
    });

    it('REQ-SESSION-010 AC7: failed ancillary lookup preserves last-good fields and recovery replaces them', async () => {
      const { storageStore } = await import('../../stores/storage');
      const before: api.SessionAncillaryStatus = { maxSessions: 7,
        storageStats: { totalFiles: 5, totalFolders: 2, totalSizeBytes: 2048 },
        usage: { dailySeconds: 3, monthlySeconds: 30, monthlyQuotaSeconds: 600, tier: 'advanced' },
        managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: false,
        managedReleaseProgress: { phase: 'writing', completed: 2, total: 7 },
        bucketMigrating: true, bucketMigrationPending: true, bucketMigrationPercent: 25 };
      mockGetSessionAncillaryStatus.mockResolvedValueOnce(before);
      await sessionStore.refreshSessionAncillaryStatus();
      mockGetSessionAncillaryStatus.mockRejectedValueOnce(new Error('Ancillary unavailable'));
      await expect(sessionStore.refreshSessionAncillaryStatus()).rejects.toThrow('Ancillary unavailable');
      expect(sessionStore.maxSessions).toBe(7);
      expect(storageStore.stats).toEqual(before.storageStats);
      expect(getUsageState()).toEqual({ monthlySeconds: 30, monthlyQuotaSeconds: 600 });
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(sessionStore.managedReleaseProgress).toEqual(before.managedReleaseProgress);
      expect([sessionStore.bucketMigrating, sessionStore.bucketMigrationPending, sessionStore.bucketMigrationPercent]).toEqual([true, true, 25]);
      mockGetSessionAncillaryStatus.mockResolvedValueOnce({ maxSessions: 4,
        storageStats: { totalFiles: 6, totalFolders: 2, totalSizeBytes: 4096 },
        usage: { dailySeconds: 4, monthlySeconds: 40, monthlyQuotaSeconds: 900, tier: 'advanced' } });
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.maxSessions).toBe(4);
      expect(storageStore.stats).toMatchObject({ totalSizeBytes: 4096 });
      expect(getUsageState()).toEqual({ monthlySeconds: 40, monthlyQuotaSeconds: 900 });
      expect(sessionStore.managedReleaseStatus).toBeNull();
      expect(sessionStore.managedReleaseProgress).toBeNull();
      expect([sessionStore.bucketMigrating, sessionStore.bucketMigrationPending, sessionStore.bucketMigrationPercent]).toEqual([false, false, null]);
    });

    it('REQ-SESSION-029 AC4/AC5: pending then failed refresh retains last valid cards and tabs', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      sessionStore.initializeTerminalsForSession(dashboardSession.id);
      const tabs = sessionStore.getTerminalsForSession(dashboardSession.id)?.tabs.map(tab => tab.id);
      const list = deferred<Awaited<ReturnType<typeof api.getSessions>>>();
      mockGetSessions.mockReturnValueOnce(list.promise);
      mockGetBatchSessionStatus.mockRejectedValueOnce(new Error('status unavailable'));
      mockGetSessionAncillaryStatus.mockRejectedValueOnce(new Error('metadata unavailable'));
      const loading = sessionStore.loadSessions();
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);
      list.reject(new Error('catalog unavailable'));
      await loading;
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);
      expect(sessionStore.getTerminalsForSession(dashboardSession.id)?.tabs.map(tab => tab.id)).toEqual(tabs);
      expect(sessionStore.error).toBe('catalog unavailable');
    });

    it('REQ-SESSION-029 AC7: slow ancillary work cannot hold a newer lifecycle projection', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const ancillary = deferred<api.SessionAncillaryStatus>();
      mockGetSessionAncillaryStatus.mockReturnValueOnce(ancillary.promise);
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [dashboardSession.id]: { status: 'unreachable', lifecycle: 'unreachable', generation: 1, revision: 3 },
      } });
      const polling = sessionStore.refreshSessionStatuses(true);
      await vi.waitFor(() => expect(sessionStore.sessions.find(s => s.id === dashboardSession.id))
        .toMatchObject({ status: 'unreachable', revision: 3 }));
      await polling;
      ancillary.reject(new Error('metadata unavailable'));
      await sessionStore.refreshSessionAncillaryStatus().catch(() => undefined);
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)?.status).toBe('unreachable');
      expect(sessionStore.statusUnavailable).toBe(false);
    });

    it('REQ-SESSION-010 AC7: forced metadata refresh is preserved when joining pending status work', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const batch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      const ancillary = deferred<api.SessionAncillaryStatus>();
      mockGetBatchSessionStatus.mockReturnValueOnce(batch.promise);
      mockGetSessionAncillaryStatus.mockReturnValueOnce(ancillary.promise);
      const scheduled = sessionStore.refreshSessionStatuses();
      const forced = sessionStore.refreshSessionStatuses(true);
      ancillary.resolve({ maxSessions: 7 });
      await vi.waitFor(() => expect(sessionStore.maxSessions).toBe(7));
      batch.resolve({ statuses: { [dashboardSession.id]: dashboardSession } });
      await Promise.all([scheduled, forced]);
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);
    });

    it('REQ-SESSION-029 AC2: batch absence captured before a newer catalog cannot remove its cards', async () => {
      mockGetSessions.mockResolvedValue([dashboardSession]);
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();
      const oldBatch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      mockGetBatchSessionStatus.mockReturnValueOnce(oldBatch.promise);
      const polling = sessionStore.refreshSessionStatuses();
      await sessionStore.loadSessions();
      oldBatch.resolve({ statuses: {} });
      await polling;
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject(dashboardSession);

      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      for (let miss = 0; miss < 2; miss++) {
        await sessionStore.refreshSessionStatuses();
        expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(true);
      }
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(false);
    });

    it('REQ-SESSION-029 AC6: overlapping visibility refreshes count one successful absence, not three', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const batch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      mockGetBatchSessionStatus.mockReturnValue(batch.promise);
      const refreshes = [sessionStore.refreshSessionStatuses(), sessionStore.refreshSessionStatuses(), sessionStore.refreshSessionStatuses()];
      batch.resolve({ statuses: {} });
      await Promise.all(refreshes);
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(true);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(true);
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(false);
    });

    it('REQ-SESSION-029 AC4/AC5: failed batch reads do not count toward confirmed removal', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {} });
      await sessionStore.refreshSessionStatuses();
      mockGetBatchSessionStatus.mockRejectedValue(new Error('status unavailable'));
      for (let i = 0; i < 3; i++) await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(true);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(true);
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(false);
    });

    it('REQ-SESSION-029 AC2/AC5: an old batch cannot restore a successfully deleted card', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      const batch = deferred<Awaited<ReturnType<typeof api.getBatchSessionStatus>>>();
      mockGetBatchSessionStatus.mockReturnValueOnce(batch.promise);
      const polling = sessionStore.refreshSessionStatuses();
      mockDeleteSession.mockResolvedValueOnce(undefined);
      await sessionStore.deleteSession(dashboardSession.id);
      batch.resolve({ statuses: { [dashboardSession.id]: { status: 'running', generation: 1, revision: 3 } } });
      await polling;
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(false);
    });

    it.each(['create', 'delete'] as const)('REQ-SESSION-029 AC2: an older catalog cannot undo successful %s', async (mutation) => {
      mockGetSessions.mockResolvedValueOnce(mutation === 'delete' ? [dashboardSession] : []);
      await sessionStore.loadSessions();
      const list = deferred<Awaited<ReturnType<typeof api.getSessions>>>();
      mockGetSessions.mockReturnValueOnce(list.promise);
      const loading = sessionStore.loadSessions();
      if (mutation === 'create') {
        mockCreateSession.mockResolvedValueOnce(dashboardSession);
        await sessionStore.createSession(dashboardSession.name);
      } else {
        mockDeleteSession.mockResolvedValueOnce(undefined);
        await sessionStore.deleteSession(dashboardSession.id);
      }
      list.resolve(mutation === 'delete' ? [dashboardSession] : []);
      await loading;
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(mutation === 'create');
      expect(sessionStore.loading).toBe(false);
    });

    it('REQ-SESSION-029 AC2: accepted authoritative empty catalog still removes an unowned card', async () => {
      mockGetSessions.mockResolvedValueOnce([dashboardSession]);
      await sessionStore.loadSessions();
      mockGetSessions.mockResolvedValueOnce([]);
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.some(s => s.id === dashboardSession.id)).toBe(false);
    });

    it.each(['poll', 'load'] as const)('REQ-SESSION-029 AC1/AC2: stale %s batch readiness and metrics cannot overwrite a newer projection', async (source) => {
      mockGetSessions.mockResolvedValueOnce([{ ...dashboardSession, editorReady: true }]);
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [dashboardSession.id]: { status: 'stopped', generation: 1, revision: 2, editorReady: true, metrics: { cpu: '20%' } },
      } });
      await sessionStore.loadSessions();
      mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
        [dashboardSession.id]: { status: 'running', generation: 1, revision: 1, editorReady: false, metrics: { cpu: '99%' } },
      } });
      if (source === 'poll') await sessionStore.refreshSessionStatuses();
      else {
        mockGetSessions.mockResolvedValueOnce([{ ...dashboardSession, editorReady: true }]);
        await sessionStore.loadSessions();
      }
      expect(sessionStore.sessions.find(s => s.id === dashboardSession.id)).toMatchObject({ status: 'stopped', revision: 2, editorReady: true });
      expect(sessionStore.getMetricsForSession(dashboardSession.id)?.cpu).toBe('20%');
    });

    it.each([{ generation: 4, revision: 7 }, { generation: 3, revision: 99 }])(
      'REQ-SESSION-029 AC2: stale catalog $generation/$revision preserves the complete newer session metadata', async older => {
        const current = { ...dashboardSession, name: 'Current name', status: 'running' as const, lifecycle: 'running' as const,
          generation: 4, revision: 8, workspace: 'terminal' as const, terminalMode: 'classic' as const,
          lastAccessedAt: '2026-11-09T12:00:00Z', lastActiveAt: '2026-11-09T12:00:00Z',
          editorReady: true, tabConfig: [{ id: '1', command: 'pi', label: 'Current tab' }] };
        mockGetSessions.mockResolvedValueOnce([current]);
        await sessionStore.loadSessions();
        sessionStore.initializeTerminalsForSession(current.id);
        terminalLifecycle.ownedSessionIds.add(current.id);
        const before = JSON.parse(JSON.stringify(sessionStore.sessions.find(session => session.id === current.id)));
        const tabs = sessionStore.getTerminalsForSession(current.id)?.tabs.map(tab => ({ ...tab }));
        const discovered = { ...dashboardSession, id: `${current.id}-new`, name: 'Newly discovered', generation: 1, revision: 1 };
        mockGetSessions.mockResolvedValueOnce([{ ...current, ...older, name: 'Old name', status: 'stopped', lifecycle: 'stopped',
          lastAccessedAt: '2026-11-08T12:00:00Z', lastActiveAt: '2026-11-08T12:00:00Z', editorReady: false,
          tabConfig: [{ id: '1', command: 'bash', label: 'Old tab' }] }, discovered]);
        await sessionStore.loadSessions();
        expect(sessionStore.sessions.find(session => session.id === current.id)).toEqual(before);
        expect(sessionStore.sessions.find(session => session.id === discovered.id)).toMatchObject(discovered);
        expect(sessionStore.getTerminalsForSession(current.id)?.tabs.map(tab => ({ ...tab }))).toEqual(tabs);
        expect(terminalLifecycle.ownedSessionIds.has(current.id)).toBe(true);
      },
    );

    it.each([8, 9])('REQ-SESSION-029 AC1: equal or newer catalog revision %s still updates current metadata', async revision => {
      const current = { ...dashboardSession, generation: 4, revision: 8 };
      mockGetSessions.mockResolvedValueOnce([current]);
      await sessionStore.loadSessions();
      const accepted = { ...current, name: 'Accepted name', lastAccessedAt: '2026-11-09T13:00:00Z', revision,
        tabConfig: [{ id: '1', command: 'bash', label: 'Accepted tab' }] };
      mockGetSessions.mockResolvedValueOnce([accepted]);
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.find(session => session.id === current.id)).toMatchObject(accepted);
    });

    it.each(['list', 'list+batch', 'poll'] as const)(
      'REQ-SESSION-012 AC3/AC6: persisted stopping converges to stopped through %s status', async (source) => {
        const base = { id: `d1-stopping-${source}`, name: 'Stopping', createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' };
        mockGetSessions.mockResolvedValue([{ ...base, status: 'stopping', lifecycle: 'stopping', generation: 2, revision: 3 }] as never);
        await sessionStore.loadSessions();
        expect(sessionStore.sessions.find(s => s.id === base.id)?.status).toBe('stopping');
        // A lingering terminal cannot veto a D1-confirmed stop of a persisted transition.
        sessionStore.initializeTerminalsForSession(base.id);
        const tabs = sessionStore.getTerminalsForSession(base.id)?.tabs.map((tab) => tab.id);
        terminalLifecycle.ownedSessionIds.add(base.id);
        if (source === 'list') {
          mockGetSessions.mockResolvedValueOnce([{ ...base, status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 }] as never);
          await sessionStore.loadSessions();
        } else {
          mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
            [base.id]: { status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 },
          } });
          if (source === 'list+batch') await sessionStore.loadSessions();
          else await sessionStore.refreshSessionStatuses();
        }
        expect(sessionStore.sessions.find(s => s.id === base.id)).toMatchObject({ status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 });
        expect(terminal.terminalStore.ownsSession?.(base.id)).toBe(false);
        expect(sessionStore.getTerminalsForSession(base.id)?.tabs.map((tab) => tab.id)).toEqual(tabs);
      },
    );

    it.each(['poll', 'load'] as const)('REQ-SESSION-010 AC3 / REQ-SESSION-012 AC6: newer D1 stopped supersedes running transport ownership through %s', async (source) => {
      const base = { id: `d1-running-${source}`, name: 'Running', createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' };
      mockGetSessions.mockResolvedValue([{ ...base, status: 'running', lifecycle: 'running', generation: 2, revision: 3 }] as never);
      await sessionStore.loadSessions();
      sessionStore.initializeTerminalsForSession(base.id);
      const tabs = sessionStore.getTerminalsForSession(base.id)?.tabs.map((tab) => tab.id);
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      terminalLifecycle.ownedSessionIds.add(base.id);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        [base.id]: { status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 },
      } });

      if (source === 'poll') await sessionStore.refreshSessionStatuses();
      else await sessionStore.loadSessions();

      expect(sessionStore.sessions.find(s => s.id === base.id)).toMatchObject({ status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 });
      expect(terminal.terminalStore.ownsSession?.(base.id)).toBe(false);
      expect(sessionStore.getTerminalsForSession(base.id)?.tabs.map((tab) => tab.id)).toEqual(tabs);
    });

    it('REQ-SESSION-012 AC6: newer running batch overrides a listed stop without ending transport ownership', async () => {
      const base = { id: 'd1-stop-order', name: 'Ordering', createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' };
      mockGetSessions.mockResolvedValueOnce([{ ...base, status: 'stopping', lifecycle: 'stopping', generation: 2, revision: 3 }] as never)
        .mockResolvedValueOnce([{ ...base, status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 4 }] as never);
      await sessionStore.loadSessions();
      terminalLifecycle.ownedSessionIds.add(base.id);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        [base.id]: { status: 'running', lifecycle: 'running', generation: 2, revision: 5 },
      } });
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.find(s => s.id === base.id)).toMatchObject({ status: 'running', revision: 5 });
      expect(terminal.terminalStore.ownsSession?.(base.id)).toBe(true);
    });

    it.each(['starting', 'unreachable', 'running'] as const)(
      'REQ-SESSION-010 AC3 / REQ-SESSION-012 AC6: D1 %s supersedes stale local stopped when batch is unavailable', async (lifecycle) => {
        const base = { id: 'd1-recovery', name: 'Recovery', createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' };
        mockGetSessions.mockResolvedValueOnce([{ ...base, status: 'stopped', lifecycle: 'stopped', generation: 2, revision: 3 }] as never)
          .mockResolvedValueOnce([{ ...base, status: lifecycle, lifecycle, generation: 3, revision: 4 }] as never);
        await sessionStore.loadSessions();
        mockGetBatchSessionStatus.mockRejectedValue(new Error('batch unavailable'));
        await sessionStore.loadSessions();
        expect(sessionStore.sessions.find(s => s.id === base.id)).toMatchObject({ status: lifecycle, lifecycle, generation: 3, revision: 4 });
      },
    );

    it('REQ-SESSION-012 AC6: stale list cannot overwrite a newer local generation and revision', async () => {
      const base = { id: 'd1-newer', name: 'Newer', createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' };
      mockGetSessions.mockResolvedValueOnce([{ ...base, status: 'running', lifecycle: 'running', generation: 8, revision: 12 }] as never)
        .mockResolvedValueOnce([{ ...base, status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 99 }] as never);
      await sessionStore.loadSessions();
      mockGetBatchSessionStatus.mockRejectedValue(new Error('batch unavailable'));
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.find(s => s.id === base.id)).toMatchObject({ status: 'running', lifecycle: 'running', generation: 8, revision: 12 });
    });

    it('should load sessions from API', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Test Session 1',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
        {
          id: 'session-2',
          name: 'Test Session 2',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        usage: { dailySeconds: 12, monthlySeconds: 321, monthlyQuotaSeconds: 600, tier: 'advanced' },
      });

      await sessionStore.loadSessions();

      expect(sessionStore.sessions.length).toBe(2);
      expect(sessionStore.sessions[0].id).toBe('session-1');
      expect(sessionStore.sessions[1].id).toBe('session-2');
      expect(mockGetBatchSessionStatus).toHaveBeenCalledWith();
      expect(mockGetSessionAncillaryStatus).toHaveBeenCalledWith();
      expect(getUsageState()).toEqual({ monthlySeconds: 321, monthlyQuotaSeconds: 600 });
    });

    it('sweeps orphan Vault caches after an authoritative session-list fetch succeeds', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Test Session 1',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
        {
          id: 'session-2',
          name: 'Test Session 2',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);

      await sessionStore.loadSessions();

      expect(mockSweepOrphanVaultCaches).toHaveBeenCalledWith(['session-1', 'session-2']);
    });

    it('does not sweep Vault caches when the session-list fetch fails', async () => {
      mockGetSessions.mockRejectedValue(new Error('Network error'));

      await sessionStore.loadSessions();

      expect(mockSweepOrphanVaultCaches).not.toHaveBeenCalled();
    });

    it('should set loading state during fetch', async () => {
      let resolvePromise: (value: any) => void;
      mockGetSessions.mockReturnValue(
        new Promise((resolve) => {
          resolvePromise = resolve;
        })
      );

      const loadPromise = sessionStore.loadSessions();
      expect(sessionStore.loading).toBe(true);

      resolvePromise!([]);
      await loadPromise;

      expect(sessionStore.loading).toBe(false);
    });

    it('should set error on API failure', async () => {
      mockGetSessions.mockRejectedValue(new Error('Network error'));

      await sessionStore.loadSessions();

      expect(sessionStore.error).toBe('Network error');
    });

    it('should use batch status endpoint', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });
      mockGetStartupStatus.mockResolvedValue({
        stage: 'ready',
        progress: 100,
        message: 'Ready',
        details: {
          container: 'container-1',
          bucketName: 'test-bucket',
          path: '/workspace',
        },
      });

      await sessionStore.loadSessions();

      expect(mockGetBatchSessionStatus).toHaveBeenCalled();
    });

    it('REQ-STOR-022 AC2: maps update_pending without invoking reconciliation', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        managedReleaseStatus: 'update_pending',
      } as never);

      await sessionStore.loadSessions();

      expect(sessionStore.managedReleaseStatus).toBe('update_pending');
      expect(mockRecreateAgentConfigs).not.toHaveBeenCalled();
    });

    it('REQ-AGENT-049 AC5 + REQ-AGENT-175 AC5: preserves fast upgrade progress through finalization', async () => {
      let resolveUpgrade: (value: any) => void;
      mockUpgradeAgentConfigs.mockReturnValueOnce(new Promise((resolve) => {
        resolveUpgrade = resolve;
      }));
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        preseedNeedsUpgrade: true,
        managedReleaseStatus: 'upgrading',
      } as never);

      await sessionStore.loadSessions();

      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(mockUpgradeAgentConfigs).toHaveBeenCalledTimes(1);

      resolveUpgrade!({
        success: true, written: [], skipped: [], deleted: [], warnings: [],
        managedReleaseProgress: { phase: 'finalizing', completed: 61, total: 61 },
      });
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(sessionStore.managedReleaseProgress).toEqual({ phase: 'writing', completed: 61, total: 61 });

      mockGetSessionAncillaryStatus.mockResolvedValueOnce({
        maxSessions: 3, managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: false,
        managedReleaseProgress: { phase: 'finalizing', completed: 61, total: 61 },
      } as never);
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.managedReleaseProgress).toEqual({ phase: 'finalizing', completed: 61, total: 61 });

      mockGetSessionAncillaryStatus.mockResolvedValueOnce({
        maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false,
      } as never);
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.managedReleaseStatus).toBe('current');
      expect(sessionStore.managedReleaseProgress).toBeNull();
    });

    it('should recognize running sessions on fresh page load', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Running Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });

      await sessionStore.loadSessions();

      // On fresh load, batch-status says running → session should be recognized as running
      const session = sessionStore.sessions.find(s => s.id === 'session-1');
      expect(session?.status).toBe('running');
    });

    it('should initialize terminals for sessions already known as running', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Running Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });
      mockGetStartupStatus.mockResolvedValue({
        stage: 'ready',
        progress: 100,
        message: 'Ready',
        details: {
          container: 'container-1',
          bucketName: 'test-bucket',
          path: '/workspace',
        },
      });

      // First load — session arrives as 'stopped' (fresh load, no existingStatuses)
      await sessionStore.loadSessions();
      // Simulate user having started the session
      sessionStore.updateSessionStatus('session-1', 'running');
      // Second load — now existingStatuses has 'running', so terminals initialize
      await sessionStore.loadSessions();

      const terminals = sessionStore.getTerminalsForSession('session-1');
      expect(terminals).not.toBeNull();
      expect(terminals!.tabs.length).toBeGreaterThan(0);
    });

    it('REQ-IDE-048 AC2: does not initialize terminal state for a running VS Code session', async () => {
      mockGetSessions.mockResolvedValue([{
        id: 'editor-session',
        name: 'Editor Session',
        workspace: 'vscode',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: { 'editor-session': { status: 'running', ptyActive: false, editorReady: true } },
        maxSessions: 3,
      } as never);

      await sessionStore.loadSessions();

      expect(sessionStore.sessions[0]).toMatchObject({ status: 'running', workspace: 'vscode', editorReady: true });
      expect(sessionStore.getTerminalsForSession('editor-session')).toBeNull();
    });

    it('should keep already-running sessions running regardless of startupStage', async () => {
      const mockSessions = [
        {
          id: 'session-1',
          name: 'Starting Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ];
      mockGetSessions.mockResolvedValue(mockSessions);
      // Even with startupStage 'verifying', a running container should stay 'running'
      // to avoid Terminal unmount/remount loops
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: false, startupStage: 'verifying' },
      }, maxSessions: 3 });

      // First load — fresh page, session arrives as 'stopped'
      await sessionStore.loadSessions();
      // Simulate user started this session
      sessionStore.updateSessionStatus('session-1', 'running');
      // Second load — existingStatuses has 'running', so it stays 'running'
      await sessionStore.loadSessions();

      const session = sessionStore.sessions.find((s: { id: string }) => s.id === 'session-1');
      expect(session?.status).toBe('running');
      expect(sessionStore.isSessionInitializing('session-1')).toBe(false);
    });

    it('REQ-SESSION-029 AC1: stale success cannot overwrite latest batch state', async () => {
      let resolveFirst: (value: any) => void;
      let resolveSecond: (value: any) => void;
      mockGetSessions
        .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
        .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
      mockGetBatchSessionStatus
        .mockResolvedValueOnce({ statuses: {} })
        .mockResolvedValueOnce({ statuses: {} });

      const firstCall = sessionStore.loadSessions();
      const secondCall = sessionStore.loadSessions();

      // Both calls proceed (generation counter allows concurrent calls)
      expect(mockGetSessions).toHaveBeenCalledTimes(2);

      // Resolve second call first (newer generation wins)
      resolveSecond!([{ id: 'session-new', name: 'New', createdAt: 'now', lastAccessedAt: 'now' }]);
      await secondCall;

      // Resolve first call later (stale generation, results discarded)
      resolveFirst!([{ id: 'session-old', name: 'Old', createdAt: 'then', lastAccessedAt: 'then' }]);
      await firstCall;

      // Only the newer generation's sessions should be in state, and only
      // that authoritative result may drive Vault cache sweeping.
      expect(sessionStore.sessions.some(s => s.id === 'session-new')).toBe(true);
      expect(sessionStore.sessions.some(s => s.id === 'session-old')).toBe(false);
      expect(mockSweepOrphanVaultCaches).toHaveBeenCalledTimes(1);
      expect(mockSweepOrphanVaultCaches).toHaveBeenCalledWith(['session-new']);
    });

    it('REQ-SESSION-029 AC3: stale batch-status failure cannot overwrite latest error state', async () => {
      let rejectFirstBatch: (reason: Error) => void;
      mockGetSessions
        .mockResolvedValueOnce([{ id: 'session-old', name: 'Old', createdAt: 'then', lastAccessedAt: 'then' }])
        .mockResolvedValueOnce([{ id: 'session-new', name: 'New', createdAt: 'now', lastAccessedAt: 'now' }]);
      mockGetBatchSessionStatus
        .mockReturnValueOnce(new Promise((_, reject) => { rejectFirstBatch = reject; }))
        .mockResolvedValueOnce({ statuses: {}, maxSessions: 3 });

      const firstCall = sessionStore.loadSessions();
      const secondCall = sessionStore.loadSessions();
      await secondCall;

      rejectFirstBatch!(new Error('stale batch failure'));
      await firstCall;

      expect(sessionStore.error).toBeNull();
      expect(sessionStore.sessions.map((session) => session.id)).toContain('session-new');
      expect(sessionStore.sessions.map((session) => session.id)).not.toContain('session-old');
    });

    it('REQ-SESSION-029 AC2: stale session-list failure cannot overwrite latest error state', async () => {
      let rejectFirstSessions: (reason: Error) => void;
      mockGetSessions
        .mockReturnValueOnce(new Promise((_, reject) => { rejectFirstSessions = reject; }))
        .mockResolvedValueOnce([{ id: 'session-new', name: 'New', createdAt: 'now', lastAccessedAt: 'now' }]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      const firstCall = sessionStore.loadSessions();
      const secondCall = sessionStore.loadSessions();
      await secondCall;

      rejectFirstSessions!(new Error('stale session-list failure'));
      await firstCall;

      expect(sessionStore.error).toBeNull();
      expect(sessionStore.sessions.map((session) => session.id)).toContain('session-new');
    });

    // REQ-AGENT-049: auto-upgrade preseed on stale hash
    it('REQ-STOR-033 AC7: should trigger the automatic upgrade endpoint when preseedNeedsUpgrade is true', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        preseedNeedsUpgrade: true,
      });

      await sessionStore.loadSessions();

      expect(mockUpgradeAgentConfigs).toHaveBeenCalledOnce();
      expect(mockRecreateAgentConfigs).not.toHaveBeenCalled();
    });

    it('should not trigger recreateAgentConfigs when preseedNeedsUpgrade is false', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        preseedNeedsUpgrade: false,
      });

      await sessionStore.loadSessions();

      expect(mockRecreateAgentConfigs).not.toHaveBeenCalled();
    });

    it('should set preseedUpgrading during upgrade and clear after', async () => {
      let resolveRecreate: (value: any) => void;
      mockUpgradeAgentConfigs.mockReturnValue(
        new Promise((resolve) => { resolveRecreate = resolve; })
      );
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        preseedNeedsUpgrade: true,
      });

      const loadPromise = sessionStore.loadSessions();
      await loadPromise;

      // preseedUpgrading should be true while the recreate is pending
      expect(sessionStore.preseedUpgrading).toBe(true);

      resolveRecreate!({ success: true, written: [], skipped: [], deleted: [], warnings: [] });
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
    });

    it('REQ-STOR-037 AC1: blocks a second managed seed action within one page', async () => {
      let finish!: () => void;
      const first = sessionStore.runPreseedUpdate(() => new Promise<void>((resolve) => { finish = resolve; }));

      expect(sessionStore.preseedUpgrading).toBe(true);
      await expect(sessionStore.runPreseedUpdate(async () => undefined))
        .rejects.toThrow('Session environment update already in progress');

      finish();
      await first;
      expect(sessionStore.preseedUpgrading).toBe(false);
    });

    it('REQ-AGENT-049 AC7: should clear preseedUpgrading on failure so dashboard remains usable', async () => {
      mockUpgradeAgentConfigs.mockRejectedValue(new Error('Network failure'));
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        preseedNeedsUpgrade: true,
      });

      await sessionStore.loadSessions();

      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
    });

    it('REQ-AGENT-175 AC5: mirrors managed release progress from ancillary status', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3, managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: false,
        managedReleaseProgress: { phase: 'writing', completed: 25, total: 61 },
      } as any);

      await sessionStore.loadSessions();

      expect((sessionStore as any).managedReleaseProgress).toEqual({ phase: 'writing', completed: 25, total: 61 });
    });

    // REQ-ENTERPRISE-020: mirror the backend Governed Mode migration flag so the New Session
    // button can disable (reusing the Upgrading affordance) while the bucket re-encrypts.
    it('reflects bucketMigrating=true from ancillary-status', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: true });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrating).toBe(true);
    });

    it('clears bucketMigrating when ancillary-status reports it false / absent', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: true });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrating).toBe(true);

      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3 });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrating).toBe(false);
    });

    it('reflects bucketMigrationPending so a deferred Governed Mode flip is surfaced (D1)', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrationPending: true });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrationPending).toBe(true);

      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3 });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrationPending).toBe(false);
    });
  });

  // REQ-ENTERPRISE-021 AC3: the 5s BACKGROUND poll (refreshSessionStatuses), not just the full
  // loadSessions, must mirror the migration flags — otherwise a migration that finishes between full
  // loads leaves the New Session button stuck on "Migrating" until a manual page reload.
  describe('background poll migration flags (REQ-ENTERPRISE-021 AC3)', () => {
    it('clears bucketMigrating on completion via the background poll — no full reload', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: true });
      await sessionStore.loadSessions();
      expect(sessionStore.bucketMigrating).toBe(true);

      // migration finishes; only a background poll runs (NOT loadSessions)
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: false });
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.bucketMigrating).toBe(false);
    });

    it('updates usage from the background poll', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        usage: { dailySeconds: 20, monthlySeconds: 456, monthlyQuotaSeconds: 900, tier: 'advanced' },
      });

      await sessionStore.refreshSessionStatuses();

      expect(getUsageState()).toEqual({ monthlySeconds: 456, monthlyQuotaSeconds: 900 });
    });

    it('mirrors the migration percent from the background poll for the button label', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: true, bucketMigrationPercent: 42 });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.bucketMigrating).toBe(true);
      expect(sessionStore.bucketMigrationPercent).toBe(42);
    });

    it('resets the percent to null when the background poll no longer reports one', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: true, bucketMigrationPercent: 60 });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.bucketMigrationPercent).toBe(60);

      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3, bucketMigrating: false });
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.bucketMigrationPercent).toBeNull();
    });

    it('REQ-AGENT-175 AC5: mirrors managed release progress on transient polling', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        managedReleaseStatus: 'upgrading',
        managedReleaseProgress: { phase: 'writing', completed: 50, total: 61 },
      });

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.managedReleaseProgress).toEqual({ phase: 'writing', completed: 50, total: 61 });
    });

    it('REQ-STOR-040 AC1: checks for a later managed release while status is current', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        managedReleaseStatus: 'current',
      } as never);
      await sessionStore.loadSessions();
      mockGetSessionAncillaryStatus.mockClear();
      vi.advanceTimersByTime(5 * 60 * 1000);

      await sessionStore.refreshSessionStatuses();

      expect(mockGetSessionAncillaryStatus).toHaveBeenCalledWith();
    });

    it('REQ-STOR-040 AC4: a failed ancillary-status call does not consume the managed-release check window', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        managedReleaseStatus: 'current',
      } as never);
      await sessionStore.loadSessions();
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      mockGetSessionAncillaryStatus.mockRejectedValueOnce(new Error('ancillary-status unavailable'));
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.maxSessions).toBe(3);
      expect(sessionStore.managedReleaseStatus).toBe('current');

      mockGetSessionAncillaryStatus.mockResolvedValueOnce({
        maxSessions: 7,
        managedReleaseStatus: 'update_pending',
        preseedNeedsUpgrade: true,
      } as never);
      // No force flag or further time advance: failed checks cannot spend the window.
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.maxSessions).toBe(7);
      expect(sessionStore.managedReleaseStatus).toBe('update_pending');
    });

    it('REQ-STOR-040 AC3: retries the managed-release check after the initial batch request fails', async () => {
      mockGetSessionAncillaryStatus.mockRejectedValueOnce(new Error('ancillary-status unavailable'));
      await sessionStore.loadSessions();

      mockGetSessionAncillaryStatus.mockResolvedValueOnce({
        maxSessions: 3,
        managedReleaseStatus: 'update_pending',
      } as never);
      await sessionStore.refreshSessionStatuses();

      expect(mockGetSessionAncillaryStatus).toHaveBeenNthCalledWith(1);
      expect(mockGetSessionAncillaryStatus).toHaveBeenNthCalledWith(2);
      expect(sessionStore.managedReleaseStatus).toBe('update_pending');
    });

    it('REQ-STOR-040 AC1: an overlapping poll does not duplicate the managed-release check', async () => {
      // A transient status is checked on every poll, so this isolates the in-flight guard
      // from the freshness window and from any stamp an earlier test left behind.
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        managedReleaseStatus: 'update_pending',
      } as never);
      await sessionStore.loadSessions();
      mockGetSessionAncillaryStatus.mockClear();

      let release: (() => void) | undefined;
      mockGetSessionAncillaryStatus.mockImplementationOnce(() => new Promise((resolve) => {
        release = () => resolve({ maxSessions: 3, managedReleaseStatus: 'update_pending' } as never);
      }));

      const first = sessionStore.refreshSessionStatuses();
      const second = sessionStore.refreshSessionStatuses();
      await vi.waitFor(() => expect(mockGetSessionAncillaryStatus).toHaveBeenCalledTimes(1));
      release?.();
      await Promise.all([first, second]);

      expect(mockGetSessionAncillaryStatus).toHaveBeenCalledTimes(1);
    });
  });

  describe('createSession', () => {
    it('should create session and add to state', async () => {
      const newSession = {
        id: 'new-session',
        name: 'New Session',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      };
      mockCreateSession.mockResolvedValue(newSession);

      const result = await sessionStore.createSession('New Session');

      expect(result).not.toBeNull();
      expect(result!.id).toBe('new-session');
      expect(sessionStore.sessions.some((s) => s.id === 'new-session')).toBe(true);
    });

    it('should set session status to stopped initially', async () => {
      const newSession = {
        id: 'new-session',
        name: 'New Session',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      };
      mockCreateSession.mockResolvedValue(newSession);

      await sessionStore.createSession('New Session');

      const session = sessionStore.sessions.find((s) => s.id === 'new-session');
      expect(session?.status).toBe('stopped');
    });

    it('should return null on API failure', async () => {
      mockCreateSession.mockRejectedValue(new Error('Create failed'));

      const result = await sessionStore.createSession('New Session');

      expect(result).toBeNull();
      expect(sessionStore.error).toBe('Create failed');
    });
  });

  describe('createSessionWithClone', () => {
    it.each(['confirmed', 'failed then retried', 'left then returned', 'different generation', 'already running'] as const)(
      'REQ-AGENT-275: only the original successful clone launch can authorize focus (%s)', async scenario => {
        await sessionStore.loadSessions();
        const id = 'abcdef0123456789';
        const repo = 'octocat/hello';
        mockCreateSession.mockResolvedValue({ id, name: 'hello', workspace: 'terminal', agentType: 'pi',
          generation: 0, revision: 0, createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' });
        let complete!: (generation: number) => void;
        let fail!: (message: string) => void;
        vi.mocked(api.startSession).mockImplementation((_id, progress, onComplete, onError) => {
          complete = generation => {
            progress({ stage: 'ready', progress: 100, message: 'Container ready' });
            onComplete(generation, 2, scenario !== 'already running');
          };
          fail = onError;
          return () => {};
        });
        setCloneAttempt(repo, { phase: 'creating', ticket: Symbol() }, 'chat');
        try {
          const creating = sessionStore.createSessionWithClone(repo, 'pi', 'chat');
          await vi.waitFor(() => expect(sessionStore.isSessionInitializing(id)).toBe(true));
          if (scenario === 'failed then retried') {
            fail('Startup failed');
            await expect(creating).resolves.toEqual({ sessionId: id, started: false });
            setCloneAttempt(repo, { phase: 'retrying', sessionId: id }, 'chat');
            const retry = sessionStore.retryCloneStart(id, 'chat');
            complete(1);
            await expect(retry).resolves.toBe(true);
          } else {
            if (scenario === 'left then returned') {
              sessionStore.setActiveSession(null);
              sessionStore.setActiveSession(id);
            }
            complete(scenario === 'different generation' ? 2 : 1);
            await expect(creating).resolves.toEqual({ sessionId: id, started: true });
          }
          expect(sessionStore.getInitProgressForSession(id)?.stage).toBe('ready');
          if (scenario === 'confirmed') {
            expect(sessionStore.freshChatStart).toMatchObject({ id, generation: 1 });
            sessionStore.dismissInitProgressForSession(id);
          }
          expect(sessionStore.freshChatStart).toBeUndefined();
        } finally {
          setCloneAttempt(repo, undefined, 'chat');
          sessionStore.dismissInitProgressForSession(id);
          sessionStore._resetStartupGuards();
          await sessionStore.loadSessions();
        }
      },
    );
    it('REQ-IDE-048 AC2: starts a cloned VS Code session without activating terminal ownership', async () => {
      mockGetSessions.mockResolvedValue([]);
      await sessionStore.loadSessions();
      sessionStore.setActiveSession(null);
      mockCreateSession.mockResolvedValue({
        id: 'clone-editor',
        name: 'hello',
        workspace: 'vscode',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      });
      let completeStart: ((generation: number) => void) | undefined;
      vi.mocked(api.startSession).mockImplementation((_id, _progress, onComplete) => {
        completeStart = onComplete;
        return () => {};
      });

      const creating = sessionStore.createSessionWithClone('octocat/hello', 'pi');
      await vi.waitFor(() => expect(api.startSession).toHaveBeenCalled());

      expect(sessionStore.activeSessionId).toBeNull();
      expect(sessionStore.getTerminalsForSession('clone-editor')).toBeNull();
      completeStart?.(1);
      await creating;

      expect(sessionStore.activeSessionId).toBeNull();
      expect(sessionStore.sessions.find((session) => session.id === 'clone-editor')).toMatchObject({
        status: 'running', workspace: 'vscode', editorReady: true,
      });
      expect(sessionStore.getTerminalsForSession('clone-editor')).toBeNull();
    });

    it('does not report a successful repository launch when Stop cancels Start', async () => {
      const id = 'cancelled-clone';
      mockCreateSession.mockResolvedValue({ id, name: 'hello', workspace: 'vscode',
        generation: 7, revision: 10, createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' });
      let completeRetry!: () => void;
      vi.mocked(api.startSession).mockReturnValueOnce(() => {})
        .mockImplementationOnce((_id, _progress, onComplete) => {
          completeRetry = () => onComplete(8);
          return () => {};
        });
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        [id]: { status: 'stopped', generation: 7, revision: 11 },
      }, maxSessions: 3 });

      const creating = sessionStore.createSessionWithClone('octocat/hello');
      await vi.waitFor(() => expect(sessionStore.isSessionInitializing(id)).toBe(true));
      const stopping = sessionStore.stopSession(id);
      await expect(creating).resolves.toEqual({ sessionId: id, started: false });
      await expect(sessionStore.retryCloneStart(id)).resolves.toBe(false);
      expect(api.startSession).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      await stopping;
      expect(sessionStore.sessions.find(session => session.id === id)?.status).toBe('stopped');
      const retry = sessionStore.retryCloneStart(id);
      completeRetry();
      await expect(retry).resolves.toBe(true);
      expect(sessionStore.sessions.filter(session => session.id === id)).toEqual([
        expect.objectContaining({ status: 'running' }),
      ]);
    });

    it('retains the clone session ID after Start fails and can start that same session', async () => {
      await sessionStore.loadSessions();
      const id = 'failed-clone';
      mockCreateSession.mockResolvedValue({ id, name: 'hello', workspace: 'vscode',
        createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' });
      let failStart!: () => void;
      let completeStart!: () => void;
      vi.mocked(api.startSession)
        .mockImplementationOnce((_id, _progress, _complete, onError) => {
          failStart = () => onError('Startup failed');
          return () => {};
        })
        .mockImplementationOnce((_id, _progress, onComplete) => {
          completeStart = () => onComplete(2);
          return () => {};
        });

      const creating = sessionStore.createSessionWithClone('octocat/hello');
      await vi.waitFor(() => expect(failStart).toBeDefined());
      failStart();
      const result = await creating;
      expect(result).toEqual({ sessionId: id, started: false });
      expect(sessionStore.sessions.find(session => session.id === id)?.status).toBe('error');
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.find(session => session.id === id)).toBeUndefined();
      await expect(sessionStore.retryCloneStart(id)).resolves.toBe(false);
      expect(api.startSession).toHaveBeenCalledTimes(1);
      mockGetSessions.mockResolvedValue([{ id, name: 'hello', workspace: 'vscode',
        createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' }]);
      await sessionStore.loadSessions();
      const retry = sessionStore.retryCloneStart(result!.sessionId);
      await vi.waitFor(() => expect(completeStart).toBeDefined());
      completeStart();
      await retry;
      expect(sessionStore.sessions.filter(session => session.name === 'hello')).toEqual([
        expect.objectContaining({ id, status: 'running' }),
      ]);
    });

    it.each(['confirmed', 'unconfirmed', 'unconfirmed in Code'])('replaces a saved clone warning when picker Retry Start is %s', async outcome => {
      const vibeOnly = outcome !== 'unconfirmed in Code';
      const surface = vibeOnly ? 'chat' : undefined;
      const id = 'abcdef0137654210';
      const repo = { full_name: 'octocat/retry-warning', name: 'retry-warning', owner: 'octocat', private: false,
        visibility: 'public' as const, default_branch: 'main', updated_at: '2026-01-01T00:00:00Z' };
      const session = { id, name: repo.name, workspace: 'terminal' as const, agentType: 'pi' as const,
        status: 'stopped' as const, lifecycle: 'stopped' as const, generation: 0, revision: 1,
        createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' };
      const oldWarning = 'Previous Start was not confirmed.';
      const retryWarning = 'Retry outcome could not be confirmed.';
      mockGetSessions.mockResolvedValue([session]);
      await sessionStore.loadSessions();
      setCloneAttempt(repo.full_name, { phase: 'failed', sessionId: id }, surface);
      beginVibeStartWarning(id)(oldWarning);
      try {
        mockGetSessions.mockResolvedValueOnce([]);
        await sessionStore.loadSessions();
        expect(sessionStore.sessions.some(row => row.id === id)).toBe(false);
        await sessionStore.loadSessions();
        expect(getVibeStartWarning(id)).toBe(oldWarning);

        let settle!: () => void;
        vi.mocked(api.startSession).mockImplementationOnce((_id, _progress, ready, fail) => {
          settle = () => outcome === 'confirmed' ? ready(1, 2) : fail(retryWarning, 'SESSION_START_UNCONFIRMED');
          return () => {};
        });
        const [open, setOpen] = createSignal(true);
        render(() => Show<boolean>({
          keyed: true,
          get when() { return open(); },
          get children() { return createComponent(ClonePicker, { repo, vibeOnly, onClose: () => setOpen(false) }); },
        }));
        fireEvent.click(screen.getByRole('button', { name: 'Retry Start' }));
        expect(getVibeStartWarning(id)).toBeUndefined();
        settle();
        await vi.advanceTimersByTimeAsync(0);
        if (outcome === 'confirmed') {
          expect(sessionStore.sessions.find(row => row.id === id)?.status).toBe('running');
          expect(getVibeStartWarning(id)).toBeUndefined();
        } else {
          expect(getVibeStartWarning(id)).toBe(vibeOnly ? retryWarning : undefined);
          expect(screen.getByRole('button', { name: 'Retry Start' })).toBeEnabled();
        }
      } finally {
        cleanup();
        clearVibeStartWarning(id);
        setCloneAttempt(repo.full_name, undefined, surface);
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
      }
    });

    it('retires recovery when the catalog alone confirms Running', async () => {
      const id = 'recovered-clone';
      const repo = 'octocat/catalog-recovery';
      setCloneAttempt(repo, { phase: 'failed', sessionId: id });
      mockGetSessions.mockResolvedValue([{ id, name: 'catalog-recovery', status: 'running',
        generation: 2, revision: 3, createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' }]);
      await sessionStore.loadSessions();
      expect(cloneAttempt(repo)).toBeUndefined();
    });

    it.each(['no Kill', 'independent poll', 'overlapping loads'] as const)('preserves recovery when batch Stopped supersedes catalog Running (%s)', async scenario => {
      const priorKill = scenario !== 'no Kill';
      // The real startup guard requires a nonzero timestamp.
      vi.setSystemTime(new Date('2026-01-01T00:00:01Z'));
      const id = `stopped-clone-${scenario.replace(/ /g, '-')}`;
      const repo = `octocat/${id}`;
      const session = { id, name: 'stopped-recovery', status: 'running' as const,
        createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' };
      if (priorKill) {
        mockGetSessions.mockResolvedValue([{ ...session, generation: 1, revision: 2 }]);
        await sessionStore.loadSessions();
        await sessionStore.killSession(id);
        expect(sessionStore.sessions.find(row => row.id === id)?.status).toBe('stopping');
      }
      setCloneAttempt(repo, { phase: 'failed', sessionId: id });
      mockGetSessions.mockResolvedValue([{ ...session, lifecycle: 'running', generation: 2, revision: 3 }]);
      const newerStopped = { statuses: { [id]: { status: 'stopped', generation: 2, revision: 4 } } };
      let finishPaired!: (value: typeof newerStopped) => void;
      const paired = new Promise<typeof newerStopped>(resolve => { finishPaired = resolve; });
      mockGetBatchSessionStatus.mockResolvedValue(newerStopped);
      if (priorKill) mockGetBatchSessionStatus.mockReturnValueOnce(paired);
      if (scenario === 'independent poll') mockGetBatchSessionStatus.mockResolvedValueOnce({
        statuses: { [id]: { status: 'stopped', generation: 2, revision: 3 } },
      });
      const loading = sessionStore.loadSessions();
      try {
        if (priorKill) {
          await vi.waitFor(() => expect(sessionStore.sessions.find(row => row.id === id)).toMatchObject({ status: 'running', generation: 2 }));
        }
        if (scenario === 'independent poll') {
          terminalLifecycle.ownedSessionIds.add(id);
          await sessionStore.refreshSessionStatuses();
          expect(terminalLifecycle.ownedSessionIds.has(id)).toBe(true);
          expect(sessionStore.sessions.find(row => row.id === id)?.status).toBe('running');
          expect(cloneAttempt(repo)?.sessionId).toBe(id);
        }
        if (scenario === 'overlapping loads') {
          // The first load still awaits its batch; the next catalog advances Running.
          mockGetSessions.mockResolvedValue([{ ...session, lifecycle: 'running', generation: 2, revision: 4 }]);
          let finishSecond!: (value: typeof newerStopped) => void;
          mockGetBatchSessionStatus.mockReturnValueOnce(new Promise<typeof newerStopped>(resolve => { finishSecond = resolve; }));
          const secondLoad = sessionStore.loadSessions();
          try {
            await vi.waitFor(() => expect(sessionStore.sessions.find(row => row.id === id)).toMatchObject({ status: 'running', generation: 2, revision: 4 }));
          } finally {
            finishSecond({ statuses: { [id]: { status: 'stopped', generation: 2, revision: 5 } } });
            await secondLoad;
          }
          expect(sessionStore.sessions.find(row => row.id === id)).toMatchObject({ status: 'stopped', generation: 2, revision: 5 });
          expect(cloneAttempt(repo)?.sessionId).toBe(id);
        }
        finishPaired(newerStopped);
        await loading;
        expect(sessionStore.sessions.find(session => session.id === id)?.status).toBe('stopped');
        expect(cloneAttempt(repo)?.sessionId).toBe(id);
      } finally {
        finishPaired(newerStopped);
        await loading;
        setCloneAttempt(repo);
      }
    });

    it('clears the saved pending clone when Delete settles before Start', async () => {
      const id = 'pending-clone-delete';
      const repo = 'octocat/pending-delete';
      mockCreateSession.mockResolvedValue({ id, name: 'pending-delete', workspace: 'vscode',
        createdAt: '2026-01-01T00:00:00Z', lastAccessedAt: '2026-01-01T00:00:00Z' });
      mockDeleteSession.mockResolvedValueOnce(undefined);
      vi.mocked(api.startSession).mockReturnValueOnce(() => {});
      setCloneAttempt(repo, { phase: 'creating', ticket: Symbol() });
      try {
        const creating = sessionStore.createSessionWithClone(repo);
        await vi.waitFor(() => expect(sessionStore.isSessionInitializing(id)).toBe(true));
        await sessionStore.deleteSession(id);
        await expect(creating).resolves.toEqual({ sessionId: id, started: false });
        expect(sessionStore.sessions.some(session => session.id === id)).toBe(false);
        expect(cloneAttempt(repo)).toBeUndefined();
      } finally {
        setCloneAttempt(repo);
      }
    });

    it('retires recovery only after Delete succeeds', async () => {
      const id = 'deleted-clone';
      const repo = 'octocat/delete-recovery';
      setCloneAttempt(repo, { phase: 'failed', sessionId: id });
      mockDeleteSession.mockRejectedValueOnce(new Error('Delete failed')).mockResolvedValueOnce(undefined);
      await sessionStore.deleteSession(id);
      expect(cloneAttempt(repo)?.sessionId).toBe(id);
      await sessionStore.deleteSession(id);
      expect(cloneAttempt(repo)).toBeUndefined();
    });

    it('keeps cloned historical sessions on the existing Terminal activation path', async () => {
      mockGetSessions.mockResolvedValue([]);
      await sessionStore.loadSessions();
      sessionStore.setActiveSession(null);
      mockCreateSession.mockResolvedValue({
        id: 'clone-terminal',
        name: 'hello',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      });
      let completeStart: ((generation: number) => void) | undefined;
      vi.mocked(api.startSession).mockImplementation((_id, _progress, onComplete) => {
        completeStart = onComplete;
        return () => {};
      });

      const creating = sessionStore.createSessionWithClone('octocat/hello', 'pi');
      await vi.waitFor(() => expect(api.startSession).toHaveBeenCalled());

      expect(sessionStore.activeSessionId).toBe('clone-terminal');
      completeStart?.(1);
      await creating;

      expect(sessionStore.getTerminalsForSession('clone-terminal')).not.toBeNull();
      sessionStore.dismissInitProgressForSession('clone-terminal');
    });
  });

  describe('deleteSession', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      await sessionStore.loadSessions();
    });

    it('should delete session from state', async () => {
      mockDeleteSession.mockResolvedValue(undefined);

      await sessionStore.deleteSession('session-1');

      expect(sessionStore.sessions.some((s) => s.id === 'session-1')).toBe(false);
    });

    it.each(['before', 'after'])('ignores unconfirmed Start results reported %s confirmed deletion', async timing => {
      const id = 'session-1';
      const finishWarning = beginVibeStartWarning(id);
      const warning = 'This Start could not be confirmed.';
      if (timing === 'before') {
        finishWarning(warning);
        expect(getVibeStartWarning(id)).toBe(warning);
      }
      mockDeleteSession.mockResolvedValue(undefined);
      await sessionStore.deleteSession(id);
      if (timing === 'after') finishWarning(warning);
      expect(getVibeStartWarning(id)).toBeUndefined();
    });

    it('should clear active session if deleted', async () => {
      mockDeleteSession.mockResolvedValue(undefined);
      sessionStore.setActiveSession('session-1');

      await sessionStore.deleteSession('session-1');

      expect(sessionStore.activeSessionId).toBeNull();
    });

    it('should clean up terminal state', async () => {
      mockDeleteSession.mockResolvedValue(undefined);
      sessionStore.initializeTerminalsForSession('session-1');

      await sessionStore.deleteSession('session-1');

      expect(sessionStore.getTerminalsForSession('session-1')).toBeNull();
    });

    it('cleans the deleted session Vault cache without waiting on the UI path', async () => {
      mockDeleteSession.mockResolvedValue(undefined);

      await sessionStore.deleteSession('session-1');

      expect(mockCleanupSessionVaultCache).toHaveBeenCalledWith('session-1');
    });
  });

  describe('stopSession', () => {
    let stopGeneration = 100;
    beforeEach(async () => {
      stopGeneration += 2;
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          status: 'running', lifecycle: 'running', generation: stopGeneration, revision: 10,
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' } }, maxSessions: 3 });
      mockGetStartupStatus.mockResolvedValue({
        stage: 'ready',
        progress: 100,
        message: 'Ready',
        details: {
          container: 'container-1',
          bucketName: 'test-bucket',
          path: '/workspace',
        },
      });
      await sessionStore.loadSessions();
      sessionStore.updateSessionStatus('session-1', 'running');
      sessionStore.initializeTerminalsForSession('session-1');
    });

    it('settles a cancelled Start without publishing Ready when Stop takes over', async () => {
      let lateReady!: (generation: number) => void;
      vi.mocked(api.startSession).mockImplementationOnce((_id, _progress, ready) => {
        lateReady = ready;
        return () => {};
      });
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 },
      }, maxSessions: 3 });
      let settled = false;
      const starting = sessionStore.startSession('session-1', 'chat').then(result => { settled = true; return result; });
      const stopping = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      await stopping;
      expect(settled).toBe(true);
      await expect(starting).resolves.toBe('cancelled');
      lateReady(stopGeneration);
      expect(sessionStore.sessions[0]).toMatchObject({ status: 'stopped' });
      expect(sessionStore.getInitProgressForSession('session-1')).toBeNull();
    });

    it.each([
      ['missing row', undefined],
      ['unordered stopped', { status: 'stopped' }],
      ['old generation', { status: 'stopped', generationOffset: -1, revision: 999 }],
      ['stale revision', { status: 'stopped', generationOffset: 0, revision: 9 }],
      ['unchanged revision', { status: 'stopped', generationOffset: 0, revision: 10 }],
      ['another generation', { status: 'stopped', generationOffset: 1, revision: 11 }],
    ] as const)('REQ-SESSION-006 AC7: Stop retains mounted workspace on %s until newer current-generation exit', async (_label, evidence) => {
      mockStopSession.mockResolvedValue(undefined);
      sessionStore.setActiveSession('session-1');
      terminalLifecycle.ownedSessionIds.add('session-1');
      const tabs = JSON.parse(JSON.stringify(sessionStore.getTerminalsForSession('session-1')));
      const projection = evidence && ('generationOffset' in evidence
        ? { status: evidence.status, generation: stopGeneration + evidence.generationOffset, revision: evidence.revision }
        : evidence);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: projection ? { 'session-1': projection } : {} });
      const stopping = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      expect(sessionStore.sessions.find(s => s.id === 'session-1')?.status).toBe('stopping');
      expect(terminalLifecycle.ownedSessionIds.has('session-1')).toBe(true);
      expect(sessionStore.activeSessionId).toBe('session-1');
      expect(sessionStore.getTerminalsForSession('session-1')).toEqual(tabs);

      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 },
      } });
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      await stopping;
      expect(sessionStore.sessions.find(s => s.id === 'session-1')).toMatchObject({
        status: 'stopped', lifecycle: 'stopped', generation: stopGeneration, revision: 11,
      });
      expect(terminalLifecycle.ownedSessionIds.has('session-1')).toBe(false);
      expect(sessionStore.getTerminalsForSession('session-1')).toEqual(tabs);
    });

    it('REQ-SESSION-006 AC7: Stop confirms an exit already accepted by catalog refresh without timing out', async () => {
      mockStopSession.mockResolvedValue(undefined);
      sessionStore.setActiveSession('session-1');
      terminalLifecycle.ownedSessionIds.add('session-1');
      terminalLifecycle.ownedSessionIds.add('unrelated-runtime');
      const tabs = JSON.parse(JSON.stringify(sessionStore.getTerminalsForSession('session-1')));
      let settled = false;
      const stopping = sessionStore.stopSession('session-1').then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);

      const exit = { ...sessionStore.sessions.find(s => s.id === 'session-1')!,
        status: 'stopped' as const, lifecycle: 'stopped' as const, generation: stopGeneration, revision: 11 };
      mockGetSessions.mockResolvedValue([exit]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': exit } });
      await sessionStore.loadSessions();
      expect(sessionStore.sessions.find(s => s.id === 'session-1')).toMatchObject({
        status: 'stopping', lifecycle: 'stopped', generation: stopGeneration, revision: 11,
      });
      expect(terminalLifecycle.ownedSessionIds.has('session-1')).toBe(true);

      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      expect(settled).toBe(true);
      expect(sessionStore.sessions.find(s => s.id === 'session-1')).toMatchObject({
        status: 'stopped', lifecycle: 'stopped', generation: stopGeneration, revision: 11,
      });
      expect(sessionStore.error).toBeNull();
      expect(terminalLifecycle.ownedSessionIds.has('session-1')).toBe(false);
      expect(terminalLifecycle.ownedSessionIds.has('unrelated-runtime')).toBe(true);
      expect(sessionStore.activeSessionId).toBe('session-1');
      expect(sessionStore.getTerminalsForSession('session-1')).toEqual(tabs);
      await stopping;
    });

    it('REQ-SESSION-006 AC7: an in-flight old Stop cannot dispose a newly accepted generation workspace', async () => {
      mockStopSession.mockResolvedValue(undefined);
      terminalLifecycle.ownedSessionIds.add('session-1');
      sessionStore.setActiveSession('session-1');
      const tabs = JSON.parse(JSON.stringify(sessionStore.getTerminalsForSession('session-1')));
      let reply!: (value: unknown) => void;
      mockGetBatchSessionStatus.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
      const stopping = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      const replacement = { ...sessionStore.sessions.find(s => s.id === 'session-1')!,
        status: 'running' as const, lifecycle: 'running' as const, generation: stopGeneration + 1, revision: 12 };
      mockGetSessions.mockResolvedValue([replacement]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': replacement } });
      await sessionStore.loadSessions();
      reply({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 } } });
      await vi.advanceTimersByTimeAsync(0);
      await stopping;
      // Local Stop intent may still label the row stopping; it cannot unmount the replacement.
      expect(sessionStore.sessions.find(s => s.id === 'session-1')).toMatchObject({ generation: stopGeneration + 1, revision: 12 });
      expect(terminalLifecycle.ownedSessionIds.has('session-1')).toBe(true);
      expect(sessionStore.activeSessionId).toBe('session-1');
      expect(sessionStore.getTerminalsForSession('session-1')).toEqual(tabs);
    });

    it('REQ-SESSION-035: suppresses duplicate local Stop submissions until the first attempt finishes', async () => {
      let accept!: () => void;
      const accepted = new Promise<void>(resolve => { accept = resolve; });
      const commands: string[] = [];
      mockStopSession.mockImplementation(async id => { commands.push(id); await accepted; });
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 } }, maxSessions: 3 });
      const first = sessionStore.stopSession('session-1');
      const duplicate = sessionStore.stopSession('session-1');
      try {
        expect(commands).toEqual(['session-1']); // Stop wire-command contract
        expect(sessionStore.sessions[0].status).toBe('stopping');
      } finally {
        accept();
        await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
        await Promise.all([first, duplicate]);
      }
      expect(sessionStore.sessions[0].status).toBe('stopped');
    });

    it('REQ-SESSION-035: a failed Stop leaves retry available and retry completes the same session', async () => {
      mockStopSession.mockRejectedValueOnce(Error('confirmation unavailable')).mockResolvedValue(undefined);
      await sessionStore.stopSession('session-1');
      expect(sessionStore.sessions[0]).toMatchObject({ id: 'session-1', status: 'stopping' });
      expect(sessionStore.error).toContain('confirmation unavailable');
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 } }, maxSessions: 3 });
      const retry = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      await retry;
      expect(sessionStore.sessions[0]).toMatchObject({ id: 'session-1', status: 'stopped', generation: stopGeneration, revision: 11 });
      expect(sessionStore.getTerminalsForSession('session-1')).not.toBeNull();
    });

    it('REQ-SESSION-006: a failed Delete during Stop polling leaves Retry Stop usable', async () => {
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'running' } }, maxSessions: 3 });
      let stopSettled = false;
      const firstStop = sessionStore.stopSession('session-1').then(() => { stopSettled = true; });
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);

      mockDeleteSession.mockRejectedValueOnce(Error('Delete unavailable'));
      await sessionStore.deleteSession('session-1');
      await vi.advanceTimersByTimeAsync(0);
      expect(stopSettled).toBe(true);
      expect(sessionStore.sessions[0]).toMatchObject({ id: 'session-1', status: 'stopping' });
      expect(sessionStore.error).toContain('Delete unavailable');
      expect(sessionStore.getTerminalsForSession('session-1')).not.toBeNull();
      await firstStop;

      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11 } }, maxSessions: 3 });
      const retry = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
      await retry;
      expect(sessionStore.sessions[0]).toMatchObject({ id: 'session-1', status: 'stopped', generation: stopGeneration, revision: 11 });
    });

    it('should set status to stopping immediately then stopped after polling', async () => {
      mockStopSession.mockResolvedValue(undefined);
      // First poll returns 'running' (still shutting down), second returns 'stopped'
      mockGetBatchSessionStatus
        .mockResolvedValueOnce({ statuses: { 'session-1': { status: 'running', ptyActive: false } }, maxSessions: 3 })
        .mockResolvedValueOnce({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11, ptyActive: false } }, maxSessions: 3 });

      const stopPromise = sessionStore.stopSession('session-1');

      // Immediately after call, status should be 'stopping'
      const sessionImmediate = sessionStore.sessions.find((s) => s.id === 'session-1');
      expect(sessionImmediate?.status).toBe('stopping');

      // Advance timer for polling
      await vi.advanceTimersByTimeAsync(3000);
      await vi.advanceTimersByTimeAsync(3000);
      await stopPromise;

      const session = sessionStore.sessions.find((s) => s.id === 'session-1');
      expect(session?.status).toBe('stopped');
    });

    it('should preserve terminal state (dispose without cleanup)', async () => {
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11, ptyActive: false } }, maxSessions: 3 });

      const stopPromise = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(3000);
      await stopPromise;

      // stopSession disposes WebSockets/xterm but preserves tab structure
      // so tiling layout survives restart. Only deleteSession wipes terminal state.
      expect(sessionStore.getTerminalsForSession('session-1')).not.toBeNull();
    });

    it('keeps the session stopping and terminal live state intact when confirmation times out', async () => {
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: { 'session-1': { status: 'running', ptyActive: true } },
        maxSessions: 3,
      });

      const stopPromise = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(MAX_STOP_POLL_ATTEMPTS * STOP_POLL_INTERVAL_MS);
      await stopPromise;

      expect(sessionStore.sessions.find((session) => session.id === 'session-1')?.status).toBe('stopping');
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalledWith('session-1');
      expect(sessionStore.getTerminalsForSession('session-1')).not.toBeNull();
      expect(sessionStore.error).toMatch(/refresh.*retry/i);
    });

    it('keeps the session stopping after repeated status errors', async () => {
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockRejectedValue(new Error('status unavailable'));

      const stopPromise = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(MAX_STOP_POLL_ERRORS * STOP_POLL_INTERVAL_MS);
      await stopPromise;

      expect(sessionStore.sessions.find((session) => session.id === 'session-1')?.status).toBe('stopping');
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalledWith('session-1');
      expect(sessionStore.error).toMatch(/refresh.*retry/i);
    });

    it('should clear initialization state if in progress', async () => {
      mockStopSession.mockResolvedValue(undefined);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', generation: stopGeneration, revision: 11, ptyActive: false } }, maxSessions: 3 });

      // Simulate session being in initializing state
      sessionStore.initializeTerminalsForSession('session-1');

      const stopPromise = sessionStore.stopSession('session-1');
      await vi.advanceTimersByTimeAsync(3000);
      await stopPromise;

      expect(sessionStore.isSessionInitializing('session-1')).toBe(false);
    });
  });

  describe('setActiveSession', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      await sessionStore.loadSessions();
    });

    it('should set active session ID', () => {
      sessionStore.setActiveSession('session-1');

      expect(sessionStore.activeSessionId).toBe('session-1');
    });

    it('should update lastAccessedAt', () => {
      const before = sessionStore.sessions[0].lastAccessedAt;

      // Advance time slightly
      vi.advanceTimersByTime(1000);

      sessionStore.setActiveSession('session-1');

      const after = sessionStore.sessions[0].lastAccessedAt;
      expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime());
    });

    it('should allow setting to null', () => {
      sessionStore.setActiveSession('session-1');
      sessionStore.setActiveSession(null);

      expect(sessionStore.activeSessionId).toBeNull();
    });
  });

  describe('clearError', () => {
    it('should clear error state', async () => {
      mockGetSessions.mockRejectedValue(new Error('Test error'));
      await sessionStore.loadSessions();
      expect(sessionStore.error).not.toBeNull();

      sessionStore.clearError();

      expect(sessionStore.error).toBeNull();
    });
  });

  describe('getActiveSession', () => {
    beforeEach(async () => {
      // Clear active session first
      sessionStore.setActiveSession(null);

      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      await sessionStore.loadSessions();
    });

    it('should return active session', () => {
      sessionStore.setActiveSession('session-1');

      const active = sessionStore.getActiveSession();

      expect(active?.id).toBe('session-1');
    });

    it('should return undefined when no active session', () => {
      // Ensure active session is cleared
      sessionStore.setActiveSession(null);

      const active = sessionStore.getActiveSession();

      expect(active).toBeUndefined();
    });
  });

  describe('isSessionInitializing', () => {
    it('should return false for non-initializing session', () => {
      expect(sessionStore.isSessionInitializing('session-1')).toBe(false);
    });
  });

  describe('getInitProgressForSession', () => {
    it('should return null for non-initializing session', () => {
      expect(sessionStore.getInitProgressForSession('session-1')).toBeNull();
    });
  });

  it.each([false, true])('REQ-TERM-007 AC2: Resume resets only the stopped Classic session to tab one (tiled: %s)', async tiled => {
    const id = `resume-code-${tiled}`;
    const other = `live-code-${tiled}`;
    const base = { workspace: 'terminal', terminalMode: 'classic', piSurface: 'terminal', agentType: 'pi',
      generation: 3, revision: 1, createdAt: '2026-01-01', lastAccessedAt: '2026-01-01' } as const;
    mockGetSessions.mockResolvedValue([
      { ...base, id, name: 'Code', status: 'stopped', lifecycle: 'stopped' },
      { ...base, id: other, name: 'Live', status: 'running', lifecycle: 'running' },
    ]);
    await sessionStore.loadSessions();
    for (const key of [id, other]) {
      sessionStore.initializeTerminalsForSession(key);
      sessionStore.addTerminalTab(key);
      if (tiled || key === other) sessionStore.setTilingLayout(key, '2-split');
    }
    let ready!: Parameters<typeof api.startSession>[2];
    vi.mocked(api.startSession).mockImplementationOnce((_id, _publish, complete) => {
      ready = complete;
      return () => {};
    });
    const starting = sessionStore.startSession(id, 'terminal');
    const primary = { tabs: [{ id: '1' }], activeTabId: '1', tabOrder: ['1'], tiling: { enabled: false, layout: 'tabbed' } };
    expect(sessionStore.getTerminalsForSession(id)).toMatchObject(primary);
    ready(4);
    await starting;
    sessionStore.dismissInitProgressForSession(id);
    expect(sessionStore.getTerminalsForSession(id)).toMatchObject(primary);
    const saved = JSON.parse(localStorage.getItem('codeflare:terminalsPerSession')!);
    expect(saved[id]).toMatchObject(primary);
    expect(saved[other]).toMatchObject({ activeTabId: '2', tabOrder: ['1', '2'], tiling: { enabled: true, layout: '2-split' } });
  });

  describe('dismissInitProgressForSession', () => {
    it('should clear initialization state for session', async () => {
      // Load a stopped session first so the store knows about it
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'stopped', ptyActive: false } }, maxSessions: 3 });
      await sessionStore.loadSessions();

      // startSession sets initializingSessionIds synchronously before calling the API
      const mockStartSession = vi.mocked(api.startSession);
      mockStartSession.mockReturnValue(() => {}); // cleanup function
      // Don't await — the promise won't resolve since mock callbacks aren't called
      sessionStore.startSession('session-1');

      expect(sessionStore.isSessionInitializing('session-1')).toBe(true);

      sessionStore.dismissInitProgressForSession('session-1');

      expect(sessionStore.isSessionInitializing('session-1')).toBe(false);
    });

    it('REQ-TERM-043 AC7: preserves completed Code startup durations on remount and clears them for a fast new Start', async () => {
      const id = 'code-timing';
      mockGetSessions.mockResolvedValue([{
        id, name: 'Code', workspace: 'terminal', status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      await sessionStore.loadSessions();
      const now = vi.spyOn(Date, 'now');
      let progress!: Parameters<typeof api.startSession>[1];
      let ready!: Parameters<typeof api.startSession>[2];
      const captureStart: typeof api.startSession = (_id, publish, complete) => {
        progress = publish;
        ready = complete;
        return () => {};
      };
      vi.mocked(api.startSession).mockImplementationOnce(captureStart);
      const [connecting, setConnecting] = createSignal<string | undefined>('Connecting Terminal');
      // Each attachment event must render at its own timestamp, including the reconnect.
      const attachmentAt = (time: number, message: string | undefined) => {
        now.mockReturnValue(time);
        setConnecting(message);
        flush();
      };
      const mount = () => render(() => createComponent(InitProgress, {
        sessionName: 'Code', get progress() { return sessionStore.getInitProgressForSession(id); },
        get connectingTerminal() { return connecting(); },
      }));
      const surfaceDuration = () => screen.getByTestId('init-progress-step-4-time');
      try {
        now.mockReturnValue(1000);
        const starting = sessionStore.startSession(id);
        const first = mount();
        progress({ stage: 'creating', progress: 5, message: 'Creating', startedAt: 1000 });
        now.mockReturnValue(3000);
        progress({ stage: 'starting', progress: 10, message: 'Starting', startedAt: 1000 });
        now.mockReturnValue(6000);
        progress({ stage: 'mounting', progress: 90, message: 'Preparing', startedAt: 1000 });
        first.unmount();
        now.mockReturnValue(10000);
        progress({ stage: 'ready', progress: 100, message: 'Ready', startedAt: 1000, effectivePiSurface: 'terminal' });
        ready(7, 12);
        await starting;
        const attaching = mount();
        expect(screen.getByTestId('init-progress-step-0-time')).toHaveTextContent('2.0s');
        expect(screen.getByTestId('init-progress-step-1-time')).toHaveTextContent('3.0s');
        expect(screen.getByTestId('init-progress-step-3-time')).toHaveTextContent('4.0s');
        expect(screen.getByText('Loading Terminal', { selector: '.init-progress-stage-label' })).toBeVisible();
        attachmentAt(11250, undefined);
        expect(surfaceDuration()).toHaveTextContent(/^1\.3s$/);
        expect(screen.getByText('Started in 10.3s')).toBeVisible();
        attachmentAt(11500, 'Connecting Terminal');
        attachmentAt(11800, undefined);
        expect(surfaceDuration()).toHaveTextContent(/^1\.3s$/);
        expect(screen.getByText('Started in 10.3s')).toBeVisible();
        attaching.unmount();
        now.mockReturnValue(12000);
        const completed = mount();
        expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
        expect(surfaceDuration()).toHaveTextContent(/^1\.3s$/);
        expect(screen.getByText('Started in 10.3s')).toBeVisible();
        vi.mocked(api.startSession).mockImplementationOnce(captureStart);
        const restarted = sessionStore.startSession(id);
        progress({ stage: 'mounting', progress: 90, message: 'Preparing', startedAt: 12000 });
        expect(screen.getByTestId('init-progress-step-0-time')).toHaveTextContent(/^$/);
        now.mockReturnValue(15000);
        progress({ stage: 'ready', progress: 100, message: 'Ready', startedAt: 12000, effectivePiSurface: 'terminal' });
        ready(8, 13);
        await restarted;
        expect(screen.getByText('Started in 3.0s')).toBeVisible();
        expect(surfaceDuration().textContent).toBe('');
        completed.unmount();
        mount();
        expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
        expect(surfaceDuration().textContent).toBe('');
      } finally {
        now.mockRestore();
        cleanup();
        sessionStore.stopAllPolling();
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
        mockGetSessions.mockResolvedValue([]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
        await sessionStore.loadSessions();
      }
    });

    it.each([undefined, 'chat'] as const)('REQ-TERM-043: matching Ready keeps Open available for surface %s', async surface => {
      const id = surface === 'chat' ? 'chat-ready-session' : 'terminal-ready-session';
      mockGetSessions.mockResolvedValue([{
        id, name: 'Terminal', workspace: 'terminal', status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      await sessionStore.loadSessions();
      const effectivePiSurface = surface ?? 'terminal';
      const ready = { stage: 'ready', progress: 100, message: 'Container ready', effectivePiSurface } as const;
      let deliverReady!: () => void;
      vi.mocked(api.startSession).mockImplementationOnce((_id, onProgress, onComplete) => {
        deliverReady = () => { onProgress(ready); onComplete(7, 12); };
        return () => {};
      });
      const starting = sessionStore.startSession(id, surface);
      try {
        vi.mocked(getPiWebStatus).mockClear().mockResolvedValue({ phase: 'active', surface: 'chat' });
        render(() => {
          if (surface === 'chat') {
            const generation = createMemo(() => sessionStore.sessions.find(session => session.id === id)?.generation);
            createMemo(() => {
              const confirmed = generation();
              if (confirmed !== undefined && confirmed > 6) return createPiWebSurface(id, confirmed);
            });
          }
          return Show<boolean>({
            keyed: true,
            get when() { return sessionStore.isSessionInitializing(id); },
            get children() {
              return createComponent(InitProgress, {
                sessionName: 'Terminal',
                get progress() { return sessionStore.getInitProgressForSession(id); },
                onOpen: () => sessionStore.dismissInitProgressForSession(id),
              });
            },
          });
        });
        expect(getPiWebStatus).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
        deliverReady();
        await starting;
        const confirmed = () => sessionStore.sessions.find(session => session.id === id);
        expect(confirmed()).toMatchObject({ generation: 7, lifecycle: 'running', revision: 12, effectivePiSurface });
        if (surface === 'chat') expect(getPiWebStatus).toHaveBeenCalledWith(id, 7, expect.any(AbortSignal));
        mockGetBatchSessionStatus.mockResolvedValueOnce({ statuses: {
          [id]: { status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 9, ptyActive: false },
        } });
        await sessionStore.refreshSessionStatuses();
        expect(confirmed()).toMatchObject({ generation: 7, lifecycle: 'running', effectivePiSurface });
        const open = screen.getByRole('button', { name: 'Open' });
        expect(open).toBeVisible();
        fireEvent.click(open);
        expect(screen.queryByTestId('init-progress')).not.toBeInTheDocument();
        expect(sessionStore.sessions.find(session => session.id === id)?.status).toBe('running');
      } finally {
        cleanup();
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
        mockGetSessions.mockResolvedValue([]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
        await sessionStore.loadSessions();
      }
    });

    it.each(['poll', 'catalog'] as const)('keeps effective Code while a stopped batch result is guarded (%s)', async source => {
      const id = `guarded-pi-${source}`;
      const stopped = { id, name: 'Pi', workspace: 'terminal' as const, agentType: 'pi' as const, terminalMode: 'classic' as const,
        status: 'stopped' as const, lifecycle: 'stopped' as const, generation: 6, revision: 1, piSurface: 'chat' as const,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() };
      mockGetSessions.mockResolvedValue([stopped]);
      await sessionStore.loadSessions();
      vi.mocked(api.startSession).mockImplementationOnce((_id, progress, complete) => {
        progress({ stage: 'ready', progress: 100, message: 'Container ready', effectivePiSurface: 'terminal' });
        complete(7, 12, true);
        return () => {};
      });
      try {
        await sessionStore.startSession(id);
        sessionStore.dismissInitProgressForSession(id);
        const running = { ...stopped, status: 'running' as const, lifecycle: 'running' as const,
          generation: 7, revision: 12, effectivePiSurface: 'terminal' as const };
        mockGetSessions.mockResolvedValue([running]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
          [id]: { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 13, piSurface: 'chat' },
        } });
        if (source === 'poll') await sessionStore.refreshSessionStatuses();
        else await sessionStore.loadSessions();
        expect(sessionStore.sessions.find(session => session.id === id)).toMatchObject({
          status: 'running', lifecycle: 'running', generation: 7, effectivePiSurface: 'terminal', piSurface: 'chat',
        });
      } finally {
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
        mockGetSessions.mockResolvedValue([]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
        await sessionStore.loadSessions();
      }
    });

    it('advances Chat Ready past an older revision for the same generation', async () => {
      const id = 'abcdef0123456790';
      mockGetSessions.mockResolvedValue([{
        id, name: 'Pi', workspace: 'terminal', agentType: 'pi', terminalMode: 'classic',
        status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 10,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      await sessionStore.loadSessions();
      let deliverReady!: () => void;
      vi.mocked(api.startSession).mockImplementationOnce((_id, onProgress, onComplete) => {
        deliverReady = () => {
          onProgress({ stage: 'ready', progress: 100, message: 'Container ready' });
          onComplete(7, 12);
        };
        return () => {};
      });
      const starting = sessionStore.startSession(id, 'chat');
      const observed = { statuses: {
        [id]: { status: 'starting', lifecycle: 'starting', generation: 7, revision: 11, ptyActive: false },
      } };
      const session = () => sessionStore.sessions.find(row => row.id === id);
      try {
        mockGetBatchSessionStatus.mockResolvedValueOnce(observed);
        await sessionStore.refreshSessionStatuses();
        expect(session()).toMatchObject({ lifecycle: 'starting', generation: 7, revision: 11 });
        deliverReady();
        await starting;
        sessionStore.dismissInitProgressForSession(id);
        mockGetBatchSessionStatus.mockResolvedValueOnce(observed);
        await sessionStore.refreshSessionStatuses();
        expect(session()).toMatchObject({ status: 'running', lifecycle: 'running', generation: 7, revision: 12 });
      } finally {
        sessionStore.stopAllPolling();
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
        mockGetSessions.mockResolvedValue([]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
        await sessionStore.loadSessions();
      }
    });

    it('confirms Stop immediately after Chat Ready without a batch refresh', async () => {
      const id = 'abcdef0123456791';
      const session = () => sessionStore.sessions.find(session => session.id === id);
      try {
        mockGetSessions.mockResolvedValue([{
          id, name: 'Pi', workspace: 'terminal', agentType: 'pi', terminalMode: 'classic', piSurface: 'chat',
          status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 10,
          createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
        }]);
        await sessionStore.loadSessions();
        vi.mocked(api.startSession).mockImplementationOnce((_id, onProgress, onComplete) => {
          queueMicrotask(() => {
            onProgress({ stage: 'ready', progress: 100, message: 'Container ready', effectivePiSurface: 'chat' });
            onComplete(7, 12);
          });
          return () => {};
        });
        await sessionStore.startSession(id, 'chat');
        expect(session()?.effectivePiSurface).toBe('chat');
        mockStopSession.mockResolvedValue(undefined);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
          [id]: { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 13, ptyActive: false, piSurface: 'chat' },
        } });
        const stopping = sessionStore.stopSession(id);
        await vi.advanceTimersByTimeAsync(STOP_POLL_INTERVAL_MS);
        expect(session()).toMatchObject({
          status: 'stopped', generation: 7, revision: 13, piSurface: 'chat',
        });
        expect(session()?.effectivePiSurface).toBeUndefined();
        await stopping;
      } finally {
        sessionStore.stopAllPolling();
        sessionStore.dismissInitProgressForSession(id);
        sessionStore._resetStartupGuards();
        mockGetSessions.mockResolvedValue([]);
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
        await sessionStore.loadSessions();
      }
    });

    it('REQ-GITHUB-320: enables Open while restoration runs and shows its later partial outcome', async () => {
      vi.useFakeTimers();
      const id = 'terminal-repository-restore';
      try {
        mockGetSessions.mockResolvedValue([{
          id, name: 'Terminal', workspace: 'terminal', status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1,
          createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
        }]);
        await sessionStore.loadSessions();
        vi.mocked(api.startSession).mockImplementation((_id, onProgress, onComplete) => {
          queueMicrotask(() => {
            onProgress({ stage: 'ready', progress: 100, message: 'Container ready', repositoryRestore: 'restoring',
              repositoryRestoreRepos: ['octocat/api', 'octocat/docs'] });
            onComplete(7);
          });
          return () => {};
        });
        const details = { bucketName: 'bucket', container: 'container', path: '/' };
        vi.mocked(api.getStartupStatus).mockResolvedValueOnce({ stage: 'starting', generation: 7, progress: 20,
          message: 'Health not available', details }).mockResolvedValue({ stage: 'ready', generation: 7, progress: 100,
          message: 'Container ready', details: { ...details, repositoryRestore: 'issues' } });
        await sessionStore.startSession(id);
        expect(sessionStore.getInitProgressForSession(id)?.stage).toBe('ready');
        expect(sessionStore.repositoryRestoreNotices[id]).toEqual({ status: 'restoring', repos: ['octocat/api', 'octocat/docs'] });
        sessionStore.dismissInitProgressForSession(id);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(api.getStartupStatus).toHaveBeenCalledWith(id);
        expect(sessionStore.repositoryRestoreNotices[id]).toEqual({ status: 'restoring', repos: ['octocat/api', 'octocat/docs'] });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(sessionStore.repositoryRestoreNotices[id]).toEqual({ status: 'issues', repos: ['octocat/api', 'octocat/docs'] });
        sessionStore.dismissRepositoryRestore(id);
        expect(sessionStore.repositoryRestoreNotices[id]).toBeUndefined();
      } finally {
        sessionStore.dismissInitProgressForSession(id);
        sessionStore.stopAllPolling();
        vi.useRealTimers();
      }
    });

    it('REQ-IDE-048 AC2 + REQ-IDE-050 AC1: completes VS Code startup without creating terminal state', async () => {
      sessionStore.initializeTerminalsForSession('session-1');
      expect(sessionStore.getTerminalsForSession('session-1')).not.toBeNull();
      mockGetSessions.mockResolvedValue([{
        id: 'session-1', name: 'Editor', workspace: 'vscode',
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: { 'session-1': { status: 'stopped', ptyActive: false, editorReady: false } },
        maxSessions: 3,
      } as never);
      await sessionStore.loadSessions();
      let completeStart: ((generation: number) => void) | undefined;
      vi.mocked(api.startSession).mockImplementation((_id, _progress, onComplete) => {
        completeStart = onComplete;
        return () => {};
      });

      const starting = sessionStore.startSession('session-1');
      expect(sessionStore.sessions[0].editorReady).toBe(false);
      expect(sessionStore.isSessionInitializing('session-1')).toBe(true);
      completeStart?.(1);
      await starting;

      expect(sessionStore.sessions[0]).toMatchObject({ status: 'running', editorReady: true });
      expect(sessionStore.isSessionInitializing('session-1')).toBe(false);
      expect(sessionStore.getTerminalsForSession('session-1')).toBeNull();
    });

    it.each([
      ...(['catalog', 'batch', 'catalog-with-batch'] as const).flatMap(source => [
        { source, generation: 8, lifecycle: 'starting' as const, surface: undefined },
        { source, generation: 7, lifecycle: 'stopping' as const, surface: undefined },
      ]),
      { source: 'batch', generation: 8, lifecycle: 'starting', surface: 'chat' } as const,
      { source: 'batch', generation: 7, lifecycle: 'stopping', surface: 'chat' } as const,
    ])('REQ-SESSION-018 AC4: a late Ready cannot override accepted $lifecycle authority', async ({ generation, lifecycle, source, surface }) => {
      const workspace = { id: `late-ready-${lifecycle}`, name: 'Workspace', workspace: surface === 'chat' ? 'terminal' as const : 'vscode' as const, editorReady: false,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() };
      mockGetSessions.mockResolvedValue([{ ...workspace, status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1 }]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      await sessionStore.loadSessions();
      let complete!: (generation: number) => void;
      vi.mocked(api.startSession).mockImplementation((_id, onProgress, onComplete) => {
        complete = (generation) => {
          onProgress({ stage: 'ready', progress: 100, message: 'Stale ready' });
          expect(sessionStore.getInitProgressForSession(workspace.id)).toBeNull();
          onComplete(generation);
        };
        return () => {};
      });
      const start = sessionStore.startSession(workspace.id, surface);
      const replacement = { ...workspace, generation, lifecycle, status: lifecycle, revision: 4 };
      mockGetSessions.mockResolvedValue([replacement]);
      const readWorkspace = () => sessionStore.sessions.find(session => session.id === workspace.id);
      if (source !== 'catalog') {
        mockGetBatchSessionStatus.mockResolvedValue({ statuses: { [workspace.id]: { ...replacement, ptyActive: false } } });
        if (source === 'batch') await sessionStore.refreshSessionStatuses();
        else {
          mockGetSessions.mockResolvedValueOnce([{ ...workspace, status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1 }]);
          await sessionStore.loadSessions();
        }
        expect(readWorkspace()?.status).toBe('initializing');
      } else {
        await sessionStore.loadSessions();
      }
      expect(readWorkspace()).toMatchObject({ generation, lifecycle, revision: 4 });
      const staleReady = expect(start).rejects.toThrow('superseded');
      complete(7);
      await staleReady;
      await vi.waitFor(() => expect(sessionStore.loading).toBe(false));
      expect(readWorkspace()).toMatchObject({ generation, lifecycle, editorReady: false });
      expect(sessionStore.isSessionInitializing(workspace.id)).toBe(false);
      expect(sessionStore.getTerminalsForSession(workspace.id)).toBeNull();
    });

    it('REQ-SESSION-017: Error after a lost Start acknowledgement reloads authoritative session state', async () => {
      const entry = { id: 'session00123', name: 'Workspace', workspace: 'terminal' as const,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() };
      mockGetSessions.mockResolvedValueOnce([{ ...entry, status: 'stopped', lifecycle: 'stopped', generation: 6, revision: 1 }])
        .mockResolvedValue([{ ...entry, status: 'running', lifecycle: 'running', generation: 7, revision: 3 }]);
      await sessionStore.loadSessions();
      const client = await vi.importActual<typeof api>('../../api/client');
      vi.mocked(api.startSession).mockImplementationOnce(client.startSession);
      vi.stubGlobal('fetch', vi.fn<typeof fetch>()
        .mockRejectedValueOnce(new Error('Start acknowledgement lost'))
        .mockResolvedValueOnce(Response.json({ stage: 'error', generation: 6, progress: 0, message: 'Previous run failed',
          details: { bucketName: 'test', container: 'test', path: '/workspace' } })));
      try {
        await expect(sessionStore.startSession(entry.id)).rejects.toThrow('This Start could not be confirmed');
        expect(sessionStore.isSessionInitializing(entry.id)).toBe(false);
        expect(sessionStore.sessions.find(({ id }) => id === entry.id))
          .toMatchObject({ status: 'running', generation: 7, revision: 3 });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('REQ-IDE-049 AC3: marks a failed VS Code start as an editor-timeout retry', async () => {
      mockGetSessions.mockResolvedValue([{
        id: 'session-1', name: 'Editor', workspace: 'vscode', editorReadyError: true,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: { 'session-1': { status: 'running', ptyActive: false, editorReadyError: true } },
        maxSessions: 3,
      } as never);
      await sessionStore.loadSessions();
      vi.mocked(api.startSession).mockReturnValue(() => {});

      void sessionStore.startSession('session-1');

      expect(api.startSession).toHaveBeenCalledWith(
        'session-1', expect.any(Function), expect.any(Function), expect.any(Function),
        { retryEditorTimeout: true },
      );
    });

    it('REQ-STOR-023 AC5 / REQ-AGENT-175: projects runtime incompatibility without claiming an active update and clears it after compatible status', async () => {
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3, managedReleaseStatus: 'update_pending',
        managedReleaseBlockedReason: 'runtime_incompatible', preseedNeedsUpgrade: false,
      });
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.managedReleaseStatus).toBe('update_pending');
      expect(sessionStore.managedReleaseBlockedReason).toBe('runtime_incompatible');
      expect(sessionStore.preseedUpgrading).toBe(false);
      expect(sessionStore.managedReleaseProgress).toBeNull();

      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false,
      });
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.managedReleaseStatus).toBe('current');
      expect(sessionStore.managedReleaseBlockedReason).toBeNull();
    });

    it.each(['pending', 'failed'] as const)('REQ-STOR-022 AC3 / REQ-AGENT-175: a typed start gate stays visible while ancillary status is %s, independently of batch status', async (statusRead) => {
      mockGetSessions.mockResolvedValue([{
        id: 'session-1',
        name: 'Test Session',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: { 'session-1': { status: 'stopped', ptyActive: false } },
        maxSessions: 3,
      } as never);
      await sessionStore.loadSessions();
      mockGetBatchSessionStatus.mockRejectedValue(new Error('Batch status unavailable'));
      let finishStatus!: (value: Awaited<ReturnType<typeof api.getSessionAncillaryStatus>>) => void;
      let failStatus!: (error: Error) => void;
      mockGetSessionAncillaryStatus.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finishStatus = resolve;
        failStatus = reject;
      }));
      let rejectStart: ((error: string, code?: string) => void) | undefined;
      vi.mocked(api.startSession).mockImplementation((_id, _progress, _complete, onError) => {
        rejectStart = onError;
        return () => {};
      });

      const starting = sessionStore.startSession('session-1');
      const rejected = expect(starting).rejects.toThrow(/update is pending/i);
      rejectStart?.('Container start failed: Managed environment update is pending', 'MANAGED_ENVIRONMENT_UPDATE_PENDING');
      // The typed rejection must project the block before any GET completes.
      expect(sessionStore.managedReleaseStatus).toBe('update_pending');
      expect(sessionStore.managedReleaseProgress).toBeNull();
      await rejected;
      if (statusRead === 'failed') {
        failStatus(new Error('Managed status unavailable'));
        await Promise.resolve();
        expect(sessionStore.managedReleaseStatus).toBe('update_pending');
      } else {
        finishStatus({ maxSessions: 3, managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: false });
        await vi.waitFor(() => expect(sessionStore.managedReleaseStatus).toBe('upgrading'));
      }
    });
  });

  describe('metrics from batch-status', () => {
    beforeEach(async () => {
      // Clear stale polling intervals from previous tests (fake timer reset invalidates handles)
      sessionStore.stopAllPolling();

      // Reset session state so the next loadSessions sees a fresh transition to 'running'
      mockGetSessions.mockResolvedValue([]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });
      await sessionStore.loadSessions();

      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: { 'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' } }, maxSessions: 3 });

      await sessionStore.loadSessions();
    });

    it('should populate metrics from batch-status during loadSessions', async () => {
      // batch-status returns metrics from KV (pushed by container schedule)
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': {
          status: 'running',
          ptyActive: true,
          metrics: { cpu: '25%', mem: '512MB', hdd: '1.2GB', syncStatus: 'success', updatedAt: '2026-02-20T00:00:00Z' },
        },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();

      const metrics = sessionStore.getMetricsForSession('session-1');

      expect(metrics).not.toBeNull();
      expect(metrics!.cpu).toBe('25%');
      expect(metrics!.mem).toBe('512MB');
      expect(metrics!.hdd).toBe('1.2GB');
    });

    it('should populate metrics from batch-status during refreshSessionStatuses', async () => {
      // First load sessions
      await sessionStore.loadSessions();

      // Now refresh with updated metrics
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': {
          status: 'running',
          ptyActive: true,
          metrics: { cpu: '80%', mem: '2GB', hdd: '3GB', syncStatus: 'success', updatedAt: '2026-02-20T01:00:00Z' },
        },
      }, maxSessions: 3 });
      await sessionStore.refreshSessionStatuses();

      const metrics = sessionStore.getMetricsForSession('session-1');
      expect(metrics).not.toBeNull();
      expect(metrics!.cpu).toBe('80%');
      expect(metrics!.mem).toBe('2GB');
    });

    it('refreshSessionStatuses updates storage stats from ancillary response', async () => {
      // First load sessions
      await sessionStore.loadSessions();

      // Force a slower ancillary refresh with cached storage projection.
      mockGetSessionAncillaryStatus.mockResolvedValue({
        maxSessions: 3,
        storageStats: { totalFiles: 50, totalFolders: 5, totalSizeBytes: 2000 },
      });
      await sessionStore.refreshSessionStatuses(true);

      // Verify storage store stats were updated via updateStatsFromBatch
      const { storageStore } = await import('../../stores/storage');
      expect(storageStore.stats).toEqual({
        totalFiles: 50,
        totalFolders: 5,
        totalSizeBytes: 2000,
      });
    });

    it('stopAllPolling should stop all active startup polling', async () => {
      await sessionStore.loadSessions();
      mockGetStartupStatus.mockClear();

      sessionStore.stopAllPolling();

      await vi.advanceTimersByTimeAsync(5000);

      // No new polls should have happened
      expect(mockGetStartupStatus.mock.calls.length).toBe(0);
    });
  });

  describe('renameSession', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Original Name',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      await sessionStore.loadSessions();
    });

    it('should call API and update local state', async () => {
      const mockUpdateSession = vi.mocked(api.updateSession);
      mockUpdateSession.mockResolvedValue({
        id: 'session-1',
        name: 'New Name',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      });

      await sessionStore.renameSession('session-1', 'New Name');

      expect(mockUpdateSession).toHaveBeenCalledWith('session-1', { name: 'New Name' });
      const session = sessionStore.sessions.find((s: { id: string }) => s.id === 'session-1');
      expect(session?.name).toBe('New Name');
    });

    it('REQ-SESSION-027 AC2: shows the name the server accepted, not the one typed', async () => {
      const mockUpdateSession = vi.mocked(api.updateSession);
      mockUpdateSession.mockResolvedValue({
        id: 'session-1',
        name: 'Sanitized Name',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      });

      await sessionStore.renameSession('session-1', 'Sanitized/Name!');

      const session = sessionStore.sessions.find((s: { id: string }) => s.id === 'session-1');
      expect(session?.name).toBe('Sanitized Name');
    });

    it('REQ-SESSION-027 AC3: should set error on API failure', async () => {
      const mockUpdateSession = vi.mocked(api.updateSession);
      mockUpdateSession.mockRejectedValue(new Error('Rename failed'));
      sessionStore.initializeTerminalsForSession('session-1');
      sessionStore.setActiveSession('session-1');
      const sessionsBefore = JSON.parse(JSON.stringify(sessionStore.sessions));
      const terminalsBefore = JSON.parse(JSON.stringify(sessionStore.getTerminalsForSession('session-1')));
      const activeBefore = sessionStore.activeSessionId;

      await sessionStore.renameSession('session-1', 'New Name');

      expect(sessionStore.error).toBe('Rename failed');
      expect(sessionStore.sessions).toEqual(sessionsBefore);
      expect(sessionStore.getTerminalsForSession('session-1')).toEqual(terminalsBefore);
      expect(sessionStore.activeSessionId).toBe(activeBefore);
    });

    it('should not update state if session not found locally', async () => {
      const mockUpdateSession = vi.mocked(api.updateSession);
      mockUpdateSession.mockResolvedValue({
        id: 'nonexistent',
        name: 'New Name',
        createdAt: new Date().toISOString(),
        lastAccessedAt: new Date().toISOString(),
      });

      await sessionStore.renameSession('nonexistent', 'New Name');

      // API was still called
      expect(mockUpdateSession).toHaveBeenCalledWith('nonexistent', { name: 'New Name' });
      // Original session unchanged
      const session = sessionStore.sessions.find((s: { id: string }) => s.id === 'session-1');
      expect(session?.name).toBe('Original Name');
    });
  });

  describe('tab invariants', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Immutable Tab Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      await sessionStore.loadSessions();
      sessionStore.initializeTerminalsForSession('session-1');
      sessionStore.addTerminalTab('session-1'); // tab 2
    });

    it('removeTerminalTab should reject removing tab 1', () => {
      const before = sessionStore.getTerminalsForSession('session-1');
      const beforeIds = before?.tabs.map((tab) => tab.id) || [];
      const beforeOrder = before?.tabOrder || [];

      const removed = sessionStore.removeTerminalTab('session-1', '1');

      expect(removed).toBe(false);
      expect(terminal.terminalStore.dispose).not.toHaveBeenCalledWith('session-1', '1');

      const after = sessionStore.getTerminalsForSession('session-1');
      expect(after?.tabs.map((tab) => tab.id)).toEqual(beforeIds);
      expect(after?.tabOrder).toEqual(beforeOrder);
    });
  });

  describe('refreshSessionStatuses consecutive-miss threshold', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();
    });

    it('should not remove session after 1 miss', async () => {
      // Session missing from batch status
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some(s => s.id === 'session-1')).toBe(true);
    });

    it('should not remove session after 2 misses', async () => {
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some(s => s.id === 'session-1')).toBe(true);
    });

    it('should remove session after 3 consecutive misses', async () => {
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some(s => s.id === 'session-1')).toBe(false);
    });

    it('should reset miss counter when session reappears', async () => {
      // Miss once
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });
      await sessionStore.refreshSessionStatuses();

      // Miss twice
      await sessionStore.refreshSessionStatuses();

      // Reappear — counter resets
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });
      await sessionStore.refreshSessionStatuses();

      // Miss again — should survive (counter reset to 0, now at 1)
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });
      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some(s => s.id === 'session-1')).toBe(true);

      // Third miss after reset — now removed
      await sessionStore.refreshSessionStatuses();
      expect(sessionStore.sessions.some(s => s.id === 'session-1')).toBe(false);
    });
  });

  describe('updateSessionStatus does not start metrics polling', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();
    });

    it('should not start metrics polling when setting status to running', async () => {
      mockGetStartupStatus.mockClear();

      sessionStore.updateSessionStatus('session-1', 'running');

      // Advance time — no polling should have started
      await vi.advanceTimersByTimeAsync(2000);

      expect(mockGetStartupStatus).not.toHaveBeenCalled();
    });

    it('should stop metrics polling when setting status to stopped', async () => {
      // Manually start metrics polling first
      sessionStore.initializeTerminalsForSession('session-1');
      mockGetStartupStatus.mockResolvedValue({
        stage: 'ready',
        progress: 100,
        message: 'Ready',
        details: {
          container: 'container-1',
          bucketName: 'test-bucket',
          path: '/workspace',
          cpu: '5%',
          mem: '256MB',
        },
      });

      // loadSessions with running status starts polling via initializeTerminalsForSession path
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();

      mockGetStartupStatus.mockClear();

      // Setting to stopped should stop polling
      sessionStore.updateSessionStatus('session-1', 'stopped');

      await vi.advanceTimersByTimeAsync(5000);

      expect(mockGetStartupStatus).not.toHaveBeenCalled();
    });
  });

  describe('KV-pushed metrics', () => {
    it('should populate sessionMetrics from batch-status metrics during refresh', async () => {
      mockGetSessions.mockResolvedValue([{
        id: 'session-1', name: 'Test', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, metrics: { cpu: '25%', mem: '512MB', hdd: '1.2GB', syncStatus: 'success' } },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();

      const metrics = sessionStore.getMetricsForSession('session-1');
      expect(metrics).toBeTruthy();
      expect(metrics?.cpu).toBe('25%');
      expect(metrics?.mem).toBe('512MB');
      expect(metrics?.hdd).toBe('1.2GB');
    });

    it('should populate sessionMetrics via loadSessions from batch-status', async () => {
      mockGetSessions.mockResolvedValue([{
        id: 'session-1', name: 'Test', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false, metrics: { cpu: '10%', mem: '128MB', hdd: '500MB', syncStatus: 'syncing' } },
      }, maxSessions: 3 });

      await sessionStore.loadSessions();

      const metrics = sessionStore.getMetricsForSession('session-1');
      expect(metrics).toBeTruthy();
      expect(metrics?.cpu).toBe('10%');
      expect(metrics?.mem).toBe('128MB');
      expect(metrics?.hdd).toBe('500MB');
    });

    it('should update metrics on subsequent refreshSessionStatuses polls', async () => {
      mockGetSessions.mockResolvedValue([{
        id: 'session-1', name: 'Test', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      }]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, metrics: { cpu: '10%', mem: '256MB', hdd: '1GB', syncStatus: 'success' } },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();

      // Verify initial metrics
      expect(sessionStore.getMetricsForSession('session-1')?.cpu).toBe('10%');

      // Update batch-status with new metrics
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, metrics: { cpu: '75%', mem: '1024MB', hdd: '2GB', syncStatus: 'success' } },
      }, maxSessions: 3 });
      await sessionStore.refreshSessionStatuses();

      // Verify updated metrics
      const metrics = sessionStore.getMetricsForSession('session-1');
      expect(metrics?.cpu).toBe('75%');
      expect(metrics?.mem).toBe('1024MB');
      expect(metrics?.hdd).toBe('2GB');
    });
  });

  describe('session limits', () => {
    it('should set maxSessions from ancillary response', async () => {
      mockGetSessions.mockResolvedValue([]);
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 5 });

      await sessionStore.loadSessions();

      expect(sessionStore.maxSessions).toBe(5);
    });

    it('isAtSessionLimit should return true when running count >= maxSessions', async () => {
      const sessions = [
        { id: 's1', name: 'S1', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
        { id: 's2', name: 'S2', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
        { id: 's3', name: 'S3', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
      ];
      mockGetSessions.mockResolvedValue(sessions);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: {
          s1: { status: 'running', ptyActive: true },
          s2: { status: 'running', ptyActive: true },
          s3: { status: 'running', ptyActive: true },
        },
        maxSessions: 3,
      });

      await sessionStore.loadSessions();
      // Set all to running
      sessionStore.updateSessionStatus('s1', 'running');
      sessionStore.updateSessionStatus('s2', 'running');
      sessionStore.updateSessionStatus('s3', 'running');

      expect(sessionStore.isAtSessionLimit()).toBe(true);
    });

    it('isAtSessionLimit should return false when under the limit', async () => {
      const sessions = [
        { id: 's1', name: 'S1', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
        { id: 's2', name: 'S2', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
      ];
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3 });
      mockGetSessions.mockResolvedValue(sessions);
      mockGetBatchSessionStatus.mockResolvedValue({
        statuses: {
          s1: { status: 'running', ptyActive: true },
          s2: { status: 'stopped', ptyActive: false },
        },
        maxSessions: 3,
      });

      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus({ afterCurrent: true });
      sessionStore.updateSessionStatus('s1', 'running');
      sessionStore.updateSessionStatus('s2', 'stopped');
      expect(sessionStore.maxSessions).toBe(3);

      expect(sessionStore.isAtSessionLimit()).toBe(false);
    });

    it('initializing sessions should count toward the limit', async () => {
      const sessions = [
        { id: 's1', name: 'S1', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
        { id: 's2', name: 'S2', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
        { id: 's3', name: 'S3', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
      ];
      mockGetSessions.mockResolvedValue(sessions);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.loadSessions();
      // 2 running + 1 initializing = 3 >= limit
      sessionStore.updateSessionStatus('s1', 'running');
      sessionStore.updateSessionStatus('s2', 'running');
      sessionStore.updateSessionStatus('s3', 'initializing');

      expect(sessionStore.isAtSessionLimit()).toBe(true);
    });
  });

  describe('localStorage persistence', () => {
    it('should persist terminal state to localStorage', () => {
      // Use a unique session ID to avoid conflicts
      const uniqueSessionId = `session-persist-${Date.now()}`;
      sessionStore.initializeTerminalsForSession(uniqueSessionId);

      const stored = localStorage.getItem('codeflare:terminalsPerSession');
      expect(stored).not.toBeNull();

      const parsed = JSON.parse(stored!);
      expect(parsed[uniqueSessionId]).toBeDefined();

      // Cleanup
      sessionStore.cleanupTerminalsForSession(uniqueSessionId);
    });

    it('should restore terminal state from localStorage on store initialization', () => {
      // Use a unique session ID
      const uniqueSessionId = `session-restore-${Date.now()}`;

      // Pre-populate localStorage
      const mockState = {
        [uniqueSessionId]: {
          tabs: [{ id: '1', createdAt: new Date().toISOString() }],
          activeTabId: '1',
          tabOrder: ['1'],
          tiling: { enabled: false, layout: 'tabbed' },
        },
      };
      localStorage.setItem('codeflare:terminalsPerSession', JSON.stringify(mockState));

      // Re-initialize the session
      sessionStore.initializeTerminalsForSession(uniqueSessionId);

      const terminals = sessionStore.getTerminalsForSession(uniqueSessionId);
      expect(terminals).not.toBeNull();

      // Cleanup
      sessionStore.cleanupTerminalsForSession(uniqueSessionId);
    });

    it('should restore tab 1 if persisted state is missing it', () => {
      const uniqueSessionId = `session-missing-tab1-${Date.now()}`;
      const mockState = {
        [uniqueSessionId]: {
          tabs: [{ id: '2', createdAt: new Date().toISOString() }],
          activeTabId: '2',
          tabOrder: ['2'],
          tiling: { enabled: false, layout: 'tabbed' },
        },
      };
      localStorage.setItem('codeflare:terminalsPerSession', JSON.stringify(mockState));

      sessionStore.initializeTerminalsForSession(uniqueSessionId);

      const terminals = sessionStore.getTerminalsForSession(uniqueSessionId);
      expect(terminals).not.toBeNull();
      expect(terminals!.tabs.map((tab) => tab.id)).toEqual(['1', '2']);
      expect(terminals!.tabOrder).toEqual(['1', '2']);
      expect(terminals!.activeTabId).toBe('2');

      sessionStore.cleanupTerminalsForSession(uniqueSessionId);
    });
  });

  describe('applyMetricsUpdate', () => {
    it('applyMetricsUpdate populates sessionMetrics from batch status', () => {
      const sessionMetrics: Record<string, any> = {};
      const metrics = { cpu: '25%', mem: '512MB', hdd: '2GB', syncStatus: 'success' };

      applyMetricsUpdate(sessionMetrics, 'session-1', metrics);

      expect(sessionMetrics['session-1']).toEqual({
        bucketName: '...',
        syncStatus: 'success',
        cpu: '25%',
        mem: '512MB',
        hdd: '2GB',
      });
    });

    it('applyMetricsUpdate preserves existing bucketName', () => {
      const sessionMetrics: Record<string, any> = {
        'session-1': { bucketName: 'my-bucket', syncStatus: 'pending', cpu: '...', mem: '...', hdd: '...' },
      };
      const metrics = { cpu: '50%', mem: '1GB', hdd: '4GB', syncStatus: 'syncing' };

      applyMetricsUpdate(sessionMetrics, 'session-1', metrics);

      expect(sessionMetrics['session-1'].bucketName).toBe('my-bucket');
      expect(sessionMetrics['session-1'].cpu).toBe('50%');
    });
  });

  describe('loadSessions batch status error handling', () => {
    it('should log error and set error state when getBatchSessionStatus fails', async () => {
      mockGetSessions.mockResolvedValue([
        { id: 'session-1', name: 'Test', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString() },
      ]);
      mockGetBatchSessionStatus.mockRejectedValue(new Error('Batch status network error'));

      await sessionStore.loadSessions();

      // The fetched session still loads even when a locally initializing session
      // is retained across the successful list response.
      expect(sessionStore.sessions.some((session) => session.id === 'session-1')).toBe(true);
      // Error state should be set
      expect(sessionStore.error).toBe('Batch status network error');
    });
  });

  describe('REQ-SESSION-018 negative KV evidence guard', () => {
    const runningSession = {
      id: 'session-1',
      name: 'Test Session',
      createdAt: '2026-09-02T18:00:00.000Z',
      lastAccessedAt: '2026-09-02T18:00:00.000Z',
    };

    async function loadRunningSession(): Promise<void> {
      mockGetSessions.mockResolvedValue([runningSession]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();
      expect(sessionStore.sessions[0]?.status).toBe('running');
    }

    it('keeps a newly-running session when polling sees stale stopped metadata', async () => {
      await loadRunningSession();
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions[0]?.status).toBe('running');
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalled();
    });

    it('keeps a guarded session through repeated missing batch entries', async () => {
      await loadRunningSession();
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some((session) => session.id === 'session-1')).toBe(true);
    });

    it('keeps a transport-owned session after startup guard expiry when polling sees stopped', async () => {
      await loadRunningSession();
      terminalLifecycle.ownedSessionIds.add('session-1');
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.activeSessionId).toBeNull();
      expect(sessionStore.sessions[0]?.status).toBe('running');
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalled();
    });

    it('keeps a transport-owned session through repeated missing entries after guard expiry', async () => {
      await loadRunningSession();
      terminalLifecycle.ownedSessionIds.add('session-1');
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();
      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions.some((session) => session.id === 'session-1')).toBe(true);
    });

    it('applies the same protection to full-load stopped metadata', async () => {
      await loadRunningSession();
      terminalLifecycle.ownedSessionIds.add('session-1');
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });

      await sessionStore.loadSessions();

      expect(sessionStore.sessions[0]?.status).toBe('running');
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalled();
    });

    it('preserves a transport-owned local record through a full-list omission', async () => {
      await loadRunningSession();
      terminalLifecycle.ownedSessionIds.add('session-1');
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      mockGetSessions.mockResolvedValue([]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {}, maxSessions: 3 });

      await sessionStore.loadSessions();

      expect(sessionStore.sessions.some((session) => session.id === 'session-1')).toBe(true);
      expect(terminal.terminalStore.disposeSession).not.toHaveBeenCalledWith('session-1');
    });

    it('accepts stopped metadata after both guard and transport ownership end', async () => {
      await loadRunningSession();
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.sessions[0]?.status).toBe('stopped');
      expect(terminal.terminalStore.disposeSession).toHaveBeenCalledWith('session-1');
    });

  });

  describe('disposeSession on server-side stop', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();
      // Mark session as running in existingStatuses, then leave startup guard.
      sessionStore.updateSessionStatus('session-1', 'running');
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 1);
    });

    it('calls disposeSession when session transitions from running to stopped', async () => {
      const mockDisposeSession = vi.mocked(terminal.terminalStore.disposeSession);
      mockDisposeSession.mockClear();

      // Batch status now reports stopped — container hibernated/crashed
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'stopped', ptyActive: false },
      }, maxSessions: 3 });

      await sessionStore.loadSessions();

      expect(mockDisposeSession).toHaveBeenCalledWith('session-1');
    });

    it('does not call disposeSession when session stays running', async () => {
      const mockDisposeSession = vi.mocked(terminal.terminalStore.disposeSession);
      mockDisposeSession.mockClear();

      // Batch status still reports running — no transition
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true, startupStage: 'ready' },
      }, maxSessions: 3 });

      await sessionStore.loadSessions();

      expect(mockDisposeSession).not.toHaveBeenCalled();
    });
  });

  describe('session list polling', () => {
    it('REQ-SESSION-010 AC3: requests batch status again after the configured interval', async () => {
      mockGetBatchSessionStatus.mockClear();

      sessionStore.startSessionListPolling();
      await vi.advanceTimersByTimeAsync(SESSION_POLL_STABLE_MS - 1);
      expect(mockGetBatchSessionStatus).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(mockGetBatchSessionStatus).toHaveBeenCalledTimes(1);
    });
  });

  describe('auth expiry detection', () => {
    beforeEach(async () => {
      mockGetSessions.mockResolvedValue([
        {
          id: 'session-1',
          name: 'Test Session',
          createdAt: new Date().toISOString(),
          lastAccessedAt: new Date().toISOString(),
        },
      ]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {
        'session-1': { status: 'running', ptyActive: true },
      }, maxSessions: 3 });
      await sessionStore.loadSessions();
    });

    it('should set authExpired when refreshSessionStatuses gets a 401 ApiError', async () => {
      const { ApiError } = await import('../../api/fetch-helper');
      mockGetBatchSessionStatus.mockRejectedValue(
        new ApiError('Authentication expired', 401, 'Unauthorized')
      );

      expect(sessionStore.authExpired).toBe(false);

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.authExpired).toBe(true);
    });

    it('should stop session list polling after auth expiry', async () => {
      const { ApiError } = await import('../../api/fetch-helper');
      mockGetBatchSessionStatus.mockRejectedValue(
        new ApiError('Authentication expired', 401, 'Unauthorized')
      );

      sessionStore.startSessionListPolling();
      await sessionStore.refreshSessionStatuses();

      // Clear mock to track new calls
      mockGetBatchSessionStatus.mockClear();

      // Advance past several poll intervals — no new calls should happen
      await vi.advanceTimersByTimeAsync(30_000);

      expect(mockGetBatchSessionStatus).not.toHaveBeenCalled();
    });

    it('should not set authExpired on non-auth errors', async () => {
      mockGetBatchSessionStatus.mockRejectedValue(new Error('Network timeout'));

      await sessionStore.refreshSessionStatuses();

      expect(sessionStore.authExpired).toBe(false);
    });
  });

  describe('managed upgrade retry episodes (REQ-AGENT-049, REQ-STOR-033/036/037/040)', () => {
    const upgradeUrl = '/api/storage/seed/agent-configs/upgrade';
    const completedUpgrade = {
      success: true, bucketCreated: false, written: [], skipped: [], deleted: [], warnings: [],
      managedReleaseProgress: { phase: 'finalizing' as const, completed: 61, total: 61 },
    };
    const completedBakedUpgrade = { success: true, bucketCreated: false, written: [], skipped: [] };
    // Optional only so the RED tests compile before this public recovery action exists.
    // Missing recovery must fail on dispatched HTTP behavior, not a missing-method exception.
    const retryStore = sessionStore as typeof sessionStore & {
      readonly preseedUpgradeFailed?: boolean;
      retryPreseedUpgrade?: () => Promise<void>;
    };
    const http = vi.fn<typeof fetch>();
    let batch: Awaited<ReturnType<typeof api.getSessionAncillaryStatus>>;
    let nextUpgrade: Promise<Response> | undefined;
    let pendingResponses: Array<(response: Response) => void>;

    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    const upgradeRequests = () => http.mock.calls.filter(([url, init]) => url === upgradeUrl && init?.method === 'POST');
    const mutations = () => http.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url);
    const deferUpgrade = () => {
      let finish!: (response: Response) => void;
      nextUpgrade = new Promise<Response>((resolve) => { finish = resolve; });
      pendingResponses.push(finish);
      return finish;
    };

    beforeEach(async () => {
      sessionStore.stopSessionListPolling();
      nextUpgrade = undefined;
      pendingResponses = [];
      batch = { maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false };
      const [client, storage] = await Promise.all([
        vi.importActual<typeof api>('../../api/client'),
        vi.importActual<typeof storageApi>('../../api/storage'),
      ]);
      // Keep unrelated store collaborators stubbed, but exercise the real HTTP clients,
      // including response validation and upgrade-vs-full-Recreate endpoint selection.
      mockGetSessions.mockImplementation(client.getSessions);
      mockGetBatchSessionStatus.mockImplementation(client.getBatchSessionStatus);
      mockGetSessionAncillaryStatus.mockImplementation(client.getSessionAncillaryStatus);
      mockUpgradeAgentConfigs.mockReset().mockImplementation(storage.upgradeAgentConfigs);
      mockRecreateAgentConfigs.mockReset().mockImplementation(storage.recreateAgentConfigs);
      http.mockReset().mockImplementation(async (input, init) => {
        const url = new URL(String(input), 'https://codeflare.test');
        if (url.pathname === '/api/sessions' && !init?.method) return json({ sessions: [] });
        if (url.pathname === '/api/sessions/batch-status' && !init?.method) return json({ statuses: {} });
        if (url.pathname === '/api/sessions/ancillary-status' && !init?.method) return json(batch);
        if (url.pathname === upgradeUrl && init?.method === 'POST') {
          const response = nextUpgrade;
          nextUpgrade = undefined;
          return response ?? json(completedUpgrade);
        }
        throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${input}`);
      });
      vi.stubGlobal('fetch', http);
      // Close any preceding episode through an authoritative public observation.
      // Catalog/status reads publish independently; the ancillary owner applies metadata.
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      http.mockClear();
      mockCreateSession.mockClear();
      mockRecreateAgentConfigs.mockClear();
      batch = { maxSessions: 3, managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: true };
    });

    afterEach(async () => {
      // A RED assertion must not leave a deferred request occupying the shared store.
      for (const finish of pendingResponses) finish(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      batch = { maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      mockGetSessions.mockResolvedValue([]);
      mockGetBatchSessionStatus.mockResolvedValue({ statuses: {} });
      mockGetSessionAncillaryStatus.mockResolvedValue({ maxSessions: 3 });
      mockUpgradeAgentConfigs.mockReset().mockResolvedValue(completedUpgrade);
      mockRecreateAgentConfigs.mockReset().mockResolvedValue(completedUpgrade);
      vi.unstubAllGlobals();
    });

    it('posts a successful upgrade once while stale true status keeps being observed', async () => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.preseedUpgrading).toBe(true);
      finish(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');

      for (const progress of [
        { phase: 'planning' as const, completed: 0, total: 61 },
        { phase: 'writing' as const, completed: 25, total: 61 },
        { phase: 'finalizing' as const, completed: 61, total: 61 },
      ]) {
        batch = { ...batch, managedReleaseProgress: progress };
        await sessionStore.refreshSessionStatuses(true);
        await sessionStore.refreshSessionAncillaryStatus();
        await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
        expect(sessionStore.managedReleaseStatus).toBe('upgrading');
        expect(sessionStore.managedReleaseProgress).toEqual(progress);
        expect(mutations()).toEqual([upgradeUrl]);
      }
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(upgradeRequests()).toHaveLength(1);
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(sessionStore.managedReleaseProgress).toEqual(batch.managedReleaseProgress);
      expect(mutations()).toEqual([upgradeUrl]);
    });

    it('does not claim current from a successful POST without completion progress', async () => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      finish(json({ success: true, bucketCreated: false, written: [], skipped: [] }));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(sessionStore.managedReleaseProgress).toBeNull();
      batch = { maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.managedReleaseStatus).toBe('current');
      expect(upgradeRequests()).toHaveLength(1);
    });

    it('does not automatically retry a failed upgrade on repeated true polls and exposes recovery', async () => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      finish(json({ error: 'Upgrade unavailable' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      for (let poll = 0; poll < 3; poll++) {
        await sessionStore.refreshSessionStatuses(true);
        await sessionStore.refreshSessionAncillaryStatus();
        await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
        expect(retryStore.preseedUpgradeFailed).toBe(true);
        expect(sessionStore.managedReleaseStatus).toBe('upgrading');
        expect(mutations()).toEqual([upgradeUrl]);
      }

      expect(upgradeRequests()).toHaveLength(1);
      expect(retryStore.preseedUpgradeFailed).toBe(true);
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
    });

    it('REQ-AGENT-049: clears a failed baked attempt when polling reports no upgrade needed without managed status', async () => {
      batch = { maxSessions: 3, preseedNeedsUpgrade: true, preseedUpgradeTarget: 'baked-a' };
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      finish(json({ error: 'Upgrade unavailable' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      expect(sessionStore.preseedUpgradeFailed).toBe(true);
      expect(sessionStore.managedReleaseStatus).toBeNull();

      // Another tab completed the baked upgrade. Its status has no managed fields.
      batch = { ...batch, preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();

      expect(sessionStore.preseedUpgradeFailed).toBe(false);
      await sessionStore.retryPreseedUpgrade();
      expect(mutations()).toEqual([upgradeUrl]);
      expect(sessionStore.managedReleaseStatus).toBeNull();
    });

    it.each(['success', 'failure'] as const)('REQ-AGENT-049: attempts a changed baked target without managed status after target A %s', async (outcome) => {
      batch = { maxSessions: 3, preseedNeedsUpgrade: true, preseedUpgradeTarget: 'baked-a' };
      const first = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      first(outcome === 'success' ? json(completedBakedUpgrade) : json({ error: 'Target A failed' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(upgradeRequests()).toHaveLength(1);

      const finishB = deferUpgrade();
      batch = { ...batch, preseedUpgradeTarget: 'baked-b' };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.preseedUpgrading).toBe(true);
      expect(sessionStore.preseedUpgradeFailed).toBe(false);
      finishB(json(completedBakedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      for (const target of ['baked-b', 'baked-a', 'baked-b']) {
        batch = { ...batch, preseedUpgradeTarget: target };
        await sessionStore.refreshSessionStatuses(true);
        await sessionStore.refreshSessionAncillaryStatus();
        await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      }
      expect(mutations()).toEqual([upgradeUrl, upgradeUrl]);
      expect(sessionStore.preseedUpgradeFailed).toBe(false);
      expect(sessionStore.managedReleaseStatus).toBeNull();
    });

    it.each([undefined, 'target-a'])('allows a later automatic upgrade after false/current, including the same target (%s)', async (target) => {
      batch = { ...batch, ...{ preseedUpgradeTarget: target } };
      const first = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      first(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      batch = { maxSessions: 3, managedReleaseStatus: 'current', preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.managedReleaseStatus).toBe('current');
      expect(sessionStore.managedReleaseProgress).toBeNull();

      const later = deferUpgrade();
      batch = {
        maxSessions: 3, managedReleaseStatus: 'upgrading', preseedNeedsUpgrade: true,
        ...{ preseedUpgradeTarget: target },
      };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.preseedUpgrading).toBe(true);
      later(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(upgradeRequests()).toHaveLength(2);
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(mutations()).toEqual([upgradeUrl, upgradeUrl]);
    });

    it.each(['success', 'failure'] as const)('attempts target B without an intervening false after target A %s, but does not repeat either target', async (outcome) => {
      batch = { ...batch, ...{ preseedUpgradeTarget: 'target-a' } };
      const first = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      first(outcome === 'success' ? json(completedUpgrade) : json({ error: 'Target A failed' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      const postsAfterStaleA = upgradeRequests().length;

      // A release activated while this tab was hidden: no false/current was observed.
      const finishB = deferUpgrade();
      batch = { ...batch, ...{ preseedUpgradeTarget: 'target-b' } };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.preseedUpgrading).toBe(true);
      expect(retryStore.preseedUpgradeFailed).toBeFalsy();
      finishB(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      const postsAfterB = upgradeRequests().length;
      // Out-of-order target observations must not restart either completed attempt.
      for (const target of ['target-b', 'target-a', 'target-b']) {
        batch = { ...batch, ...{ preseedUpgradeTarget: target } };
        await sessionStore.refreshSessionStatuses(true);
        await sessionStore.refreshSessionAncillaryStatus();
        await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      }

      expect([postsAfterStaleA, postsAfterB, upgradeRequests().length]).toEqual([1, 2, 2]);
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(mutations()).toEqual([upgradeUrl, upgradeUrl]);
    });

    it.each(['current', 'update_pending'] as const)('ignores a late success after newer %s status', async (status) => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      batch = { maxSessions: 3, managedReleaseStatus: status, preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      expect(sessionStore.managedReleaseStatus).toBe(status);
      expect(sessionStore.managedReleaseProgress).toBeNull();

      finish(json(completedUpgrade));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(sessionStore.managedReleaseStatus).toBe(status);
      expect(sessionStore.managedReleaseProgress).toBeNull();
      expect(retryStore.preseedUpgradeFailed).toBeFalsy();
      expect(sessionStore.error).toBeNull();
      expect(upgradeRequests()).toHaveLength(1);
    });

    it.each(['current', 'update_pending'] as const)('ignores a late failure after newer %s status', async (status) => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      batch = { maxSessions: 3, managedReleaseStatus: status, preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      finish(json({ error: 'Old upgrade failed' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(sessionStore.managedReleaseStatus).toBe(status);
      expect(sessionStore.managedReleaseProgress).toBeNull();
      expect(retryStore.preseedUpgradeFailed).toBeFalsy();
      expect(sessionStore.error).toBeNull();
      expect(upgradeRequests()).toHaveLength(1);
    });

    it('manually retries the current need once through the upgrade endpoint, never session creation or full Recreate', async () => {
      const existingSessionIds = new Set(sessionStore.sessions.map((session) => session.id));
      const first = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      first(json({ error: 'Upgrade unavailable' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      const finishRetry = deferUpgrade();
      const retry = retryStore.retryPreseedUpgrade?.();
      await vi.waitFor(() => expect(upgradeRequests()).toHaveLength(2));
      expect(sessionStore.preseedUpgrading).toBe(true);
      expect(retryStore.preseedUpgradeFailed).toBeFalsy();
      // Polling and another click cannot dispatch an overlapping attempt.
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      const duplicateRetry = Promise.resolve(retryStore.retryPreseedUpgrade?.()).catch(() => undefined);
      expect(upgradeRequests()).toHaveLength(2);
      finishRetry(json(completedUpgrade));
      await Promise.all([retry, duplicateRetry]);
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));

      expect(mutations()).toEqual([upgradeUrl, upgradeUrl]);
      expect(sessionStore.managedReleaseStatus).toBe('upgrading');
      expect(sessionStore.sessions.filter((session) => !existingSessionIds.has(session.id))).toEqual([]);
      expect(mockCreateSession).not.toHaveBeenCalled();
      expect(mockRecreateAgentConfigs).not.toHaveBeenCalled();
    });

    it.each(['current', 'update_pending'] as const)('does not retry a previous failure after newer %s status', async (status) => {
      const finish = deferUpgrade();
      await sessionStore.loadSessions();
      await sessionStore.refreshSessionAncillaryStatus();
      finish(json({ error: 'Upgrade unavailable' }, 503));
      await vi.waitFor(() => expect(sessionStore.preseedUpgrading).toBe(false));
      batch = { maxSessions: 3, managedReleaseStatus: status, preseedNeedsUpgrade: false };
      await sessionStore.refreshSessionStatuses(true);
      await sessionStore.refreshSessionAncillaryStatus();

      await Promise.resolve(retryStore.retryPreseedUpgrade?.()).catch(() => undefined);

      expect(mutations()).toEqual([upgradeUrl]);
      expect(sessionStore.managedReleaseStatus).toBe(status);
      expect(retryStore.preseedUpgradeFailed).toBeFalsy();
      expect(mockRecreateAgentConfigs).not.toHaveBeenCalled();
    });
  });
});
