import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import Dashboard from '../../components/Dashboard';
import SessionDropdown from '../../components/SessionDropdown';
import SessionSwitcher from '../../components/SessionSwitcher';
import { SESSION_POLL_STABLE_MS, SESSION_POLL_TRANSITION_MS } from '../../lib/constants';
import { createMigrationRetry } from '../../components/MigrationRetryNotice';
import { sessionStore } from '../../stores/session';
import { cloneAttempt, setCloneAttempt } from '../../stores/clone-attempts';
import { terminalStore } from '../../stores/terminal';
import type { Terminal } from '@xterm/xterm';
import type { SessionWithStatus } from '../../types';

// Keep the Dashboard, SessionStatCard, session store, and HTTP client real.
// jsdom can check accessible content and commands, not card dimensions or tap targets.
let scenario = 0;
let id: string;
let sessionPath: string;
const name = 'Shutdown workspace';
const stamp = '2026-11-23T10:00:00.000Z';
type Phase = 'queued' | 'saving' | 'consolidating' | 'finishing' | 'memory-not-merged';
type Lifecycle = 'running' | 'stopping' | 'stopped';
type Projection = { status: Lifecycle; lifecycle: Lifecycle; generation: number; revision: number;
  transcriptBytes?: number; restoreRepoCount?: number; lastStartedAt?: string;
  shutdownPhase?: Phase; mergeDiagnostic?: string; mergeFailure?: 'default-model' | 'no-snapshot'; pendingDelete?: boolean; snapshotUnavailable?: boolean;
  metrics?: { cpu?: string; mem?: string; hdd?: string; updatedAt?: string; syncStatus?: string } };
const otherId = 'othershutdownsession';
let otherShutdown: Projection | undefined;
let catalog: (Projection & { name?: string }) | undefined;
let polled: Projection | undefined;
let operations: string[];
let retryResponse: Promise<Response> | undefined;
let deleteResponse: Promise<Response> | undefined;
let batchResponse: Promise<Response> | undefined;
let onBatchRequest: (() => void) | undefined;
let startupRevision: number | undefined;
let startResponse: Promise<Response> | undefined;

function project(status: Lifecycle, revision: number, shutdownPhase?: Phase, pendingDelete?: boolean, generation = 7) {
  catalog = polled = { status, lifecycle: status, generation, revision, shutdownPhase, pendingDelete };
}

function renderDashboard(extra?: SessionWithStatus, onDelete = (id: string, token?: string) => token ? sessionStore.deleteSession(id, token) : sessionStore.deleteSession(id)) {
  const openTerminal = vi.fn();
  const start = vi.fn();
  const view = render(() => <Dashboard
    sessions={extra ? [...sessionStore.sessions, extra] : sessionStore.sessions}
    migrationRetry={createMigrationRetry()}
    viewState="dashboard"
    onCreateSession={() => {}}
    onStartSession={start}
    onOpenVscodeSession={() => {}}
    onOpenSessionById={openTerminal}
    onStopSession={sessionStore.stopSession}
    onDeleteSession={onDelete}
  />);
  return { ...view, openTerminal, start };
}

const card = () => within(screen.getByTestId(`session-stat-card-${id}`));
const retry = () => card().getByRole('button', { name: 'Retry' });
const resume = () => card().getByRole('button', { name: `Resume session ${name}` });

async function awaitCommand(name: 'deleteSession' | 'retryMemoryConsolidation', submit: () => void) {
  const command = vi.spyOn(sessionStore, name);
  try {
    submit();
    await command.mock.results[0]?.value;
  } finally {
    command.mockRestore();
  }
}
const accepted = (shutdownPhase: Phase, pendingDelete = false) =>
  Response.json({ id, success: true, shutdownPhase, pendingDelete }, { status: 202 });

beforeEach(async () => {
  id = `shutdownsession${++scenario}`;
  sessionPath = `/api/sessions/${id}`;
  catalog = polled = otherShutdown = undefined;
  operations = [];
  startupRevision = undefined;
  startResponse = retryResponse = deleteResponse = batchResponse = onBatchRequest = undefined;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const path = url.pathname;
    if (path === '/api/sessions' && method === 'GET') {
      const row = (id: string, projection: Projection) => ({ id, name, createdAt: stamp, lastAccessedAt: stamp,
        agentType: 'pi', workspace: 'terminal', terminalMode: 'classic', ...projection });
      return Response.json({ sessions: [...(catalog ? [row(id, catalog)] : []),
        ...(otherShutdown ? [row(otherId, otherShutdown)] : [])] });
    }
    if (path === '/api/sessions/batch-status') {
      onBatchRequest?.();
      return batchResponse ?? Response.json({ statuses: { ...(polled ? { [id]: polled } : {}),
        ...(otherShutdown ? { [otherId]: otherShutdown } : {}) } });
    }
    if (url.searchParams.get('sessionId') === id) {
      if (path === '/api/container/start' && method === 'POST') return startResponse ?? Response.json({ generation: 7 });
      if (path === '/api/container/startup-status') return Response.json({ stage: 'ready', generation: 7, revision: startupRevision,
        progress: 100, message: 'Ready', details: { bucketName: 'test-bucket', container: 'container', path: '/workspace' } });
    }
    if (path === '/api/sessions/ancillary-status') return Response.json({ maxSessions: 3 });
    if (path === '/api/user/ensure-r2-token' || path === '/api/user/r2-status') return Response.json({ ready: false });
    if (path === '/api/preferences') return Response.json({ userTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (path === '/api/github/status') return Response.json({ enabled: false, connected: false });
    if (path === '/api/storage/stats') return Response.json({ totalFiles: 0, totalFolders: 0, totalSizeBytes: 0 });
    operations.push(`${method} ${path}${url.searchParams.has('discardMemory') ? url.search : ''}`);
    if (path === `${sessionPath}/retry-memory-consolidation` && method === 'POST') {
      return retryResponse ?? accepted('queued', polled?.pendingDelete);
    }
    if (path === `${sessionPath}/kill` && method === 'POST') return Response.json({ id, success: true, stopped: true });
    if (path === `${sessionPath}/stop` && method === 'POST') return accepted('queued');
    if (path === sessionPath && method === 'DELETE') return deleteResponse ?? accepted('queued', true);
    throw new Error(`Unexpected HTTP request: ${method} ${path}`);
  });
  await sessionStore.loadSessions();
});

afterEach(() => {
  cleanup();
  terminalStore.disposeSession(id);
  sessionStore.stopSessionListPolling();
  sessionStore.stopR2Polling();
  sessionStore.stopAllPolling();
  // A guarded launch can retain an earlier case’s card ahead of the intended focus target.
  sessionStore._resetStartupGuards();
  sessionStore.setActiveSession(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function expectMessageOnly(view: ReturnType<typeof within>) {
  for (const label of ['CPU', 'MEM', 'HDD', 'Transcript', 'Repos', '...']) {
    expect(view.queryByText(label)).not.toBeInTheDocument();
  }
}

it('REQ-SESSION-243: both surfaces swap resume details for progress and restore them after Stop', async () => {
  project('running', 10);
  catalog = { ...catalog!, transcriptBytes: 1572864, restoreRepoCount: 2, lastStartedAt: stamp };
  polled = undefined;
  await sessionStore.loadSessions();
  renderDashboard();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView />);
  const cards = () => screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
  expect(cards()).toHaveLength(2);
  for (const view of cards()) {
    expect(view.getByText('Transcript')).toBeVisible();
    expect(view.getByText('1.5 MB')).toBeVisible();
    expect(view.getByText('Repos')).toBeVisible();
    expect(view.getByText('2')).toBeVisible();
  }
  polled = { status: 'running', lifecycle: 'running', generation: 7, revision: 11, shutdownPhase: 'saving',
    metrics: { cpu: '23%', mem: '1.1/4G', hdd: '4/10G' } };
  await sessionStore.refreshSessionStatuses();
  for (const view of cards()) {
    expectMessageOnly(view);
    expect(view.queryByText('1.5 MB')).toBeNull();
    expect(view.getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
    expect(view.queryByText('23/100%')).toBeNull();
  }
  polled = { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 12, transcriptBytes: 2048, restoreRepoCount: 0 };
  await sessionStore.refreshSessionStatuses();
  for (const view of cards()) {
    expect(view.queryByRole('status', { name: 'Memory consolidation pending' })).toBeNull();
    for (const value of ['23/100%', '1.1/4G', '4/10G', 'Transcript', 'Repos']) expect(view.getByText(value)).toBeVisible();
    expect(view.getByText('2 KB')).toBeVisible();
    expect(view.getByText('0')).toBeVisible();
  }
});

it.each(['Stop', 'Delete'] as const)('REQ-SESSION-043: accepted %s advances both card surfaces without reload or manual refresh', async action => {
  project('running', 10);
  await sessionStore.loadSessions();
  vi.useFakeTimers();
  renderDashboard();
  const selectSession = vi.fn();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={selectSession} onStopSession={sessionStore.stopSession} onDeleteSession={sessionStore.deleteSession}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  sessionStore.startSessionListPolling();
  const cards = () => screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
  const dropdown = within(screen.getByTestId('session-dropdown'));
  fireEvent.click(dropdown.getByRole('button', { name: 'Session actions' }));
  fireEvent.click(screen.getByRole('button', { name: action }));
  if (action === 'Delete') fireEvent.click(screen.getByRole('button', { name: 'Are you sure?' }));
  polled = { status: 'running', lifecycle: 'running', generation: 7, revision: 11, shutdownPhase: 'queued',
    pendingDelete: action === 'Delete', metrics: { cpu: '2%', mem: '1.0G', hdd: '3.0G' } };
  await vi.advanceTimersByTimeAsync(0);
  expect(cards()).toHaveLength(2);
  for (const view of cards()) {
    const label = within(view.getByRole('status', { name: 'Memory consolidation pending' }));
    for (const word of ['Memory', 'consolidation', 'pending']) expect(label.getByText(word)).toBeVisible();
    expectMessageOnly(view);
    expect(view.queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Session actions' })).toBeEnabled();
  }
  fireEvent.click(dropdown.getByTestId(`session-card-${id}`));
  expect(selectSession).not.toHaveBeenCalled();

  polled = { ...polled, status: 'stopping', revision: 12, shutdownPhase: 'consolidating',
    metrics: { cpu: '7%', mem: '1.2G', hdd: '3.1G' } };
  await vi.advanceTimersByTimeAsync(1_000);
  for (const view of cards()) {
    const label = within(view.getByRole('status', { name: 'Consolidating memory' }));
    for (const word of ['Consolidating', 'memory']) expect(label.getByText(word)).toBeVisible();
    expectMessageOnly(view);
    expect(view.queryByRole('button', { name: /activate session|resume session/i })).not.toBeInTheDocument();
  }
  polled = { ...polled, revision: 13, shutdownPhase: 'finishing' };
  await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
  expect(cards()).toHaveLength(2);
  for (const view of cards()) {
    const label = within(view.getByRole('status', { name: 'Shutting down' }));
    for (const word of ['Shutting', 'down']) expect(label.getByText(word, { exact: true })).toBeVisible();
    expect(view.queryByRole('status', { name: /consolidat/i })).not.toBeInTheDocument();
    expect(view.queryByText(/Last known metrics|Metrics unavailable/)).not.toBeInTheDocument();
    expectMessageOnly(view);
    expect(view.queryByRole('button', { name: /activate session|resume session/i })).not.toBeInTheDocument();
  }
  if (action === 'Stop') {
    polled = { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 14 };
    await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
    expect(cards()).toHaveLength(2);
    for (const view of cards()) {
      expect(view.getByRole('status', { name: 'STOPPED' })).toBeVisible();
      expect(view.queryByRole('status', { name: /consolidat|shutting down/i })).not.toBeInTheDocument();
      expect(view.queryByText(/Last known metrics|Metrics unavailable/)).not.toBeInTheDocument();
    }
  } else {
    polled = { ...polled, status: 'stopped', lifecycle: 'stopped', revision: 14 };
    await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
    expect(cards()).toHaveLength(2);
    for (const view of cards()) expect(view.getByRole('status', { name: 'Shutting down' })).toBeVisible();
    catalog = polled = undefined;
    await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS * 3);
    expect(screen.queryAllByTestId(`session-stat-card-${id}`)).toHaveLength(0);
  }
});

it.each(['Stop', 'Delete'] as const)('REQ-SESSION-043: an open observer dropdown follows remote %s without a reload', async action => {
  vi.useFakeTimers();
  project('running', 10);
  await sessionStore.loadSessions();
  const observer = { ...sessionStore.sessions[0]!, id: 'observer', name: 'Observer' };
  render(() => <SessionSwitcher sessions={[observer, ...sessionStore.sessions]} activeSessionId={observer.id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
  sessionStore.startSessionListPolling();
  fireEvent.click(screen.getByTestId('session-switcher'));
  expect(card().getByRole('status', { name: 'IDLE' })).toBeVisible();
  await vi.advanceTimersByTimeAsync(0);

  project('running', 11, 'queued', action === 'Delete');
  await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
  expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
  project('stopping', 12, 'consolidating', action === 'Delete');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(card().getByRole('status', { name: 'Consolidating memory' })).toBeVisible();
  expect(card().queryByRole('button', { name: /activate session|resume session/i })).not.toBeInTheDocument();

  if (action === 'Stop') {
    project('stopped', 13);
    await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
    expect(card().getByRole('status', { name: 'STOPPED' })).toBeVisible();
    fireEvent.click(screen.getByTestId('session-switcher'));
    project('running', 14, undefined, undefined, 8);
    await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
    expect(sessionStore.sessions.find(s => s.id === id)?.status).toBe('stopped');
    fireEvent.click(screen.getByTestId('session-switcher'));
    await vi.advanceTimersByTimeAsync(0);
    expect(card().getByRole('status', { name: 'IDLE' })).toBeVisible();
    project('stopping', 15, undefined, undefined, 8);
    await sessionStore.refreshSessionStatuses();
    project('stopped', 16, undefined, undefined, 8);
    await sessionStore.refreshSessionStatuses();
    expect(card().getByRole('status', { name: 'STOPPED' })).toBeVisible();
  } else {
    catalog = polled = undefined;
    await vi.advanceTimersByTimeAsync(3 * SESSION_POLL_TRANSITION_MS);
    expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
  }
});

it.each(['stopped', 'memory-not-merged'] as const)('REQ-SESSION-043: both cards show %s without dismissing terminal Ready', async outcome => {
  project('stopped', 10, undefined, undefined, 6);
  await sessionStore.loadSessions();
  await sessionStore.startSession(id);
  try {
    const { openTerminal } = renderDashboard();
    const select = vi.fn();
    render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId="observer"
      onSelectSession={select} onStopSession={() => {}} onDeleteSession={() => {}}
      onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
    const cards = () => screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
    expect(cards()).toHaveLength(2);
    for (const view of cards()) expect(view.getByRole('status', { name: 'IDLE' })).toBeVisible();

    project('stopping', 12, 'consolidating');
    await sessionStore.refreshSessionStatuses();
    for (const view of cards()) expect(view.getByRole('status', { name: 'Consolidating memory' })).toBeVisible();

    project('stopped', 13);
    await sessionStore.refreshSessionStatuses();
    for (const view of cards()) expect(view.getByRole('status', { name: 'STOPPED' })).toBeVisible();
    expect(sessionStore.getInitProgressForSession(id)?.stage).toBe('ready');
    for (const view of cards()) {
      fireEvent.click(view.getByRole('button', { name: 'Session actions' }));
      expect(screen.getByTestId('context-menu-delete')).toBeVisible();
      expect(screen.queryByTestId('context-menu-stop')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Kill' })).not.toBeInTheDocument();
      fireEvent.click(document.querySelector('.session-context-menu__backdrop')!);
    }

    if (outcome === 'stopped') {
      for (const view of cards()) fireEvent.click(view.getByRole('button', { name: `Activate session ${name}` }));
      expect(openTerminal).toHaveBeenCalledWith(id);
      expect(select).toHaveBeenCalledWith(id);
      sessionStore.dismissInitProgressForSession(id);
      for (const view of cards()) expect(view.getByRole('status', { name: 'STOPPED' })).toBeVisible();
      return;
    }
    project('stopped', 14, 'memory-not-merged');
    await sessionStore.refreshSessionStatuses();
    for (const view of cards()) {
      expect(view.getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
      expectMessageOnly(view);
      expect(view.getByRole('button', { name: 'Retry' })).toBeEnabled();
      fireEvent.click(view.getByRole('button', { name: 'Session actions' }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByRole('button', { name: 'Delete without consolidating memory?' })).toBeVisible();
      fireEvent.click(document.querySelector('.session-context-menu__backdrop')!);
      fireEvent.click(view.getByRole('button', { name: `Resume session ${name}` }));
    }
    expect(openTerminal).toHaveBeenCalledWith(id);
    expect(select).toHaveBeenCalledWith(id);
    await awaitCommand('retryMemoryConsolidation', () => fireEvent.click(cards()[0].getByRole('button', { name: 'Retry' })));
    expect(operations).toContain(`POST ${sessionPath}/retry-memory-consolidation`);
  } finally {
    sessionStore.dismissInitProgressForSession(id);
    await sessionStore.refreshSessionStatuses();
  }
});

it('REQ-SESSION-043: repeated omissions hide both cards without changing terminal Ready', async () => {
  project('stopped', 10, undefined, undefined, 6);
  await sessionStore.loadSessions();
  await sessionStore.startSession(id);
  try {
    renderDashboard();
    render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId="observer"
      onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
      onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
    const cards = () => screen.queryAllByTestId(`session-stat-card-${id}`);
    expect(cards()).toHaveLength(2);
    const miss = async () => {
      catalog = polled = undefined;
      await sessionStore.refreshSessionStatuses();
    };
    project('running', 11);
    await sessionStore.refreshSessionStatuses();
    await miss();
    await miss();
    project('running', 12);
    await sessionStore.refreshSessionStatuses();
    await miss();
    expect(cards()).toHaveLength(2);
    batchResponse = Promise.resolve(new Response(null, { status: 503 }));
    await sessionStore.refreshSessionStatuses();
    expect(cards()).toHaveLength(2);
    batchResponse = undefined;
    await miss();
    expect(cards()).toHaveLength(2);
    project('running', 11);
    await sessionStore.refreshSessionStatuses();
    await miss();
    expect(cards()).toHaveLength(0);
    expect(sessionStore.getInitProgressForSession(id)?.stage).toBe('ready');
    expect(sessionStore.sessions.some(session => session.id === id)).toBe(true);
  } finally {
    sessionStore.dismissInitProgressForSession(id);
    await sessionStore.loadSessions();
  }
});

it.each(['Dashboard', 'dropdown'] as const)('REQ-SESSION-244: %s discards Delete confirmation when its card is hidden', async surface => {
  project('stopped', 10, undefined, undefined, 6);
  await sessionStore.loadSessions();
  await sessionStore.startSession(id);
  const other = { ...sessionStore.sessions[0]!, id: 'other-session', name: 'Other workspace' };
  const remove = vi.fn(async (_id: string) => {});
  try {
    if (surface === 'Dashboard') renderDashboard(other, remove);
    else render(() => <SessionDropdown isOpen sessions={[...sessionStore.sessions, other]} activeSessionId="observer"
      onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={remove}
      onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);

    fireEvent.click(card().getByRole('button', { name: 'Session actions' }));
    fireEvent.click(screen.getByTestId('context-menu-delete'));
    expect(screen.getByTestId('context-menu-delete-confirm')).toBeVisible();
    catalog = polled = undefined;
    for (let miss = 0; miss < 3; miss++) await sessionStore.refreshSessionStatuses();
    expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
    expect(screen.queryByTestId('context-menu-delete-confirm')).not.toBeInTheDocument();

    project('running', 11);
    await sessionStore.refreshSessionStatuses();
    expect(card().getByRole('button', { name: 'Session actions' })).toBeVisible();
    expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    fireEvent.click(card().getByRole('button', { name: 'Session actions' }));
    expect(screen.getByTestId('context-menu-delete')).toBeVisible();
    expect(screen.queryByTestId('context-menu-delete-confirm')).not.toBeInTheDocument();
    fireEvent.click(document.querySelector('.session-context-menu__backdrop')!);

    fireEvent.click(within(screen.getByTestId(`session-stat-card-${other.id}`)).getByRole('button', { name: 'Session actions' }));
    expect(screen.queryByTestId('context-menu-delete-confirm')).not.toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('context-menu-delete'));
    fireEvent.click(screen.getByTestId('context-menu-delete-confirm'));
    expect(remove.mock.calls).toEqual([[other.id]]);
  } finally {
    sessionStore.dismissInitProgressForSession(id);
    project('stopping', 12);
    await sessionStore.refreshSessionStatuses();
    project('stopped', 13);
    await sessionStore.refreshSessionStatuses();
  }
});

it('REQ-SESSION-043: confirmed recovery Delete restores focus to a remaining Dashboard card', async () => {
  project('stopped', 12, 'memory-not-merged');
  deleteResponse = Promise.resolve(Response.json({ id, success: true, deleted: true }));
  await sessionStore.loadSessions();
  const other: SessionWithStatus = {
    id: otherId, name: 'Running workspace with a long title across multiple lines',
    status: 'running', lifecycle: 'running', agentType: 'pi', createdAt: stamp, lastAccessedAt: stamp,
  };
  const dashboard = renderDashboard(other);
  expect(retry()).toBeEnabled();
  expect(resume()).toBeEnabled();
  const actions = card().getByRole('button', { name: 'Session actions' });
  actions.focus();
  fireEvent.click(actions, { detail: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const confirm = screen.getByRole('button', { name: 'Delete without consolidating memory?' });
  confirm.focus();
  expect(operations).toEqual([]);
  fireEvent.click(confirm, { detail: 0 });
  await waitFor(() => expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument());
  expect(operations).toEqual([`DELETE ${sessionPath}?discardMemory=7%3A12`]);
  expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
  const remaining = screen.getByTestId(`session-stat-card-${other.id}`);
  await waitFor(() => expect(remaining.contains(document.activeElement)).toBe(true));
  expect(document.activeElement).toBeVisible();
  expect(dashboard.openTerminal).not.toHaveBeenCalled();
  const select = within(remaining).getByRole('button', { name: `Activate session ${other.name}` });
  select.focus();
  fireEvent.click(select, { detail: 0 });
  expect(dashboard.openTerminal).toHaveBeenCalledWith(other.id);
});

it('REQ-SESSION-043: an accepted Delete removes the card after a newer live read and no queued projection', async () => {
  vi.useFakeTimers();
  project('running', 10);
  await sessionStore.loadSessions();
  renderDashboard();
  sessionStore.startSessionListPolling();
  let accept!: (response: Response) => void;
  deleteResponse = new Promise(resolve => { accept = resolve; });
  const deletion = sessionStore.deleteSession(id);
  project('running', 11);
  await sessionStore.refreshSessionStatuses();
  polled = undefined;
  accept(accepted('queued', true));
  await deletion;
  await vi.advanceTimersByTimeAsync(2 * SESSION_POLL_TRANSITION_MS);
  expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
});

it('REQ-SESSION-043: accepted Delete resumes fast confirmation after the tab was hidden', async () => {
  vi.useFakeTimers();
  let visible = true;
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible ? 'visible' : 'hidden');
  try {
    project('running', 10);
    await sessionStore.loadSessions();
    renderDashboard();
    sessionStore.startSessionListPolling();
    visible = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await sessionStore.deleteSession(id);
    catalog = polled = undefined;
    await vi.advanceTimersByTimeAsync(SESSION_POLL_STABLE_MS);
    expect(card().getByText(name)).toBeVisible();
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(card().getByText(name)).toBeVisible();
    await vi.advanceTimersByTimeAsync(2 * SESSION_POLL_TRANSITION_MS);
    expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
  } finally {
    visibility.mockRestore();
  }
});

it('REQ-SESSION-043: a failed Delete without a shutdown phase returns to idle polling', async () => {
  vi.useFakeTimers();
  project('running', 10);
  await sessionStore.loadSessions();
  renderDashboard();
  sessionStore.startSessionListPolling();
  project('running', 11, undefined, true);
  await sessionStore.deleteSession(id);
  await vi.advanceTimersByTimeAsync(0);
  polled = { ...polled!, revision: 12, metrics: { cpu: '26%', mem: '1G', hdd: '3G' } };
  await vi.advanceTimersByTimeAsync(SESSION_POLL_TRANSITION_MS);
  expect(card().queryByText('26/100%')).not.toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(SESSION_POLL_STABLE_MS - SESSION_POLL_TRANSITION_MS);
  expect(card().getByText('26/100%')).toBeVisible();
});

it('REQ-SESSION-043: refresh called after Delete acceptance does not join a pre-command read', async () => {
  project('running', 10);
  await sessionStore.loadSessions();
  renderDashboard();
  let release!: (response: Response) => void;
  batchResponse = new Promise(resolve => { release = resolve; });
  const stale = sessionStore.refreshSessionStatuses();
  await sessionStore.deleteSession(id);
  const fresh = sessionStore.refreshSessionStatuses();
  batchResponse = undefined;
  project('running', 11, 'queued', true);
  release(Response.json({ statuses: {} }));
  await Promise.all([stale, fresh]);
  expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
});

it.each(['consolidating', 'memory-not-merged'] as const)('REQ-SESSION-043: both cards hide placeholders during %s', async phase => {
  project(phase === 'consolidating' ? 'stopping' : 'stopped', 10, phase);
  await sessionStore.loadSessions();
  renderDashboard();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  const cards = screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
  expect(cards).toHaveLength(2);
  for (const view of cards) {
    expect(view.getByRole('status', { name: phase === 'consolidating' ? 'Consolidating memory' : 'Memory consolidation failed' })).toBeVisible();
    expectMessageOnly(view);
    expect(view.queryByText(/Last known metrics|Metrics unavailable/)).not.toBeInTheDocument();
  }
});

it.each(['poll', 'catalog'] as const)('REQ-SESSION-043: both cards hide the previous runtime readings after restart via %s', async source => {
  project('running', 10);
  const updatedAt = new Date().toISOString();
  const previous = { cpu: '7%', mem: '1.2G', hdd: '3.1G', updatedAt, syncStatus: 'syncing' };
  polled = { ...polled!, metrics: previous };
  await sessionStore.loadSessions();
  expect(sessionStore.getMetricsForSession(id)?.syncStatus).toBe('syncing');
  renderDashboard();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  const cards = () => screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
  expect(cards()).toHaveLength(2);
  for (const view of cards()) expect(view.getByText('7/100%')).toBeVisible();

  project('stopping', 11);
  await sessionStore.refreshSessionStatuses();
  project('stopped', 12);
  await sessionStore.refreshSessionStatuses();
  for (const view of cards()) expect(view.getByRole('status', { name: 'STOPPED' })).toBeVisible();

  const expectPlaceholders = () => {
    expect(cards()).toHaveLength(2);
    for (const view of cards()) {
      for (const value of ['7/100%', '1.2G', '3.1G']) expect(view.queryByText(value)).not.toBeInTheDocument();
      expect(view.getAllByText('...', { exact: true })).toHaveLength(3);
    }
  };
  project('running', 13, undefined, undefined, 8);
  if (source === 'poll') await sessionStore.refreshSessionStatuses();
  else {
    polled = { ...polled!, metrics: { updatedAt } };
    let reply!: (response: Response) => void;
    batchResponse = new Promise(resolve => { reply = resolve; });
    const loading = sessionStore.loadSessions();
    try {
      await waitFor(() => expect(sessionStore.sessions.find(session => session.id === id))
        .toMatchObject({ generation: 8, revision: 13, status: 'running' }));
      expect(sessionStore.getMetricsForSession(id)?.syncStatus).toBeUndefined();
      for (const view of cards()) expect(view.getByRole('status', { name: 'IDLE' })).toBeVisible();
      expectPlaceholders();
    } finally {
      reply(Response.json({ statuses: { [id]: polled } }));
      batchResponse = undefined;
      await loading;
    }
  }
  expectPlaceholders();

  polled = { ...polled, revision: 14, metrics: { cpu: '21%', mem: '2.1G', hdd: '4.2G', updatedAt } };
  await sessionStore.refreshSessionStatuses();
  for (const view of cards()) {
    for (const value of ['21/100%', '2.1G', '4.2G']) expect(view.getByText(value)).toBeVisible();
  }
});

it.each(['confirmed', 'omitted row', 'omitted metrics', 'failed', 'partial fallback'] as const)(
  'REQ-SESSION-043: retains readings on both cards when a catalog batch follows a %s poll', async outcome => {
    project('running', 9, 'queued');
    if (outcome === 'partial fallback') {
      polled = { ...polled!, metrics: { cpu: '15%', mem: '1.2G', hdd: '3.1G', updatedAt: new Date().toISOString() } };
    }
    await sessionStore.loadSessions();
    renderDashboard();
    const observer = render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
      onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
      onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
    const cards = () => screen.getAllByTestId(`session-stat-card-${id}`).map(node => within(node));
    project('stopping', 10, 'consolidating');
    const current = { ...polled!, lifecycle: 'running' as const,
      metrics: { cpu: '21%', mem: '1.2G', hdd: '3.1G', updatedAt: new Date().toISOString() } };
    // In the outage case the earlier request carries a higher lifecycle revision than the published catalog.
    catalog = outcome === 'failed' ? { ...current, name: 'Saving workspace', shutdownPhase: 'saving', revision: 9 } : current;
    let release!: (response: Response) => void;
    batchResponse = new Promise(resolve => { release = resolve; });
    const loading = sessionStore.loadSessions();
    const unavailable = 'Session status unavailable. Displayed state may be outdated.';
    try {
      if (outcome === 'failed') await within(observer.container).findByText('Saving workspace');
      else await within(observer.container).findByRole('status', { name: 'Consolidating memory' });
      if (outcome === 'partial fallback') {
        for (const view of cards()) expectMessageOnly(view);
        expect(sessionStore.getMetricsForSession(id)).toMatchObject({ cpu: '15%', mem: '1.2G', hdd: '3.1G' });
      }
      batchResponse = outcome === 'failed'
        ? Promise.resolve(Response.json({ error: 'Status unavailable' }, { status: 503 })) : undefined;
      polled = outcome === 'omitted row' || outcome === 'partial fallback' ? undefined
        : outcome === 'omitted metrics' ? { ...current, metrics: undefined } : current;
      await sessionStore.refreshSessionStatuses();
      if (outcome === 'failed') expect(screen.getByText(unavailable)).toBeVisible();
    } finally {
      const metrics = outcome === 'partial fallback' ? { cpu: '7%', updatedAt: current.metrics.updatedAt }
        : { ...current.metrics, cpu: '7%' };
      release(Response.json({ statuses: { [id]: { ...current, metrics } } }));
      await loading;
    }
    expect(cards()).toHaveLength(2);
    if (outcome === 'failed') expect(screen.getByText(unavailable)).toBeVisible();
    for (const view of cards()) {
      if (outcome === 'failed') expect(view.getByRole('status', { name: 'Consolidating memory' })).toBeVisible();
      expectMessageOnly(view);
    }
    batchResponse = undefined;
    project('stopped', 11);
    await sessionStore.refreshSessionStatuses();
    expect(cards()).toHaveLength(2);
    for (const view of cards()) {
      expect(view.getByRole('status', { name: 'STOPPED' })).toBeVisible();
      if (outcome === 'confirmed') {
        expect(view.getByText('21/100%')).toBeVisible();
        expect(view.queryByText('7/100%')).not.toBeInTheDocument();
        expect(view.queryByText('Last known metrics')).not.toBeInTheDocument();
      } else {
        for (const value of ['7/100%', '1.2G', '3.1G']) expect(view.getByText(value)).toBeVisible();
        expect(view.queryByText('Last known metrics')).not.toBeInTheDocument();
      }
    }
  });

it.each(['queued', 'consolidating'] as const)('REQ-TERM-013: an active %s session and a stopped card cannot take MultiView slots', async phase => {
  project(phase === 'queued' ? 'running' : 'stopping', 10, phase);
  await sessionStore.loadSessions();
  const shuttingDown = sessionStore.sessions[0]!;
  const running = ['one', 'two'].map(id => ({ ...shuttingDown, id, name: id, status: 'running' as const, shutdownPhase: undefined }));
  const stopped = { ...shuttingDown, id: 'stopped', name: 'stopped', status: 'stopped' as const, shutdownPhase: undefined };
  const launch = vi.fn();
  render(() => <SessionDropdown isOpen sessions={[shuttingDown, stopped, ...running]} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false}
    multiView={{ capacity: 2, existing: null, onLaunch: launch, onOpen: () => {}, onClose: () => {} }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(card().queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Activate session stopped' }));
  expect(screen.getByRole('button', { name: 'Cancel MultiView' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Activate session one' }));
  expect(screen.getByRole('button', { name: 'Cancel MultiView' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Activate session two' }));
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(launch).toHaveBeenCalledWith(['one', 'two']);
});

it('REQ-TERM-013: Vibe is visible but cannot take a MultiView slot', () => {
  const code = { id: 'code-one', name: 'Code one', status: 'running' as const,
    createdAt: stamp, lastAccessedAt: stamp };
  const second = { ...code, id: 'code-two', name: 'Code two' };
  const vibe = { ...code, id: 'vibe', name: 'Vibe', piSurface: 'terminal' as const, effectivePiSurface: 'chat' as const };
  const [sessions, setSessions] = createSignal<SessionWithStatus[]>([code, vibe]);
  const select = vi.fn();
  const launch = vi.fn();
  render(() => <SessionDropdown isOpen sessions={sessions()} activeSessionId={code.id}
    onSelectSession={select} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} multiView={{ capacity: 2, existing: null,
      onLaunch: launch, onOpen: () => {}, onClose: () => {} }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Activate session Vibe' }));
  expect(select).toHaveBeenCalledWith(vibe.id);
  select.mockClear();

  expect(screen.queryByRole('button', { name: 'Launch MultiView' })).not.toBeInTheDocument();
  setSessions([code, second, vibe]);
  flush();
  expect(screen.getByRole('button', { name: 'Launch MultiView' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(screen.getByText('Vibe')).toBeVisible();
  const vibeCard = screen.getByTestId('session-stat-card-vibe');
  expect(vibeCard).toHaveStyle({ opacity: '0.6', 'pointer-events': 'none' });
  expect(within(vibeCard).getByRole('button', { name: 'Session actions' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Activate session Vibe' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId('session-card-vibe'));
  expect(screen.getByRole('button', { name: 'Cancel MultiView' })).toBeVisible();
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Activate session Code two' }));
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(launch).toHaveBeenCalledWith([code.id, second.id]);
});

it('REQ-TERM-013: MultiView dismisses a row menu on switching to Vibe but preserves VS Code actions', () => {
  const code = { id: 'code-one', name: 'Code one', status: 'running' as const,
    createdAt: stamp, lastAccessedAt: stamp };
  const other = { ...code, id: 'code-two', name: 'Code two' };
  const editor = { ...code, id: 'editor', name: 'Editor', workspace: 'vscode' as const, editorReady: true };
  const [sessions, setSessions] = createSignal<SessionWithStatus[]>([code, other, editor]);
  render(() => <SessionDropdown isOpen sessions={sessions()} activeSessionId={code.id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} multiView={{ capacity: 2, existing: null,
      onLaunch: () => {}, onOpen: () => {}, onClose: () => {} }} />);
  const actions = (id: string) => within(screen.getByTestId(`session-stat-card-${id}`))
    .getByRole('button', { name: 'Session actions' });
  expect(screen.getByRole('button', { name: 'Activate session Editor' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(screen.queryByRole('button', { name: 'Activate session Editor' })).not.toBeInTheDocument();
  fireEvent.click(actions(editor.id));
  expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
  fireEvent.click(actions(other.id));
  expect(screen.getByRole('button', { name: 'Stop' })).toBeVisible();
  setSessions([code, { ...other, effectivePiSurface: 'chat' }, editor]);
  flush();
  expect(actions(other.id)).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
});

it('REQ-TERM-013: recovery Resume is disabled while selecting MultiView panes', async () => {
  project('stopped', 10, 'memory-not-merged');
  await sessionStore.loadSessions();
  const running = ['one', 'two'].map(id => ({ ...sessionStore.sessions[0]!, id, status: 'running' as const, shutdownPhase: undefined }));
  const select = vi.fn();
  render(() => <SessionDropdown isOpen sessions={[...sessionStore.sessions, ...running]} activeSessionId="one"
    onSelectSession={select} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}}
    onClose={() => {}} isMobileView={false} multiView={{ capacity: 2, existing: null,
      onLaunch: () => {}, onOpen: () => {}, onClose: () => {} }} />);
  expect(resume()).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Launch MultiView' }));
  expect(card().queryByRole('button', { name: `Resume session ${name}` })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel MultiView' }));
  fireEvent.click(resume());
  expect(select).toHaveBeenCalledWith(id);
});

it('REQ-SESSION-043: confirmed eviction after queued Retry keeps the recovery actions visible', async () => {
  project('stopped', 10, 'memory-not-merged', true);
  await sessionStore.loadSessions();
  renderDashboard();
  await awaitCommand('retryMemoryConsolidation', () => fireEvent.click(retry()));
  expect(operations).toContain(`POST ${sessionPath}/retry-memory-consolidation`);
  polled = { status: 'stopped', lifecycle: 'stopped', revision: 12, generation: 7,
    shutdownPhase: 'memory-not-merged', pendingDelete: true, snapshotUnavailable: true };
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
  expect(retry()).toBeEnabled();
  expect(resume()).toBeEnabled();
});

it('REQ-SESSION-043: renders durable shutdown phases on the card without inventing progress or exit', async () => {
  project('running', 10, 'queued');
  await sessionStore.loadSessions();
  renderDashboard();
  expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
  expect(card().queryByRole('status', { name: /^stopped$/i })).not.toBeInTheDocument();

  project('stopping', 11, 'saving');
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
  expect(card().queryByText(/saving session files/i)).not.toBeInTheDocument();

  project('stopping', 12, 'consolidating');
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'Consolidating memory' })).toBeVisible();
  expect(card().queryByRole('progressbar')).not.toBeInTheDocument();

  project('stopped', 13, 'finishing');
  await sessionStore.refreshSessionStatuses();
  const label = within(card().getByRole('status', { name: 'Shutting down' }));
  for (const word of ['Shutting', 'down']) expect(label.getByText(word, { exact: true })).toBeVisible();
  expect(card().queryByText(/Last known metrics|Metrics unavailable/)).not.toBeInTheDocument();
  expect(card().queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
  expect(card().queryByRole('status', { name: /^stopped$/i })).not.toBeInTheDocument();
});

it('REQ-SESSION-043: keeps separate Retry and Resume actions after reload and repeated merge failures without opening a terminal for Retry', async () => {
  project('stopped', 20, 'memory-not-merged');
  await sessionStore.loadSessions();
  let dashboard = renderDashboard();
  for (const revision of [21, 24]) {
    expect(card().getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
    expect(resume()).toBeEnabled();
    let accept!: (response: Response) => void;
    retryResponse = new Promise<Response>(resolve => { accept = resolve; });
    const previous = operations.length;
    try {
      fireEvent.click(retry());
      fireEvent.click(retry());
      const busyResume = card().queryByRole('button', { name: `Resume session ${name}` });
      if (busyResume) fireEvent.click(busyResume);
      await waitFor(() => expect(operations.slice(previous)).toEqual([`POST ${sessionPath}/retry-memory-consolidation`]));
      expect(dashboard.openTerminal).not.toHaveBeenCalled();
      expect(dashboard.start).not.toHaveBeenCalled();
    } finally {
      accept(accepted('queued'));
      retryResponse = undefined;
    }

    project('stopping', revision, 'queued');
    await sessionStore.refreshSessionStatuses();
    expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
    expect(card().queryByRole('button', { name: `Resume session ${name}` })).not.toBeInTheDocument();
    project('stopping', revision + 1, 'consolidating');
    await sessionStore.refreshSessionStatuses();
    expect(card().getByRole('status', { name: 'Consolidating memory' })).toBeVisible();
    project('stopped', revision + 2, 'memory-not-merged');
    dashboard.unmount();
    await sessionStore.loadSessions();
    dashboard = renderDashboard();
  }
  expect(operations).toEqual(Array(2).fill(`POST ${sessionPath}/retry-memory-consolidation`));
  expect(retry()).toBeEnabled();
  fireEvent.click(resume());
  expect(dashboard.openTerminal).toHaveBeenCalledWith(id);
});

it.each([['queued', 'running'], ['queued', 'stopped'], ['consolidating', 'stopping']] as const)('REQ-SESSION-043: keeps Kill independently usable on the %s card while %s', async (phase, status) => {
  project(status, 10, phase);
  await sessionStore.loadSessions();
  const dashboard = renderDashboard();
  expect(card().getByRole('status', { name: phase === 'queued' ? 'Memory consolidation pending' : 'Consolidating memory' })).toBeVisible();
  fireEvent.click(card().getByRole('button', { name: 'Session actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Kill' }));
  await waitFor(() => expect(operations).toEqual([`POST ${sessionPath}/kill`]));
  expect(dashboard.openTerminal).not.toHaveBeenCalled();
  project('stopped', 11);
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'STOPPED' })).toBeVisible();
  expect(card().queryByRole('status', { name: /memory consolidation pending|consolidating memory/i })).not.toBeInTheDocument();
});

it('keeps accepted Delete tied to the clone when the next read repeats the pre-command revision', async () => {
  const repo = 'octocat/delete-accepted';
  project('stopped', 10);
  await sessionStore.loadSessions();
  setCloneAttempt(repo, { phase: 'failed', sessionId: id }, 'chat');
  try {
    await sessionStore.deleteSession(id);
    await sessionStore.refreshSessionStatuses();
    expect(cloneAttempt(repo, 'chat')?.sessionId).toBe(id);
    polled = undefined;
    for (let miss = 0; miss < 3; miss++) await sessionStore.refreshSessionStatuses();
    expect(sessionStore.sessions.some(session => session.id === id)).toBe(false);
    expect(cloneAttempt(repo, 'chat')).toBeUndefined();
  } finally { setCloneAttempt(repo, undefined, 'chat'); }
});

it('retains a Vibe clone recovery through accepted Delete and a memory failure, then forgets it after confirmed removal', async () => {
  const repo = 'octocat/shutdown-recovery';
  project('stopped', 10, 'finishing');
  await sessionStore.loadSessions();
  setCloneAttempt(repo, { phase: 'failed', sessionId: id }, 'chat');
  try {
    await sessionStore.deleteSession(id);
    expect(cloneAttempt(repo, 'chat')?.sessionId).toBe(id);
    expect(sessionStore.canRetryCloneStart(id)).toBe(false);
    project('stopped', 11, 'memory-not-merged', true);
    await sessionStore.refreshSessionStatuses();
    expect(cloneAttempt(repo, 'chat')?.sessionId).toBe(id);
    const retrying = sessionStore.retryMemoryConsolidation(id);
    expect(await sessionStore.retryCloneStart(id, 'chat')).toBe(false);
    expect(sessionStore.activeSessionId).toBeNull();
    await retrying;
    project('stopped', 12, 'finishing', true);
    await sessionStore.refreshSessionStatuses();
    catalog = polled = undefined;
    for (let miss = 0; miss < 3; miss++) await sessionStore.refreshSessionStatuses();
    expect(sessionStore.sessions.some(session => session.id === id)).toBe(false);
    expect(cloneAttempt(repo, 'chat')).toBeUndefined();
  } finally { setCloneAttempt(repo, undefined, 'chat'); }
});

it('REQ-SESSION-043: an accepted Delete retains the card through merge failure and finishing until the server removes it', async () => {
  vi.useFakeTimers();
  project('running', 10);
  await sessionStore.loadSessions();
  renderDashboard();
  fireEvent.click(card().getByRole('button', { name: 'Session actions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await awaitCommand('deleteSession', () => fireEvent.click(screen.getByRole('button', { name: 'Are you sure?' })));
  expect(operations).toEqual([`DELETE ${sessionPath}`]);
  project('running', 11, 'queued', true);
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'Memory consolidation pending' })).toBeVisible();
  project('stopped', 12, 'memory-not-merged', true);
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
  await awaitCommand('retryMemoryConsolidation', () => fireEvent.click(retry()));
  expect(operations).toEqual([`DELETE ${sessionPath}`, `POST ${sessionPath}/retry-memory-consolidation`]);
  project('stopping', 13, 'finishing', true);
  await sessionStore.refreshSessionStatuses();
  expect(card().queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
  sessionStore.setActiveSession(id);
  catalog = polled = undefined;
  // Each observation comes from a distinct successful HTTP read, not another
  // caller joining a prior refresh or a confirmation timer racing the fixture.
  for (let misses = 1; misses <= 3; misses++) {
    const served = new Promise<void>(resolve => { onBatchRequest = resolve; });
    await Promise.all([served, sessionStore.refreshSessionStatuses()]);
    onBatchRequest = undefined;
    expect(sessionStore.statusUnavailable).toBe(false);
    if (misses < 3) {
      expect(card().getByRole('status', { name: 'Shutting down' })).toBeVisible();
      expect(card().queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
    }
  }
  expect(sessionStore.sessions.some(session => session.id === id)).toBe(false);
  expect(sessionStore.activeSessionId).toBeNull();
  expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
});

it.each(['Dashboard', 'dropdown'] as const)('REQ-SESSION-043: %s recovery menu offers confirmed Delete without consolidation', async surface => {
  project('stopped', 12, 'memory-not-merged');
  deleteResponse = Promise.resolve(Response.json({ id, success: true, deleted: true }));
  await sessionStore.loadSessions();
  if (surface === 'Dashboard') renderDashboard();
  else render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={(id, token) => sessionStore.deleteSession(id, token)}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  fireEvent.click(card().getByRole('button', { name: 'Session actions' }));
  const menu = within(screen.getByTestId('session-context-menu'));
  fireEvent.click(menu.getByRole('button', { name: 'Delete' }));
  expect(operations).toEqual([]);
  await awaitCommand('deleteSession', () => fireEvent.click(menu.getByRole('button', { name: 'Delete without consolidating memory?' })));
  expect(operations).toEqual([`DELETE ${sessionPath}?discardMemory=7%3A12`]);
  expect(screen.queryByTestId(`session-stat-card-${id}`)).not.toBeInTheDocument();
});

it('REQ-SESSION-043: rejected recovery Delete leaves Resume tracking intact', async () => {
  project('stopped', 12, 'memory-not-merged', false, 6);
  await sessionStore.loadSessions();
  let releaseStart!: (response: Response) => void;
  startResponse = new Promise(resolve => { releaseStart = resolve; });
  deleteResponse = Promise.resolve(Response.json({ error: 'Recovery state changed' }, { status: 409 }));
  const resume = sessionStore.startSession(id);
  await sessionStore.deleteSession(id, '6:12');
  releaseStart(Response.json({ generation: 7 }));
  await expect(resume).resolves.toBeUndefined();
  expect(sessionStore.sessions.find(session => session.id === id)).toMatchObject({ status: 'running' });
});

it.each([false, true])('REQ-SESSION-244: pending Retry observes shutdown on time (already fast %s)', async alreadyFast => {
  project('stopped', 10, 'memory-not-merged');
  if (alreadyFast) otherShutdown = { status: 'stopping', lifecycle: 'running', generation: 1, revision: 1, shutdownPhase: 'consolidating' };
  await sessionStore.loadSessions();
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  renderDashboard();
  sessionStore.startSessionListPolling();
  await vi.advanceTimersByTimeAsync(0);
  if (alreadyFast) await vi.advanceTimersByTimeAsync(900);
  vi.setSystemTime(Date.now() + (alreadyFast ? -120_000 : 120_000));
  let releaseRetry!: (response: Response) => void;
  retryResponse = new Promise(resolve => { releaseRetry = resolve; });
  const read = vi.fn();
  onBatchRequest = read;
  const pending = sessionStore.retryMemoryConsolidation(id);
  project('stopping', 11, 'consolidating');
  await vi.advanceTimersByTimeAsync(alreadyFast ? 99 : 999);
  expect(read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(card().getByRole('status', { name: 'Consolidating memory' })).toBeVisible();
  await vi.advanceTimersByTimeAsync(999);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(2);
  releaseRetry(accepted('queued'));
  await pending;
});

it('REQ-SESSION-043: a settled Stop clears recovery controls and rejects older merge-failure evidence', async () => {
  project('stopped', 10, 'memory-not-merged');
  await sessionStore.loadSessions();
  renderDashboard();
  await awaitCommand('retryMemoryConsolidation', () => fireEvent.click(retry()));
  expect(operations).toEqual([`POST ${sessionPath}/retry-memory-consolidation`]);
  project('stopping', 11, 'finishing');
  await sessionStore.refreshSessionStatuses();
  expect(card().queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
  project('stopped', 12);
  await sessionStore.refreshSessionStatuses();
  const stale: Projection = { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 10, shutdownPhase: 'memory-not-merged' };
  polled = stale;
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'STOPPED' })).toBeVisible();
  expect(card().queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});

it('REQ-SESSION-043: a stale status from the prior generation does not overwrite a resumed session', async () => {
  project('stopped', 10, 'memory-not-merged');
  await sessionStore.loadSessions();
  const dashboard = renderDashboard();
  fireEvent.click(resume());
  expect(dashboard.openTerminal).toHaveBeenCalledWith(id);
  project('running', 11, undefined, undefined, 8);
  await sessionStore.refreshSessionStatuses();
  polled = { status: 'stopped', lifecycle: 'stopped', generation: 7, revision: 99, shutdownPhase: 'memory-not-merged' };
  await sessionStore.refreshSessionStatuses();
  expect(card().getByRole('status', { name: 'IDLE' })).toBeVisible();
  expect(card().queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(operations).toEqual([]);
});


it.each(['poll', 'catalog'])('REQ-SESSION-043: settled stop releases terminal state through %s after confirmed exit', async read => {
  const refresh = read === 'poll' ? sessionStore.refreshSessionStatuses : sessionStore.loadSessions;
  project('stopping', 10, 'finishing');
  await sessionStore.loadSessions();
  const terminal = { dispose() {} } as Terminal;
  terminalStore.setTerminal(id, '1', terminal);
  project('stopped', 11, 'finishing');
  await refresh();
  expect(terminalStore.getTerminal(id, '1')).toBe(terminal);
  project('stopped', 12);
  await refresh();
  expect(terminalStore.getTerminal(id, '1')).toBeUndefined();
});

it('uses matching Chat Ready to retire the old generation’s recovery card without waiting for the batch poll', async () => {
  project('stopped', 10, 'memory-not-merged', true, 6);
  startupRevision = 12;
  await sessionStore.loadSessions();
  try {
    await sessionStore.startSession(id, 'chat');
    expect(sessionStore.getInitProgressForSession(id)?.stage).toBe('ready');
    renderDashboard();
    expect(card().getByRole('status', { name: 'IDLE' })).toBeVisible();
    expect(card().queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    await sessionStore.refreshSessionStatuses(); // Still the previous generation.
    expect(card().getByRole('status', { name: 'IDLE' })).toBeVisible();
  } finally { sessionStore.dismissInitProgressForSession(id); }
});

it('REQ-SESSION-043: late retry failure from the prior generation does not overwrite a resumed session', async () => {
  project('stopped', 10, 'memory-not-merged');
  await sessionStore.loadSessions();
  let respond!: (response: Response) => void;
  retryResponse = new Promise<Response>(resolve => { respond = resolve; });
  const priorError = sessionStore.error;
  const attempt = sessionStore.retryMemoryConsolidation(id);
  await waitFor(() => expect(operations).toEqual([`POST ${sessionPath}/retry-memory-consolidation`]));
  project('running', 11, undefined, undefined, 8);
  await sessionStore.refreshSessionStatuses();
  respond(Response.json({ error: 'Old retry failed' }, { status: 409 }));
  await attempt;
  expect(sessionStore.sessions[0]).toMatchObject({ status: 'running', generation: 8 });
  expect(sessionStore.error).toBe(priorError);
});


it.each(['default-model', 'no-snapshot'] as const)('REQ-SESSION-045: both cards keep the same recovery for %s', async reason => {
  project('stopped', 12, 'memory-not-merged');
  catalog = polled = { ...polled!, mergeFailure: reason, snapshotUnavailable: reason === 'no-snapshot' };
  await sessionStore.loadSessions();
  renderDashboard();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  const cards = screen.getAllByTestId(`session-stat-card-${id}`);
  expect(cards).toHaveLength(2);
  for (const node of cards) {
    const surface = within(node);
    expect(surface.getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
    expect(surface.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(surface.getByRole('button', { name: `Resume session ${name}` })).toBeEnabled();
  }
  await awaitCommand('retryMemoryConsolidation', () => fireEvent.click(within(cards[0]!).getByRole('button', { name: 'Retry' })));
  expect(operations).toContain(`POST ${sessionPath}/retry-memory-consolidation`);
});

it('REQ-SESSION-045: recovery cards do not show internal consolidation diagnostics', async () => {
  const diagnostic = 'inference-recheck:verdict-unresolved';
  project('stopped', 12, 'memory-not-merged');
  catalog = polled = { ...polled!, mergeDiagnostic: diagnostic };
  await sessionStore.loadSessions();
  renderDashboard();
  render(() => <SessionDropdown isOpen sessions={sessionStore.sessions} activeSessionId={id}
    onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}}
    onCreateSession={() => {}} onClose={() => {}} isMobileView={false} />);
  const cards = screen.getAllByTestId(`session-stat-card-${id}`);
  expect(cards).toHaveLength(2);
  for (const card of cards) {
    const surface = within(card);
    expect(surface.getByRole('status', { name: 'Memory consolidation failed' })).toBeVisible();
    expect(surface.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(surface.queryByText(diagnostic)).not.toBeInTheDocument();
  }
});
