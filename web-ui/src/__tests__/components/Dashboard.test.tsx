import { visibleSteps } from '../../lib/guided-tours/targets';
import { createGuidedTours } from '../../lib/guided-tours/controller';
import GuidedTourHost from '../../components/tours/GuidedTourHost';
import { getTourProgress } from '../../api/guided-tours';
import { applyBranding } from '../../lib/brand';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import { createRoot, createSignal, flush } from 'solid-js';
import { mdiReflectHorizontal, mdiViewCompactOutline } from '@mdi/js';
import Dashboard from '../../components/Dashboard';
import { createMigrationRetry, MigrationRetryNotice } from '../../components/MigrationRetryNotice';
import { sessionStore } from '../../stores/session';
import { storageStore } from '../../stores/storage';
import { _resetForTests as resetGithubCache, githubStore } from '../../stores/github';
import * as storageApi from '../../api/storage';
import type { GithubRepo } from '../../api/github';
import { ApiError } from '../../api/fetch-helper';
import * as vaultCache from '../../lib/vault-cache';
import * as gravatar from '../../lib/gravatar';
import type { AgentType, SessionWithStatus } from '../../types';

const availabilityMock = vi.hoisted(() => ({
  set: undefined as undefined | ((unavailable: boolean) => void),
}));

const viewportMock = vi.hoisted(() => ({
  setViewport: undefined as undefined | ((viewport: 'mobile' | 'tablet' | 'desktop') => void),
}));

vi.mock('../../lib/mobile', async () => {
  const actual = await vi.importActual<typeof import('../../lib/mobile')>('../../lib/mobile');
  const { createSignal } = await vi.importActual<typeof import('solid-js')>('solid-js');
  const [viewport, setViewport] = createSignal<'mobile' | 'tablet' | 'desktop'>('desktop');
  viewportMock.setViewport = setViewport;
  return {
    ...actual,
    getTerminalViewportClass: viewport,
    createTerminalViewportClass: () => viewport,
  };
});

vi.mock('../../api/guided-tours', () => ({ getTourProgress: vi.fn(), updateTourProgress: vi.fn(async () => {}) }));

// Mock child components to isolate Dashboard testing
vi.mock('../../components/SessionStatCard', () => ({
  default: (props: any) => (
    <div data-testid={`session-card-${props.session.id}`}>
      <span data-testid="session-name">{props.session.name}</span>
      <button data-testid={`select-${props.session.id}`} onClick={props.onSelect}>Select</button>
      <button data-testid={`menu-${props.session.id}`} onClick={(event) => props.onMenuClick?.(event, props.session)}>Menu</button>
    </div>
  )
}));

vi.mock('../../components/StorageBrowser', () => ({
  default: (props: { hidden?: boolean; guide?: import('@solidjs/web').JSX.Element }) => <div data-testid="storage-browser" hidden={props.hidden}>{props.guide}<button type="button" data-tour="storage-refresh">Refresh storage</button></div>
}));

const initialRepoPage = vi.hoisted(() => ({ page: 0, hasMore: false, loading: false, error: null as string | null, canRetryInitialRepos: false, repoErrorCode: undefined as string | undefined }));

// Exercise the real GitHub browser and picker with controllable account and page state. `enabled` is a real
// reactive signal so a test can flip it DURING mount (e.g. from inside loadStatus) and
// watch the GitHub face appear — proving the deadlock fix end-to-end, not just the call.
vi.mock('../../stores/github', async importOriginal => {
  const actual = await importOriginal<typeof import('../../stores/github')>();
  const { createSignal } = await vi.importActual<typeof import('solid-js')>('solid-js');
  const [enabled, setEnabled] = createSignal(false);
  const [login, setLogin] = createSignal<string>();
  const [source, setSource] = createSignal<'app' | 'oauth'>('oauth');
  const [repos, setRepos] = createSignal<GithubRepo[]>([]);
  const [search, setSearch] = createSignal('');
  const [repoPage, setRepoPage] = createSignal(initialRepoPage);
  return {
    ...actual,
    githubStore: {
      statusLoaded: true,
      get enabled() { return enabled(); },
      get searchQuery() { return search(); },
      setSearchQuery: setSearch,
      get filteredRepos() { return repos().filter(repo => repo.full_name.includes(search().trim())); },
      get connected() { return !!login(); },
      get login() { return login(); },
      get source() { return login() ? source() : undefined; },
      get repos() { return repos(); },
      get page() { return repoPage().page; },
      get hasMore() { return repoPage().hasMore; },
      get loading() { return repoPage().loading; },
      get error() { return repoPage().error; },
      get canRetryInitialRepos() { return repoPage().canRetryInitialRepos; },
      get repoErrorCode() { return repoPage().repoErrorCode; },
      _setEnabled: (v: boolean) => {
        setEnabled(v);
        if (!v) { setLogin(undefined); setSearch(''); setSource('oauth'); setRepos([]); setRepoPage(initialRepoPage); }
      },
      _setRepoPage: setRepoPage,
      _setSource: setSource,
      _setLogin: setLogin,
      _setRepos: setRepos,
      // Dashboard kicks this off on mount to break the enabled-gates-the-panel
      // deadlock (status is loaded outside the gated GitHub panel).
      loadStatus: vi.fn(),
      retryInitialRepos: vi.fn(async () => {}),
    },
  };
});

vi.mock('../../components/FilePreview', () => ({
  default: (props: any) => (
    <div data-testid="file-preview">
      <button data-testid="fp-back" onClick={props.onBack}>Back</button>
      <button data-testid="fp-download" onClick={props.onDownload}>Download</button>
    </div>
  )
}));

vi.mock('../../components/Icon', () => ({
  default: (props: any) => <svg data-testid="icon" data-path={props.path}><path d={props.path} /></svg>
}));

vi.mock('../../components/SessionLimitPopup', () => ({
  default: (props: any) => {
    (window as any).__sessionLimitPopupProps = props;
    return (
      <div data-testid="session-limit-popup" data-open={String(props.isOpen)}>
        <button data-testid="slp-dismiss" onClick={props.onClose}>Got it</button>
      </div>
    );
  }
}));

vi.mock('../../stores/session', async () => {
  const { createSignal } = await vi.importActual<typeof import('solid-js')>('solid-js');
  const [sessions, setSessions] = createSignal<SessionWithStatus[]>([]);
  const [r2Ready, setR2Ready] = createSignal(true);
  const [statusUnavailable, setStatusUnavailable] = createSignal(false);
  availabilityMock.set = setStatusUnavailable;
  let _isAtLimit = false;
  let _maxSessions = 3;
  const [_preseedUpgrading, setPreseedUpgrading] = createSignal(false);
  const [bucketMigrating, setBucketMigrating] = createSignal(false);
  let _bucketMigrationPercent: number | null = null;
  const [bucketMigrationHaltedAt, setBucketMigrationHaltedAt] = createSignal<string | null>(null);
  const [_managedReleaseStatus, setManagedReleaseStatus] = createSignal<'current' | 'upgrading' | 'update_pending' | null>(null);
  const [_managedReleaseProgress, setManagedReleaseProgress] = createSignal<{ phase: 'planning' | 'writing' | 'finalizing'; completed: number; total: number } | null>(null);
  let _enterpriseMode = false;
  let _sessionMode = 'advanced';
  const [tips, setTips] = createSignal<{ showTips?: boolean; tipsRevision?: number }>({});
  let _herdrEnabled = false;
  let defaultWorkspace: 'terminal' | 'vscode' | undefined;
  let agents: AgentType[] | null = ['pi'];
  return {
    sessionStore: {
      get sessions() { return sessions(); },
      _setSessions: setSessions,
      createSessionWithClone: vi.fn().mockResolvedValue({ sessionId: 'created', started: true }),
      cloneRepositoryIntoSession: vi.fn().mockResolvedValue({ outcome: 'cloned', path: '/home/user/workspace/newest' }),
      get maxSessions() { return _maxSessions; },
      get r2Ready() { return r2Ready(); },
      get statusUnavailable() { return statusUnavailable(); },
      get preseedUpgrading() { return _preseedUpgrading(); },
      preseedUpgradeFailed: false,
      managedReleaseBlockedReason: null,
      retryPreseedUpgrade: vi.fn().mockResolvedValue(undefined),
      refreshSessionAncillaryStatus: vi.fn().mockResolvedValue(undefined),
      runPreseedUpdate: vi.fn(async (operation: () => Promise<unknown>) => operation()),
      get bucketMigrating() { return bucketMigrating(); },
      get bucketMigrationPercent() { return _bucketMigrationPercent; },
      get bucketMigrationHaltedAt() { return bucketMigrationHaltedAt(); },
      get managedReleaseStatus() { return _managedReleaseStatus(); },
      get managedReleaseProgress() { return _managedReleaseProgress(); },
      get enterpriseMode() { return _enterpriseMode; },
      get operatorsAvailable() { return _enterpriseMode; },
      _setTips: setTips,
      get preferences() { return { ...tips(), sessionMode: _sessionMode, herdrEnabled: _herdrEnabled, defaultWorkspace }; },
      get allowedAgents() { return agents; },
      _setAllowedAgents: (value: AgentType[] | null) => { agents = value; },
      isAtSessionLimit: () => _isAtLimit,
      startR2Polling: vi.fn(),
      updatePreferences: vi.fn().mockResolvedValue(undefined),
      killSession: vi.fn().mockResolvedValue(undefined),
      _setSessionMode: (v: string) => { _sessionMode = v; },
      _setHerdrEnabled: (enabled: boolean) => { _herdrEnabled = enabled; },
      _setDefaultWorkspace: (workspace?: 'terminal' | 'vscode') => { defaultWorkspace = workspace; },
      _setTestLimit: (atLimit: boolean, max?: number) => {
        _isAtLimit = atLimit;
        if (max !== undefined) _maxSessions = max;
      },
      _setR2Ready: setR2Ready,
      _setPreseedUpgrading: (upgrading: boolean) => { setPreseedUpgrading(upgrading); },
      _setBucketMigrating: setBucketMigrating,
      _setBucketMigrationPercent: (v: number | null) => { _bucketMigrationPercent = v; },
      _setBucketMigrationHaltedAt: setBucketMigrationHaltedAt,
      _setManagedReleaseStatus: setManagedReleaseStatus,
      _setManagedReleaseProgress: setManagedReleaseProgress,
      _setEnterpriseMode: (v: boolean) => { _enterpriseMode = v; },
    },
    isAtUsageQuota: () => false,
    getUsageState: () => ({ monthlySeconds: 0, monthlyQuotaSeconds: null }),
  };
});

let showRealCreateDialog = false;
vi.mock('../../components/CreateSessionDialog', async (importOriginal) => {
  const { default: RealDialog } = await importOriginal<typeof import('../../components/CreateSessionDialog')>();
  return { default: (props: any) => {
    if (showRealCreateDialog) return <RealDialog {...props} />;
    // Store props on window for inspection in tests
    (window as any).__createSessionDialogProps = props;
    return (
      <div data-testid="create-session-dialog" data-open={String(props.isOpen)}>
        <button data-testid="csd-select-agent" onClick={() => props.onSelect('claude-code')}>
          Select Agent
        </button>
      </div>
    );
  } };
});

vi.mock('../../stores/storage', async () => {
  const { createSignal } = await vi.importActual<typeof import('solid-js')>('solid-js');
  const [previewFile, setPreviewFile] = createSignal<{ key: string } | null>(null);
  const [stats, setStats] = createSignal<unknown>(null);
  return {
    storageStore: {
      get stats() { return stats(); },
      get previewFile() { return previewFile(); },
      get downloadsDisabled() { return false; },
      get downloadsNoticeOpen() { return false; },
      showDownloadsNotice: vi.fn(),
      dismissDownloadsNotice: vi.fn(),
      fetchStats: vi.fn(),
      _setStats: setStats,
      _setPreviewFile: setPreviewFile,
      closePreview: () => setPreviewFile(null),
      searchFiles: vi.fn((query: string) => {
        if (query === 'test-file') {
          return { objects: [{ key: 'workspace/test-file.ts', size: 100, lastModified: '2024-01-01' }], prefixes: [] };
        }
        return { objects: [], prefixes: [] };
      }),
      browse: vi.fn(),
    }
  };
});

vi.mock('../../api/storage', () => ({
  getDownloadUrl: vi.fn(() => 'https://example.com/download'),
  recreateAgentConfigs: vi.fn(),
}));

const { retryBucketMigration } = vi.hoisted(() => ({
  retryBucketMigration: vi.fn<(haltedAt: string) => Promise<{ success: true }>>(),
}));
vi.mock('../../api/client', async original => ({
  ...await original<typeof import('../../api/client')>(),
  retryBucketMigration,
}));

vi.mock('../../lib/vault-cache', () => ({
  sweepOrphanVaultCaches: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../api/operator-activities', async original => ({
  ...await original<typeof import('../../api/operator-activities')>(),
  listOperatorActivities: vi.fn().mockResolvedValue({ items: [] }),
  cancelOperatorActivity: vi.fn(),
}));

vi.mock('../../components/TipsRotator', () => ({
  default: () => <div data-testid="tips-card" />
}));

let mockMultiView: any = null;

vi.mock('../../stores/terminal-workspace', () => ({
  terminalWorkspaceStore: {
    reconcileMultiView: vi.fn(() => mockMultiView),
    openMultiView: vi.fn(() => true),
  },
}));

const githubFixture = githubStore as typeof githubStore & {
  _setEnabled: (enabled: boolean) => void;
  _setLogin: (login: string) => void;
  _setSource: (source: 'oauth' | 'app') => void;
  _setRepos: (repos: GithubRepo[]) => void;
  _setRepoPage: (page: typeof initialRepoPage) => void;
};
const { _setSessions: setStoreSessions } = sessionStore as typeof sessionStore & {
  _setSessions: (sessions: SessionWithStatus[]) => void;
};
const newestRepo: GithubRepo = {
  name: 'newest', full_name: 'team/newest', owner: 'team', private: true,
  visibility: 'private', default_branch: 'trunk', updated_at: '2026-03-04T11:48:00Z',
};

function connectedGithub(repos: GithubRepo[] = [newestRepo]) {
  githubFixture._setEnabled(true);
  githubFixture._setLogin('octocat');
  githubFixture._setRepos(repos);
  githubFixture._setRepoPage({ ...initialRepoPage, page: 1 });
}

const latest = () => within(screen.getByRole('region', { name: 'GitHub Latest' }));
const ageAction = () => latest().getByRole('button', { name: 'Clone into a session: team/newest' });
const cloneDialog = () => screen.queryByRole('dialog', { name: 'Clone repository' });

const mockSessions: SessionWithStatus[] = [
  { id: 'sess1', name: 'Test Session 1', createdAt: '2024-01-15T10:00:00Z', lastAccessedAt: '2024-01-15T12:00:00Z', status: 'running' },
  { id: 'sess2', name: 'Test Session 2', createdAt: '2024-01-14T10:00:00Z', lastAccessedAt: '2024-01-14T12:00:00Z', status: 'stopped' },
];

// Test-local recovery fields keep this RED suite compilable before the public API lands.
const upgradeRecovery = sessionStore as typeof sessionStore & {
  preseedUpgradeFailed: boolean;
  retryPreseedUpgrade: () => Promise<void>;
};
const { _setBucketMigrationHaltedAt: setBucketMigrationHaltedAt } = sessionStore as typeof sessionStore & {
  _setBucketMigrationHaltedAt: (haltedAt: string | null) => void;
};

// REQ-ENTERPRISE-015: Enterprise-mode admin and dropdown suppressions
// REQ-VAULT-034: Legacy session vault marker cleanup

describe('Dashboard / REQ-SUB-019 (session limit popup in frontend)', () => {
  let noticeOverlay: HTMLElement;
  let migrationRetry: ReturnType<typeof createMigrationRetry>;
  let disposeMigrationRetry: () => void;
  const defaultProps = {
    get migrationRetry() { return migrationRetry; },
    sessions: mockSessions,
    onCreateSession: vi.fn(),
    onStartSession: vi.fn(),
    onOpenVscodeSession: vi.fn(),
    onStopSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onOpenSessionById: vi.fn(),
    viewState: 'dashboard' as const,
    userName: 'nikola@novoselec.ch',
    onSettingsClick: vi.fn(),
  };

  beforeEach(() => {
    migrationRetry = createRoot(dispose => {
      disposeMigrationRetry = dispose;
      return createMigrationRetry();
    });
    (sessionStore as any)._setTips({ showTips: true, tipsRevision: 0 });
    vi.clearAllMocks();
    // clearAllMocks clears call history but NOT a queued mockImplementationOnce, so
    // reset loadStatus fully — otherwise an unconsumed once-impl from one test could
    // leak into the next. (The end-to-end deadlock test queues one such impl.)
    vi.mocked(githubStore.loadStatus).mockReset();
    vi.mocked(storageStore.fetchStats).mockReset();
    vi.mocked(sessionStore.startR2Polling).mockReset();
    vi.mocked(sessionStore.updatePreferences).mockReset().mockResolvedValue(undefined);
    vi.mocked(sessionStore.killSession).mockReset().mockResolvedValue(undefined);
    vi.mocked(upgradeRecovery.retryPreseedUpgrade).mockReset().mockResolvedValue(undefined);
    upgradeRecovery.preseedUpgradeFailed = false;
    (sessionStore as { managedReleaseBlockedReason: 'runtime_incompatible' | null }).managedReleaseBlockedReason = null;
    vi.mocked(sessionStore.refreshSessionAncillaryStatus).mockReset().mockResolvedValue(undefined);
    vi.mocked(storageApi.recreateAgentConfigs).mockReset();
    retryBucketMigration.mockReset();
    (sessionStore as any)._setBucketMigrating(false);
    (sessionStore as any)._setBucketMigrationPercent(null);
    setBucketMigrationHaltedAt(null);
    (sessionStore as any)._setManagedReleaseStatus(null);
    (sessionStore as any)._setPreseedUpgrading(false);
    (storageStore as any)._setStats(null);
    (sessionStore as any)._setR2Ready(true);
    viewportMock.setViewport?.('desktop');
    availabilityMock.set?.(false);
  });

  afterEach(() => {
    cleanup();
    disposeMigrationRetry();
    vi.useRealTimers();
    resetGithubCache();
    githubFixture._setEnabled(false);
    (sessionStore as any)._setEnterpriseMode(false);
    (sessionStore as any)._setSessionMode('advanced');
    (sessionStore as any)._setHerdrEnabled(false);
    (sessionStore as any)._setDefaultWorkspace();
    setStoreSessions([]);
    (sessionStore as any)._setAllowedAgents(['pi']);
    showRealCreateDialog = false;
    (sessionStore as any)._setManagedReleaseStatus(null);
    (sessionStore as any)._setManagedReleaseProgress(null);
    mockMultiView = null;
  });

  it('REQ-GITHUB-334: running cards lead by start, then remaining cards by latest activity', () => {
    const early = '2026-01-02T10:00:00Z';
    const late = '2026-01-02T12:00:00Z';
    const [sessions, update] = createSignal<SessionWithStatus[]>([
      { ...mockSessions[0]!, id: 'a', name: 'Retained', lastActiveAt: early, generation: 1, cardStoppedGeneration: 1 },
      { ...mockSessions[0]!, id: 'b', name: 'Second', lastStartedAt: late, lastActiveAt: late },
      { ...mockSessions[1]!, id: 'c', name: 'Stopped', lastActiveAt: late },
      { ...mockSessions[0]!, id: 'd', name: 'First', lastStartedAt: early, lastActiveAt: early },
    ]);
    render(() => <Dashboard {...defaultProps} sessions={sessions()} />);
    const names = () => screen.getAllByTestId('session-name').map(node => node.textContent);
    expect(names()).toEqual(['First', 'Second', 'Stopped', 'Retained']);
    update(list => list.map(s => s.id === 'd' ? { ...s, status: 'stopped', lastActiveAt: '2026-01-02T15:00:00Z' } : s));
    flush();
    expect(names()).toEqual(['Second', 'First', 'Stopped', 'Retained']);
  });

  it.each(['desktop', 'mobile'] as const)('REQ-SESSION-010/029: %s announces unavailable status without replacing cards and clears on recovery', async viewport => {
    viewportMock.setViewport?.(viewport);
    render(() => <Dashboard {...defaultProps} />);
    availabilityMock.set?.(true);
    // Intentional availability-copy/accessibility contract, not a source or
    // implementation snapshot: retained cards are not presented as fresh data.
    const notice = await screen.findByText('Session status unavailable. Displayed state may be outdated.');
    expect(notice).toHaveAttribute('role', 'status');
    for (const session of mockSessions) expect(screen.getByTestId(`session-card-${session.id}`)).toBeInTheDocument();
    availabilityMock.set?.(false);
    await waitFor(() => expect(screen.queryByText('Session status unavailable. Displayed state may be outdated.')).not.toBeInTheDocument());
    for (const session of mockSessions) expect(screen.getByTestId(`session-card-${session.id}`)).toBeInTheDocument();
  });

  // === Deployment-mode account actions (REQ-SUB-023 AC2-AC7) ===

  it('shows Usage, Guided Setup, and Logout outside enterprise mode', () => {
    (sessionStore as any)._setEnterpriseMode(false);
    render(() => <Dashboard {...defaultProps} />);
    fireEvent.click(screen.getByTestId('header-user-menu'));
    expect(screen.getByTestId('header-user-dropdown-usage')).toBeInTheDocument();
    expect(screen.getByTestId('header-user-dropdown-onboarding')).toBeInTheDocument();
    expect(screen.getByTestId('header-user-dropdown-logout')).toBeInTheDocument();
  });

  it('offers Usage and Guided Setup without billing or logout in Enterprise', () => {
    (sessionStore as any)._setEnterpriseMode(true);
    render(() => <Dashboard {...defaultProps} />);
    expect(screen.getByTestId('header-user-menu')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('header-user-menu'));
    expect(screen.getByTestId('header-user-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('header-user-dropdown-usage')).toBeInTheDocument();
    expect(screen.queryByTestId('header-user-dropdown-profile')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Guided Setup' })).toHaveAttribute('href', '/app/onboarding');
    expect(screen.queryByTestId('header-user-dropdown-logout')).not.toBeInTheDocument();
  });

  it.each(['stopping', 'unreachable', 'starting'] as const)(
    'REQ-SESSION-035: offers non-deleting Stop recovery for a persisted %s dashboard session', status => {
      const stopped: string[] = [];
      render(() => <Dashboard {...defaultProps} sessions={[{
        id: 'recover', name: 'Recover', status, workspace: 'terminal',
        createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
      }]} onStopSession={id => stopped.push(id)}
        onDeleteSession={() => { throw Error('Stop recovery must not delete'); }} />);
      fireEvent.click(screen.getByTestId('menu-recover'));
      fireEvent.click(screen.getByRole('button', { name: status === 'stopping' ? 'Retry Stop' : 'Stop' }));
      expect(stopped).toEqual(['recover']);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    },
  );

  it.each(['running', 'starting', 'unreachable', 'stopping'] as const)(
    'REQ-SESSION-038: dashboard KILL remains accessible for %s without entering the session', async status => {
      const killed: string[] = [];
      vi.mocked(sessionStore.killSession).mockImplementationOnce(async id => { killed.push(id); });
      render(() => <Dashboard {...defaultProps} sessions={[{
        id: 'recover', name: 'Recover', status, workspace: 'terminal',
        createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
      }, { id: 'untouched', name: 'Untouched', status: 'running', workspace: 'terminal',
        createdAt: '2024-01-01', lastAccessedAt: '2024-01-01' }]}
        onStartSession={() => { throw Error('KILL must not start a session'); }}
        onDeleteSession={() => { throw Error('KILL must not delete a session'); }} />);
      await fireEvent.click(screen.getByTestId('menu-recover'));
      // Intentional user action-order contract, shared with the in-session menu.
      expect([...screen.getByTestId('session-context-menu').querySelectorAll('button')]
        .map(button => button.textContent?.trim())).toEqual([
        'Rename', status === 'stopping' ? 'Retry Stop' : 'Stop', 'Kill', 'Delete',
      ]);
      await fireEvent.click(screen.getByRole('button', { name: 'Kill' }));
      expect(killed).toEqual(['recover']);
      expect(screen.getByTestId('session-card-recover')).toBeInTheDocument();
      expect(screen.getByTestId('session-card-untouched')).toBeInTheDocument();
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    },
  );

  it('REQ-SESSION-038: dashboard does not offer KILL for a confirmed-stopped session', async () => {
    render(() => <Dashboard {...defaultProps} sessions={[{
      id: 'stopped', name: 'Stopped', status: 'stopped', workspace: 'terminal',
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }]} />);
    await fireEvent.click(screen.getByTestId('menu-stopped'));
    expect(screen.queryByRole('button', { name: 'Kill' })).not.toBeInTheDocument();
    expect(screen.getByTestId('context-menu-rename')).toBeInTheDocument();
    expect(screen.getByTestId('context-menu-delete')).toBeInTheDocument();
  });

  it.each(['stopped', 'running'] as const)('keeps lifecycle actions but no mode actions in a %s Pi card menu', async status => {
    const id = 'managed-pi';
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} sessions={[{
      id, name: 'Managed Pi', status, workspace: 'terminal', agentType: 'pi', terminalMode: 'classic',
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }]} />);
    await fireEvent.click(screen.getByTestId(`menu-${id}`));
    const menu = within(screen.getByTestId('session-context-menu'));
    expect(menu.queryByRole('button', { name: /^(Start|Open) (Chat|Terminal)$/ })).not.toBeInTheDocument();
    expect(menu.getByRole('button', { name: 'Rename' })).toBeVisible();
    expect(menu.getByRole('button', { name: 'Delete' })).toBeVisible();
    if (status === 'running') expect(menu.getByRole('button', { name: 'Stop' })).toBeVisible();
    await fireEvent.click(screen.getByTestId(`select-${id}`));
    expect(defaultProps.onOpenSessionById).toHaveBeenCalledWith(id);
  });

  it.each(['Herdr', 'VS Code'])('keeps Classic Pi sessions reachable without offering mode actions under %s', async setting => {
    if (setting === 'Herdr') (sessionStore as any)._setHerdrEnabled(true);
    else (sessionStore as any)._setDefaultWorkspace('vscode');
    const id = 'managed-pi';
    render(() => <Dashboard {...defaultProps} sessions={[{
      id, name: 'Managed Pi', status: 'running', workspace: 'terminal', agentType: 'pi', terminalMode: 'classic',
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }]} />);
    await fireEvent.click(screen.getByTestId(`menu-${id}`));
    const menu = within(screen.getByTestId('session-context-menu'));
    expect(menu.queryByRole('button', { name: /\b(Chat|Terminal)\b/ })).not.toBeInTheDocument();
    expect(menu.getByRole('button', { name: 'Rename' })).toBeVisible();
    await fireEvent.click(screen.getByTestId(`select-${id}`));
    expect(defaultProps.onOpenSessionById).toHaveBeenCalledWith(id);
  });

  it.each([
    { agentType: 'bash', workspace: 'terminal', terminalMode: 'classic' },
    { agentType: 'pi', workspace: 'vscode', terminalMode: 'classic' },
    { agentType: 'pi', workspace: 'terminal', terminalMode: 'herdr' },
    { agentType: 'pi', workspace: 'terminal', terminalMode: 'classic', tabConfig: [{ id: '1', label: 'Terminal 1', command: '' }] },
  ] as const)('REQ-AGENT-272 AC1: omits handoff actions on an ineligible $agentType $workspace card', async ({ agentType, workspace, terminalMode, ...fields }) => {
    const id = 'ordinary';
    render(() => <Dashboard {...defaultProps} sessions={[{
      id, name: 'Ordinary session', status: 'running', workspace, agentType, terminalMode,
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01', editorReady: true,
      ...('tabConfig' in fields && fields.tabConfig && { tabConfig: [...fields.tabConfig] }),
    }]} />);

    await fireEvent.click(screen.getByTestId(`menu-${id}`));
    const menu = within(screen.getByTestId('session-context-menu'));
    expect(menu.queryByRole('button', { name: /\bChat\b/i })).not.toBeInTheDocument();
    expect(menu.queryByRole('button', { name: /\bTerminal\b/i })).not.toBeInTheDocument();
    expect(menu.getByRole('button', { name: 'Rename' })).toBeVisible();
  });

  it.each([false, true])('starts Pi from the agent picker without surface override buttons (Herdr: %s)', (enabled) => {
    (sessionStore as any)._setHerdrEnabled(enabled);
    showRealCreateDialog = true;
    render(() => <Dashboard {...defaultProps} workspaceMode={enabled ? undefined : { value: 'terminal', onSelect: () => {} }} />);
    fireEvent.click(screen.getByTestId('dashboard-new-session'));
    const dialog = within(screen.getByRole('dialog', { name: 'Create new session' }));
    expect(dialog.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Terminal' })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByTestId('csd-agent-pi'));
    expect(defaultProps.onCreateSession).toHaveBeenCalledWith('pi', undefined);
  });

  it('places the labeled desktop mode dropdown immediately before Profile', () => {
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const trigger = screen.getByRole('button', { name: 'Workspace mode: Code Mode' });
    expect(trigger).toHaveTextContent('Code Mode');
    const profile = screen.getByTestId('header-user-menu');
    const toolbarButtons = within(profile.closest('.header-actions') as HTMLElement).getAllByRole('button');
    expect(toolbarButtons[toolbarButtons.indexOf(profile) - 1]).toBe(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Vibe Mode' })).toBeVisible();
  });

  it('moves Dashboard Operators into Profile when its measured header is compact', async () => {
    (sessionStore as any)._setEnterpriseMode(true);
    let width = 300;
    const measurements: Array<() => void> = [];
    const layout = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 80 } as DOMRect);
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measurements.push(callback); }
      observe() {}
      disconnect() {}
    });
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      expect(screen.queryByRole('button', { name: 'Operator activity' })).not.toBeInTheDocument();
      const profile = screen.getByTestId('header-user-menu');
      fireEvent.click(profile);
      const action = await within(screen.getByTestId('header-user-dropdown')).findByRole('button', { name: 'Operator activity' });
      fireEvent.click(action);
      const dialog = await screen.findByRole('dialog', { name: 'Operator activity' });
      expect(screen.queryByTestId('header-user-dropdown')).not.toBeInTheDocument();
      await waitFor(() => expect(dialog).toHaveFocus());
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close operators' }));
      expect(profile).toHaveFocus();
      width = 800;
      measurements.forEach(measure => measure());
      expect(await screen.findByRole('button', { name: 'Operator activity' })).toBeVisible();
    } finally {
      cleanup();
      layout.mockRestore();
      bounds.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each(['desktop', 'tablet', 'mobile'] as const)('REQ-GITHUB-321: Code appends browsers without replacing the shared overview on %s', viewport => {
    viewportMock.setViewport?.(viewport);
    connectedGithub();
    const [mode, setMode] = createSignal<'chat' | 'terminal'>('chat');
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    const frame = screen.getByTestId('dashboard-floating-panel');
    const overview = screen.getByTestId('dashboard-panel-left');
    const launch = screen.getByRole('button', { name: 'Create new session' });
    const tips = screen.getByTestId('tips-card');
    const card = screen.getByTestId('session-card-sess1');
    const github = screen.getByRole('region', { name: 'GitHub Latest' });
    const usage = screen.getByTestId('stat-cards');
    const checkOverview = () => {
      expect(screen.getByTestId('dashboard-floating-panel')).toBe(frame);
      expect(within(frame).getByTestId('dashboard-panel-left')).toBe(overview);
      expect(screen.getByTestId('dashboard-new-session')).toBe(launch);
      expect(launch).toHaveTextContent('New Session');
      expect(screen.getByTestId('tips-card')).toBe(tips);
      expect(screen.getByTestId('session-card-sess1')).toBe(card);
      expect(screen.getByRole('region', { name: 'GitHub Latest' })).toBe(github);
      expect(screen.getByTestId('stat-cards')).toBe(usage);
      for (const element of [launch, tips, card, github, usage]) {
        expect(overview).toContainElement(element);
        expect(element).toBeVisible();
      }
      for (const name of ['Recent Sessions', 'GitHub Latest', 'Storage Usage']) {
        expect(within(overview).getByRole('heading', { name })).toBeVisible();
      }
      expect(github.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^(Show|Hide) GitHub & Storage$/ })).not.toBeInTheDocument();
    };
    checkOverview();
    expect(screen.queryByTestId('dashboard-panel-right')).not.toBeInTheDocument();
    setMode('terminal');
    flush();
    checkOverview();
    const browsers = within(frame).getByTestId('dashboard-panel-right');
    expect(overview.compareDocumentPosition(browsers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(browsers).getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(within(browsers).getByRole('region', { name: 'Repositories' })).toBeVisible();
    setMode('chat');
    flush();
    checkOverview();
    expect(browsers).not.toBeInTheDocument();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    expect(defaultProps.onStartSession).not.toHaveBeenCalled();
  });

  it('REQ-GITHUB-325: mobile Vibe leaves edge swipes and wheel scrolling to the page', () => {
    viewportMock.setViewport?.('mobile');
    connectedGithub();
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
    const page = screen.getByTestId('dashboard');
    page.style.overflowY = 'auto';
    Object.defineProperties(page, { clientHeight: { value: 250 }, scrollHeight: { value: 500 } });
    const target = screen.getByTestId('session-card-sess1');
    for (const [top, start, end] of [[250, 220, 140], [0, 140, 220], [100, 220, 140]] as const) {
      page.scrollTop = top;
      const point = { identifier: 1, clientX: 100, clientY: end };
      fireEvent.touchStart(target, { touches: [{ ...point, clientY: start }] });
      expect(fireEvent.touchMove(target, { cancelable: true, touches: [point] })).toBe(true);
      fireEvent.touchEnd(target, { changedTouches: [point] });
      expect(fireEvent.wheel(target, { cancelable: true, deltaY: start - end })).toBe(true);
      expect(screen.queryByRole('heading', { name: /Browser$/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(Show|Hide) GitHub & Storage$/ })).not.toBeInTheDocument();
    }
  });

  it.each(['chat', 'terminal'] as const)('shows the Profile email only at the top of the open Dashboard menu in %s', mode => {
    const email = 'long.account.address.for.profile.acceptance@example.com';
    const [current, setMode] = createSignal<'chat' | 'terminal'>(mode);
    render(() => <Dashboard {...defaultProps} userName={email} workspaceMode={{ value: current(), onSelect: setMode }} />);
    const profile = screen.getByRole('button', { name: 'User menu' });
    const verifyMenu = () => {
      expect(screen.queryByText(email)).not.toBeInTheDocument();
      fireEvent.click(profile);
      const menu = screen.getByTestId('header-user-dropdown');
      expect(within(menu).getByTitle(email)).toHaveTextContent(email);
      expect(within(menu).getByText(email)).toBeVisible();
      const actions = within(menu).getByRole('group', { name: 'Account actions' });
      expect(within(actions).queryByText(email)).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('header-user-dropdown-overlay'));
    };
    verifyMenu();
    setMode(mode === 'chat' ? 'terminal' : 'chat');
    flush();
    verifyMenu();
  });

  it('keeps Dashboard Profile actions reachable after the email is removed', () => {
    const [email, setEmail] = createSignal<string | undefined>('fixture@example.com');
    render(() => <Dashboard {...defaultProps} userName={email()} />);
    fireEvent.click(screen.getByRole('button', { name: 'User menu' }));
    expect(screen.getByText('fixture@example.com')).toBeVisible();
    setEmail(undefined);
    fireEvent.resize(window);
    expect(screen.queryByText('fixture@example.com')).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Account actions' })).getByRole('link', { name: /Usage/ })).toBeVisible();
  });

  it('REQ-GITHUB-010: narrowing keeps the focused browser visible without taking overview focus', () => {
    connectedGithub();
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const storage = screen.getByRole('button', { name: 'Refresh storage' });
    const github = screen.getByRole('button', { name: 'Search repositories' });
    for (const control of [storage, github, screen.getByTestId('dashboard-new-session')]) {
      viewportMock.setViewport?.('desktop');
      flush();
      control.focus();
      viewportMock.setViewport?.('mobile');
      flush();
      expect(control).toBeVisible();
      expect(control).toHaveFocus();
    }
  });

  it('REQ-GITHUB-321: leaving Code restores browser focus without stealing overview focus or clearing search', async () => {
    connectedGithub();
    const [mode, setMode] = createSignal<'terminal' | 'chat'>('terminal');
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Search repositories' }));
    const search = screen.getByTestId('github-search-input');
    expect(search).toHaveFocus();
    fireEvent.input(search, { target: { value: 'no matches' } });
    expect(screen.getByText('No repositories found.')).toBeVisible();
    expect(ageAction()).toBeVisible();
    setMode('chat');
    await waitFor(() => expect(search).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Workspace mode: Vibe Mode' })).toHaveFocus());
    const profile = screen.getByRole('button', { name: 'User menu' });
    profile.focus();
    setMode('terminal');
    expect(await screen.findByTestId('github-search-input')).toHaveValue('no matches');
    expect(profile).toHaveFocus();
    setMode('chat');
    await Promise.resolve();
    expect(profile).toHaveFocus();
  });

  it.each(['clone', 'connect'])('REQ-GITHUB-321: leaving Code dismisses the browser %s portal', async kind => {
    if (kind === 'clone') connectedGithub();
    else githubFixture._setEnabled(true);
    const [mode, setMode] = createSignal<'terminal' | 'chat'>('terminal');
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    const browser = within(screen.getByTestId('dashboard-panel-right'));
    const trigger = kind === 'clone' ? browser.getByTestId('github-repo-clone-btn')
      : browser.getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' });
    trigger.focus();
    fireEvent.click(trigger);
    const portal = await screen.findByTestId(kind === 'clone' ? 'clone-picker' : 'github-tier-dialog');
    expect(portal).toBeVisible();
    setMode('chat');
    await waitFor(() => expect(portal).not.toBeInTheDocument());
    expect(screen.queryByTestId('clone-picker-backdrop')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sessionStore.createSessionWithClone).not.toHaveBeenCalled();
  });

  it('keeps the existing browser controls without a drawer pull in Code mode', () => {
    githubFixture._setEnabled(true);
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    expect(screen.queryByRole('button', { name: 'Show GitHub & Storage' })).not.toBeInTheDocument();
    expect(screen.getByTestId('dashboard-panel-right')).not.toHaveAttribute('inert');
    expect(screen.getByTestId('github-panel')).toBeInTheDocument();
    expect(screen.getByTestId('storage-browser')).toBeInTheDocument();
  });

  it.each(['oauth', 'app'] as const)('REQ-GITHUB-321: GitHub Latest links the %s account without owned counts in either mode', source => {
    connectedGithub();
    githubFixture._setSource(source);
    githubFixture._setLogin('OctoCat');
    const [mode, setMode] = createSignal<'terminal' | 'chat'>('terminal');
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    for (const value of ['terminal', 'chat'] as const) {
      setMode(value);
      flush();
      const details = latest();
      const profile = details.getByRole('link', { name: 'OctoCat' });
      expect(profile).toBeVisible();
      expect(profile).toHaveAttribute('href', 'https://github.com/OctoCat');
      expect(profile).toHaveAttribute('target', '_blank');
      expect(profile).toHaveAttribute('rel', expect.stringContaining('noopener'));
      expect(details.queryByText(/^(?:Private repos|Public repos|Repos|Connected|0)$|owned repository counts/i)).not.toBeInTheDocument();
      expect(details.queryByRole('button', { name: /Browse repositories|CONNECT GITHUB/ })).not.toBeInTheDocument();
      expect(details.getByRole('link', { name: 'team/newest' })).toBeVisible();
    }
  });

  it('REQ-GITHUB-327: shows the three latest valid repository shortcuts with their relative ages and no Start Chat action', async () => {
    connectedGithub([]);
    githubFixture._setRepoPage({ ...initialRepoPage, loading: true });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-03-04T12:00:00Z'));
    const repo = (name: string, updated_at: string, pushed_at?: string): GithubRepo => ({
      ...newestRepo, name, owner: 'octocat', full_name: `octocat/${name}`, updated_at, pushed_at,
    });
    try {
      const [mode, setMode] = createSignal<'chat' | 'terminal'>('chat');
      render(() => <Dashboard {...defaultProps} userName={undefined} workspaceMode={{ value: mode(), onSelect: setMode }} />);
      expect(latest().getByRole('status')).toHaveTextContent('Loading repositories');
      const invalid = repo('invalid', 'not a date', 'invalid push time');
      const first = { ...newestRepo, updated_at: '2026-02-01T12:00:00Z', pushed_at: '2026-03-04T11:48:00Z' };
      const second = repo('second', '2026-03-04T07:00:00Z');
      githubFixture._setRepos([invalid, first]);
      githubFixture._setRepoPage({ ...initialRepoPage, page: 1 });
      await waitFor(() => expect(latest().getAllByRole('button')).toHaveLength(1));
      expect(ageAction()).toHaveTextContent('12m ago');
      githubFixture._setRepos([invalid, second, first]);
      await waitFor(() => expect(latest().getAllByRole('button')).toHaveLength(2));
      githubFixture._setRepos([
        repo('older', '2026-03-04T11:58:00Z', '2026-02-28T12:00:00Z'),
        repo('third', '2026-03-01T12:00:00Z', 'invalid push time'), invalid, first, second,
      ]);
      for (const value of ['chat', 'terminal'] as const) {
        setMode(value);
        flush();
        const details = latest();
        const links = details.getAllByRole('link').filter(link => link !== details.getByRole('link', { name: 'octocat' }));
        expect(links.map(link => link.textContent)).toEqual(['newest', 'second', 'third']);
        const actions = details.getAllByRole('button');
        expect(actions).toHaveLength(3);
        for (const [index, name, age] of [[0, 'team/newest', '12m ago'], [1, 'octocat/second', '5h ago'], [2, 'octocat/third', '3d ago']] as const) {
          expect(links[index]).toHaveAttribute('href', `https://github.com/${name}`);
          expect(links[index]).toHaveAccessibleName(name);
          expect(links[index]).toHaveAttribute('title', name);
          expect(links[index]).toHaveAttribute('target', '_blank');
          expect(actions[index]).toHaveAccessibleName(`Clone into a session: ${name}`);
          expect(actions[index]).toHaveAttribute('title', 'Clone into a session');
          expect(actions[index]).toHaveTextContent(age);
        }
        expect(details.queryByText(/Start Chat/i)).not.toBeInTheDocument();
        links[0]!.addEventListener('click', event => event.preventDefault(), { once: true });
        fireEvent.click(links[0]!);
        expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
        expect(sessionStore.cloneRepositoryIntoSession).not.toHaveBeenCalled();
        expect(sessionStore.createSessionWithClone).not.toHaveBeenCalled();
        expect(cloneDialog()).not.toBeInTheDocument();
      }
    } finally { clock.mockRestore(); }
  });

  it.each(['non-Pi', 'queued shutdown', 'card stopped', 'none'] as const)('REQ-GITHUB-327: the age action starts a Vibe session with the repository when no Pi session is running (%s)', scenario => {
    connectedGithub();
    const unavailable: SessionWithStatus[] = scenario === 'none' ? [] : mockSessions.map(session => ({ ...session, agentType: 'codex' }));
    const target = { ...mockSessions[0]!, agentType: 'pi' as const, generation: 7 };
    if (scenario === 'queued shutdown') unavailable[0] = { ...target, shutdownPhase: 'queued' };
    if (scenario === 'card stopped') unavailable[0] = { ...target, lifecycle: 'stopped', cardStoppedGeneration: 7 };
    setStoreSessions(unavailable);
    render(() => <Dashboard {...defaultProps} sessions={unavailable} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
    const age = ageAction();
    expect(age).not.toHaveAttribute('aria-haspopup');
    age.focus();
    fireEvent.click(age, { detail: 0 });
    expect(defaultProps.onCreateSession).toHaveBeenCalledWith('pi', undefined, 'chat', true, 'team/newest');
    expect(cloneDialog()).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-327: the age action offers live and new sessions and clones into the selected live session', async () => {
    connectedGithub();
    (sessionStore as any)._setAllowedAgents(['pi', 'codex']);
    setStoreSessions([{ ...mockSessions[0]!, agentType: 'pi' },
      { ...mockSessions[1]!, status: 'running', agentType: 'codex' }]);
    render(() => <Dashboard {...defaultProps} sessions={sessionStore.sessions} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
    const age = ageAction();
    fireEvent.click(age);
    const picker = within(await screen.findByRole('dialog', { name: 'Clone repository' }));
    expect(picker.getByText('Clone into a running session')).toBeVisible();
    expect(picker.getByText('Clone into a new session')).toBeVisible();
    expect(picker.getByRole('button', { name: /^New Pi session/ })).toBeEnabled();
    expect(picker.queryByRole('button', { name: /^Test Session 2|^Codex/ })).not.toBeInTheDocument();
    fireEvent.click(picker.getByRole('button', { name: /^Test Session 1\s*Running in Pi$/ }));
    expect(sessionStore.cloneRepositoryIntoSession).toHaveBeenCalledWith({ repo: 'team/newest', sessionId: 'sess1' });
    expect(cloneDialog()).not.toBeInTheDocument();
    expect(age).toHaveFocus();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
  });

  it('REQ-GITHUB-327: appending older repositories preserves the open picker and its return target', async () => {
    connectedGithub();
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const age = ageAction();
    age.focus();
    fireEvent.click(age);
    const picker = await screen.findByRole('dialog', { name: 'Clone repository' });
    githubFixture._setRepos([newestRepo, { ...newestRepo, name: 'older', full_name: 'team/older', updated_at: '2025-01-01T00:00:00Z' }]);
    expect(await latest().findByRole('link', { name: 'team/older' })).toBeVisible();
    expect(picker).toBeVisible();
    fireEvent.click(within(picker).getByRole('button', { name: 'Close clone picker' }));
    expect(age).toHaveFocus();
  });

  it.each(['none', 'non-Pi', 'mixed'] as const)('REQ-GITHUB-327: Code age opens the browser picker with policy-allowed targets (%s)', async targets => {
    connectedGithub();
    (sessionStore as any)._setAllowedAgents(['codex', 'pi']);
    const sessions: SessionWithStatus[] = [{ ...mockSessions[1]!, agentType: 'pi' }];
    if (targets !== 'none') sessions.push({ ...mockSessions[0]!, agentType: 'codex' });
    if (targets === 'mixed') sessions.push({ ...mockSessions[0]!, id: 'pi', name: 'Live Pi', agentType: 'pi' });
    setStoreSessions(sessions);
    render(() => <Dashboard {...defaultProps} sessions={sessions} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const age = ageAction();
    expect(age).toBeInstanceOf(HTMLButtonElement);
    expect(age).toHaveAttribute('aria-haspopup', 'dialog');
    expect(age).toHaveAttribute('aria-expanded', 'false');
    age.getBoundingClientRect = () => new DOMRect(500, 60, 60, 24);
    age.focus();
    // Native buttons dispatch a zero-detail click for keyboard activation.
    fireEvent.click(age, { detail: 0 });
    const dialog = await screen.findByRole('dialog', { name: 'Clone repository' });
    expect(dialog).toHaveAttribute('data-repo', 'team/newest');
    expect(dialog).toHaveStyle({ left: '240px', top: '92px' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(age).toHaveAttribute('aria-expanded', 'true');
    const picker = within(dialog);
    expect(picker.getByRole('button', { name: /^Codex/ })).toBeEnabled();
    expect(picker.getByRole('button', { name: /^Pi/ })).toBeEnabled();
    expect(picker.queryByRole('button', { name: /Claude Code|New Pi session|Test Session 2/ })).not.toBeInTheDocument();
    if (targets === 'none') expect(picker.queryByText('Clone into a running session')).not.toBeInTheDocument();
    else expect(picker.getByRole('button', { name: /^Test Session 1\s*Running in Codex$/ })).toBeEnabled();
    if (targets === 'mixed') expect(picker.getByRole('button', { name: /^Live Pi\s*Running in Pi$/ })).toBeEnabled();
    const choices = picker.getAllByRole('button').map(button => button.textContent);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(dialog).not.toBeInTheDocument();
    expect(age).toHaveFocus();
    expect(age).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByTestId('github-repo-clone-btn'));
    const browserPicker = await screen.findByRole('dialog', { name: 'Clone repository' });
    expect(within(browserPicker).getAllByRole('button').map(button => button.textContent)).toEqual(choices);
    fireEvent.click(within(browserPicker).getByRole('button', { name: 'Close clone picker' }));
    expect(sessionStore.createSessionWithClone).not.toHaveBeenCalled();
    expect(sessionStore.cloneRepositoryIntoSession).not.toHaveBeenCalled();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    fireEvent.click(age);
    const reopened = within(await screen.findByRole('dialog', { name: 'Clone repository' }));
    if (targets === 'none') {
      fireEvent.click(reopened.getByRole('button', { name: /^Codex/ }));
      expect(sessionStore.createSessionWithClone).toHaveBeenCalledWith('team/newest', 'codex');
    } else {
      fireEvent.click(reopened.getByRole('button', { name: /^Test Session 1/ }));
      expect(sessionStore.cloneRepositoryIntoSession).toHaveBeenCalledWith({ repo: 'team/newest', sessionId: 'sess1' });
    }
    await waitFor(() => expect(cloneDialog()).not.toBeInTheDocument());
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-327: cancels the %s age picker and drops stale choices on mode change', async initial => {
    connectedGithub();
    (sessionStore as any)._setAllowedAgents(['codex', 'pi']);
    setStoreSessions([{ ...mockSessions[0]!, agentType: 'pi' }]);
    const [mode, setMode] = createSignal<'chat' | 'terminal'>(initial);
    render(() => <Dashboard {...defaultProps} sessions={sessionStore.sessions} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    const age = ageAction();
    age.focus();
    fireEvent.click(age, { detail: 0 });
    const dialog = await screen.findByRole('dialog', { name: 'Clone repository' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(age).toHaveFocus();
    fireEvent.click(age);
    expect(cloneDialog()).toBeVisible();
    setMode(initial === 'chat' ? 'terminal' : 'chat');
    await waitFor(() => expect(cloneDialog()).not.toBeInTheDocument());
    expect(ageAction()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('clone-picker-backdrop')).not.toBeInTheDocument();
    fireEvent.click(ageAction());
    const choices = within(await screen.findByRole('dialog', { name: 'Clone repository' }));
    if (initial === 'chat') expect(choices.getByRole('button', { name: /^Codex/ })).toBeEnabled();
    else expect(choices.queryByRole('button', { name: /^Codex/ })).not.toBeInTheDocument();
    expect(sessionStore.createSessionWithClone).not.toHaveBeenCalled();
    expect(sessionStore.cloneRepositoryIntoSession).not.toHaveBeenCalled();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
  });

  it.each([
    initialRepoPage,
    { ...initialRepoPage, page: 1, loading: true },
    { ...initialRepoPage, page: 1, error: 'GitHub returned a server error' },
    { ...initialRepoPage, page: 1, hasMore: true },
  ])('REQ-GITHUB-327: only a settled empty repository list shows both empty-state lines (%#)', async page => {
    githubFixture._setEnabled(true);
    githubFixture._setLogin('octocat');
    githubFixture._setRepoPage(page);
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
    const details = latest();
    expect(details.queryByText('NOTHING TO SHOW.')).not.toBeInTheDocument();
    expect(details.queryByText('GO BUILD SOMETHING.')).not.toBeInTheDocument();
    githubFixture._setRepoPage({ ...initialRepoPage, page: 1 });
    expect(await details.findByText('NOTHING TO SHOW.', { exact: true })).toBeVisible();
    expect(details.getByText('GO BUILD SOMETHING.', { exact: true })).toBeVisible();
  });

  it('REQ-GITHUB-327: retries an unavailable list after Dashboard return and restores both empty lines', async () => {
    githubFixture._setEnabled(true);
    githubFixture._setLogin('octocat');
    let finishRetry!: () => void;
    const pendingRetry = new Promise<void>(resolve => { finishRetry = resolve; });
    vi.mocked(githubStore.retryInitialRepos).mockImplementationOnce(async () => {
      githubFixture._setRepoPage({ ...initialRepoPage, loading: true });
      await pendingRetry;
      githubFixture._setRepoPage({ ...initialRepoPage, page: 1 });
    });
    try {
      githubFixture._setRepoPage({ ...initialRepoPage, loading: true });
      const firstVisit = render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      expect(await screen.findByText('Loading repositories…')).toBeVisible();
      firstVisit.unmount();

      vi.useFakeTimers();
      githubFixture._setRepoPage({ ...initialRepoPage, error: 'GitHub returned a server error', canRetryInitialRepos: true });
      const returnVisit = render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      const details = latest();
      await vi.advanceTimersByTimeAsync(0);
      expect(details.getByText('CONNECTION TO GITHUB', { exact: true })).toBeVisible();
      expect(details.getByText('FAILED. RETRYING.', { exact: true })).toBeVisible();
      expect(details.queryByText('NOTHING TO SHOW.')).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(5000);
      expect(details.getByText('CONNECTION TO GITHUB', { exact: true })).toBeVisible();
      expect(details.getByText('FAILED. RETRYING.', { exact: true })).toBeVisible();
      finishRetry();
      await vi.advanceTimersByTimeAsync(0);
      expect(details.queryByText('CONNECTION TO GITHUB')).not.toBeInTheDocument();
      expect(details.getByText('NOTHING TO SHOW.', { exact: true })).toBeVisible();
      expect(details.getByText('GO BUILD SOMETHING.', { exact: true })).toBeVisible();
      returnVisit.unmount();

      // A confirmed empty list is still usable while status refreshes.
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      const reopened = latest();
      expect(reopened.getByText('NOTHING TO SHOW.', { exact: true })).toBeVisible();
      expect(reopened.getByText('GO BUILD SOMETHING.', { exact: true })).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('REQ-GITHUB-332: offers the existing reconnect flow for a non-retryable list failure', async () => {
    githubFixture._setEnabled(true);
    githubFixture._setLogin('octocat');
    githubFixture._setRepoPage({ ...initialRepoPage, error: 'Repository listing forbidden' });
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
    const details = latest();
    const reconnect = await details.findByRole('button', { name: 'CLICK HERE TO RECONNECT GITHUB' });
    expect(within(reconnect).getByText('CLICK HERE TO', { exact: true })).toBeVisible();
    expect(within(reconnect).getByText('RECONNECT GITHUB', { exact: true })).toBeVisible();
    expect(details.queryByText('FAILED. RETRYING.')).not.toBeInTheDocument();
    expect(details.queryByText('NOTHING TO SHOW.')).not.toBeInTheDocument();
    fireEvent.click(reconnect);
    expect(await screen.findByTestId('github-tier-dialog')).toBeVisible();
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-332: shows reconnect over cached shortcuts after credential rejection in %s', async mode => {
    connectedGithub();
    setStoreSessions([{ ...mockSessions[0]!, agentType: 'pi' }]);
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode, onSelect: () => {} }} />);
    fireEvent.click(ageAction());
    expect(cloneDialog()).toBeVisible();
    githubFixture._setRepoPage({ ...initialRepoPage, page: 1, error: 'GitHub repo list failed', repoErrorCode: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(await latest().findByRole('button', { name: 'CLICK HERE TO RECONNECT GITHUB' })).toBeVisible();
    expect(latest().queryByRole('link', { name: 'team/newest' })).not.toBeInTheDocument();
    expect(latest().queryByRole('button', { name: /Clone into a session/ })).not.toBeInTheDocument();
    expect(cloneDialog()).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-332: offers reconnection instead of retrying a disconnected repository list', async () => {
    vi.useFakeTimers();
    githubFixture._setEnabled(true);
    githubFixture._setLogin('octocat');
    githubFixture._setRepoPage({ ...initialRepoPage, error: 'GitHub is not connected', repoErrorCode: 'NOT_CONNECTED' });
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      const details = latest();
      expect(details.getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' })).toBeVisible();
      await vi.advanceTimersByTimeAsync(5000);
      expect(details.queryByText('FAILED. RETRYING.')).not.toBeInTheDocument();
      expect(details.getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' })).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('announces a GitHub authorization failure in Vibe without a browser', async () => {
    githubFixture._setEnabled(true);
    const previous = window.location.href;
    window.history.replaceState(window.history.state, '', '/app/?github=denied#dashboard');
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      const details = latest();
      expect(await details.findByRole('status')).toHaveTextContent('GitHub authorization was denied.');
      expect(screen.queryByTestId('dashboard-panel-right')).not.toBeInTheDocument();
      expect(window.location.search).toBe('');
      expect(window.location.hash).toBe('#dashboard');
    } finally { window.history.replaceState(window.history.state, '', previous); }
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-335: keeps cached shortcuts through refresh and transient failure in %s', async mode => {
    connectedGithub();
    const mount = () => render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode, onSelect: () => {} }} />);
    const visit = mount();
    expect(ageAction()).toBeVisible();
    visit.unmount();
    let settle!: () => void;
    const pending = new Promise<void>(resolve => { settle = resolve; });
    vi.mocked(githubStore.loadStatus).mockImplementationOnce(async () => {
      await pending;
      githubFixture._setRepoPage({ ...initialRepoPage, page: 1, error: 'GitHub temporarily unavailable', repoErrorCode: 'UPSTREAM_ERROR' });
    });
    mount();
    const region = screen.getByRole('region', { name: 'GitHub Latest' });
    expect(ageAction()).toBeVisible();
    expect(latest().queryByText(/loading .*repositor/i)).not.toBeInTheDocument();
    settle();
    await pending;
    flush();
    expect(ageAction()).toBeVisible();
    expect(latest().queryByText(/RECONNECT GITHUB/)).not.toBeInTheDocument();
    githubFixture._setRepoPage({ ...initialRepoPage, page: 1 });
    githubFixture._setRepos([{ ...newestRepo, name: 'updated', full_name: 'team/updated' }]);
    expect(await within(region).findByRole('link', { name: 'team/updated' })).toBeVisible();
    expect(latest().queryByRole('link', { name: 'team/newest' })).not.toBeInTheDocument();
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-332: offers the stock connection flow in GitHub Latest in %s', async mode => {
    githubFixture._setEnabled(true);
    render(() => <Dashboard {...defaultProps} sessions={[]} workspaceMode={{ value: mode, onSelect: () => {} }} />);
    const connect = latest().getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' });
    expect(within(connect).getByText('NOT CONNECTED', { exact: true })).toBeVisible();
    expect(within(connect).getByText('CONNECT GITHUB', { exact: true })).toBeVisible();
    fireEvent.click(connect);
    expect(await screen.findByTestId('github-tier-dialog')).toBeVisible();
  });

  it.each([false, true])('starts Pi Chat directly in Vibe unless the session limit is reached (%s)', atLimit => {
    showRealCreateDialog = true;
    (sessionStore as any)._setTestLimit(atLimit, 3);
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      fireEvent.click(screen.getByTestId('dashboard-new-session'));
      expect(screen.queryByRole('dialog', { name: 'Create new session' })).not.toBeInTheDocument();
      if (atLimit) expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
      else expect(defaultProps.onCreateSession).toHaveBeenCalledWith('pi', undefined, 'chat', true);
    } finally {
      (sessionStore as any)._setTestLimit(false);
    }
  });

  it.each([false, true])('REQ-IDE-048: New Session starts Pi directly in VS Code unless at the session limit (%s)', atLimit => {
    showRealCreateDialog = true;
    (sessionStore as any)._setDefaultWorkspace('vscode');
    (sessionStore as any)._setTestLimit(atLimit, 3);
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
      fireEvent.click(screen.getByTestId('dashboard-new-session'));
      expect(screen.queryByRole('dialog', { name: 'Create new session' })).not.toBeInTheDocument();
      if (atLimit) expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
      else expect(defaultProps.onCreateSession).toHaveBeenCalledExactlyOnceWith('pi', undefined, undefined, true);
    } finally {
      (sessionStore as any)._setTestLimit(false);
    }
  });

  it.each([{ agents: ['codex'] as const }, { agents: null }])('REQ-IDE-048: keeps the filtered VS Code picker without verified Pi (%j)', ({ agents }) => {
    showRealCreateDialog = true;
    (sessionStore as any)._setDefaultWorkspace('vscode');
    (sessionStore as any)._setAllowedAgents(agents ? [...agents] : null);
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
      fireEvent.click(screen.getByTestId('dashboard-new-session'));
      const picker = within(screen.getByRole('dialog', { name: 'Create new session' }));
      expect(picker.queryByRole('button', { name: /^Pi/ })).not.toBeInTheDocument();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
      if (agents) {
        fireEvent.click(picker.getByRole('button', { name: /^Codex/ }));
        expect(defaultProps.onCreateSession).toHaveBeenCalledWith('codex', undefined);
      } else {
        const close = picker.queryByRole('button', { name: 'Close new session' });
        expect(picker.queryAllByRole('button').filter(button => button !== close)).toHaveLength(0);
      }
    } finally { (sessionStore as any)._setAllowedAgents(['pi']); }
  });

  // === Initialization Tests ===

  it('REQ-IDE-049 AC1 / REQ-IDE-054 AC1: starts a stopped VS Code session from the whole card', () => {
    const sessions: SessionWithStatus[] = [{
      id: 'editor', name: 'Editor', workspace: 'vscode', status: 'stopped',
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }];
    render(() => <Dashboard {...defaultProps} sessions={sessions} />);

    fireEvent.click(screen.getByTestId('select-editor'));

    expect(defaultProps.onStartSession).toHaveBeenCalledWith('editor');
    expect(defaultProps.onOpenVscodeSession).not.toHaveBeenCalled();
    expect(defaultProps.onOpenSessionById).not.toHaveBeenCalledWith('editor');
  });

  it('REQ-SESSION-010 AC5 / REQ-AGENT-175 AC3: unreachable ready editor opens during pending update without starting', () => {
    (sessionStore as any)._setManagedReleaseStatus('update_pending');
    render(() => <Dashboard {...defaultProps} sessions={[{
      id: 'editor', name: 'Editor', workspace: 'vscode', status: 'unreachable', editorReady: true,
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }]} />);
    fireEvent.click(screen.getByTestId('select-editor'));
    expect(defaultProps.onOpenVscodeSession).toHaveBeenCalledWith('editor');
    expect(defaultProps.onStartSession).not.toHaveBeenCalled();
  });

  it('REQ-IDE-054 AC3: opens from the whole card only after editor readiness', () => {
    const sessions: SessionWithStatus[] = [{
      id: 'editor', name: 'Editor', workspace: 'vscode', status: 'running', editorReady: false,
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }];
    render(() => <Dashboard {...defaultProps} sessions={sessions} />);

    fireEvent.click(screen.getByTestId('select-editor'));
    expect(defaultProps.onOpenVscodeSession).not.toHaveBeenCalled();
    expect(defaultProps.onOpenSessionById).not.toHaveBeenCalledWith('editor');

    cleanup();
    render(() => <Dashboard {...defaultProps} sessions={[{ ...sessions[0], editorReady: true }]} />);
    fireEvent.click(screen.getByTestId('select-editor'));
    expect(defaultProps.onOpenVscodeSession).toHaveBeenCalledWith('editor');
    expect(defaultProps.onOpenSessionById).not.toHaveBeenCalledWith('editor');
  });

  it('REQ-IDE-049 AC2: editor failure exposes Retry plus Stop and Delete operations', () => {
    const sessions: SessionWithStatus[] = [{
      id: 'editor', name: 'Editor', workspace: 'vscode', status: 'error', editorReadyError: true,
      createdAt: '2024-01-01', lastAccessedAt: '2024-01-01',
    }];
    render(() => <Dashboard {...defaultProps} sessions={sessions} />);

    fireEvent.click(screen.getByTestId('select-editor'));
    expect(defaultProps.onStartSession).toHaveBeenCalledWith('editor');

    fireEvent.click(screen.getByTestId('menu-editor'));
    expect(screen.getByTestId('context-menu-stop')).toBeInTheDocument();
    expect(screen.getByTestId('context-menu-delete')).toBeInTheDocument();
  });

  it('REQ-TERM-012: keeps MultiView virtual and opens it from the dashboard icon action', () => {
    mockMultiView = {
      id: 'multiview:1',
      name: 'MultiView #1',
      memberSessionIds: ['sess1', 'sess2'],
      focusedSessionId: 'sess1',
      layout: '2-split',
    };

    const onOpenMultiView = vi.fn();
    render(() => <Dashboard {...defaultProps} onOpenMultiView={onOpenMultiView} />);

    expect(screen.getByTestId('session-card-sess1')).toBeInTheDocument();
    expect(screen.getByTestId('session-card-sess2')).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-multiview-card')).not.toBeInTheDocument();

    const action = screen.getByTestId('dashboard-multiview-action');
    expect(action).toHaveAttribute('aria-label', 'Open MultiView');
    expect(action.querySelector('path')?.getAttribute('d')).toBe(mdiViewCompactOutline);

    fireEvent.click(action);
    expect(onOpenMultiView).toHaveBeenCalledTimes(1);
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    expect(defaultProps.onOpenSessionById).not.toHaveBeenCalledWith('multiview:1');
  });

  it('REQ-TERM-012: reopens saved MultiView from the Vibe Dashboard', () => {
    mockMultiView = { id: 'multiview:1', memberSessionIds: ['sess1', 'sess2'] };
    const open = vi.fn();
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} onOpenMultiView={open} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open MultiView' }));
    expect(open).toHaveBeenCalledOnce();
    expect(screen.getByTestId('session-card-sess1')).toBeInTheDocument();
  });

  it('REQ-TERM-013: reconciles MultiView against the current viewport after resize', async () => {
    render(() => <Dashboard {...defaultProps} />);

    const store = await import('../../stores/terminal-workspace');
    vi.mocked(store.terminalWorkspaceStore.reconcileMultiView).mockClear();

    viewportMock.setViewport?.('mobile');

    await waitFor(() => {
      expect(store.terminalWorkspaceStore.reconcileMultiView).toHaveBeenCalledWith(expect.any(Array), 'mobile');
    });
  });

  it('REQ-STOR-006 AC3: renders cached storage statistics without a Dashboard mount fetch', async () => {
    const refreshedStats = { totalSizeBytes: 4096, totalFiles: 7, totalFolders: 2, bucketName: 'fixture', maxStorageBytes: null };
    (storageStore as any)._setStats(refreshedStats);
    const { getStats } = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
    const requests: string[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      requests.push(String(input));
      return Response.json({ totalFiles: 7, totalFolders: 2, totalSizeBytes: 4096, bucketName: 'fixture', maxStorageBytes: 8192 });
    });
    vi.mocked(storageStore.fetchStats).mockImplementation(async () => { await getStats(); });
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      expect(within(screen.getByTestId('stat-card-files')).getByText('7')).toBeVisible();
      expect(requests).not.toContain('/api/storage/stats');
    } finally { fetch.mockRestore(); }
  });

  it.each(['missing', 'ancillary'])('REQ-STOR-056: loads visible Vibe usage details once when R2 becomes ready (%s)', async (cached) => {
    const { getStats } = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
    const requests: string[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const path = String(input);
      if (path.startsWith('/api/storage/')) requests.push(path);
      return Response.json({ totalFiles: 7, totalFolders: 2, totalSizeBytes: 4096, bucketName: 'fixture', maxStorageBytes: 8192 });
    });
    vi.mocked(storageStore.fetchStats).mockImplementation(async () => {
      (storageStore as typeof storageStore & { _setStats: (stats: unknown) => void })._setStats(await getStats());
    });
    (sessionStore as any)._setR2Ready(false);
    vi.useFakeTimers();
    try {
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'chat', onSelect: () => {} }} />);
      if (cached === 'ancillary') {
        (storageStore as any)._setStats({ totalFiles: 6, totalFolders: 2, totalSizeBytes: 4096 });
        flush();
        expect(within(screen.getByTestId('stat-card-files')).getByText('6')).toBeVisible();
      } else expect(screen.getByTestId('stat-card-skeleton-0')).toBeVisible();
      expect(requests).toEqual([]);
      (sessionStore as any)._setR2Ready(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(within(screen.getByTestId('stat-card-files')).getByText('7')).toBeVisible();
      expect(within(screen.getByTestId('stat-card-size')).getByText('4 KB / 8 KB')).toBeVisible();
      expect(screen.getByText('fixture')).toBeVisible();
      await vi.advanceTimersByTimeAsync(360_000);
      expect(requests).toEqual(['/api/storage/stats']);
      (storageStore as typeof storageStore & { _setStats: (stats: unknown) => void })._setStats({ totalFiles: 9, totalFolders: 2, totalSizeBytes: 8192 });
      flush();
      expect(within(screen.getByTestId('stat-card-files')).getByText('9')).toBeVisible();
    } finally { cleanup(); vi.useRealTimers(); fetch.mockRestore(); }
  });

  it('REQ-STOR-001: transitions from storage setup to the browser when mount polling reports ready', async () => {
    vi.mocked(sessionStore.startR2Polling).mockImplementationOnce(async () => {
      (sessionStore as any)._setR2Ready(false);
      setTimeout(() => (sessionStore as any)._setR2Ready(true), 0);
    });

    render(() => <Dashboard {...defaultProps} />);

    expect(screen.getByTestId('storage-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('storage-browser')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('storage-browser')).toBeInTheDocument());
    expect(screen.queryByTestId('storage-skeleton')).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-007: loads GitHub status from the Dashboard on mount so the enabled-gated GitHub panel is not deadlocked', () => {
    render(() => <Dashboard {...defaultProps} />);

    // Status load is kicked off OUTSIDE the gated GitHub panel — otherwise an enabled
    // instance would never set `enabled`, so its panel (and connect card) never appears.
    expect(githubStore.loadStatus).toHaveBeenCalledTimes(1);
  });

  it('REQ-GITHUB-007: the Dashboard-triggered status load that enables GitHub reveals the GitHub face (deadlock fix, end-to-end)', () => {
    // Start disabled (the deadlock state: if status only loaded inside the gated panel
    // the face would never appear). The mocked loadStatus stands in for the real one —
    // when the Dashboard calls it on mount it flips enabled false→true, exactly as the
    // real store does after GET /status — and the GitHub face must then appear as default.
    githubFixture._setEnabled(false);
    (githubStore.loadStatus as any).mockImplementationOnce(() => { githubFixture._setEnabled(true); });
    render(() => <Dashboard {...defaultProps} />);

    const right = screen.getByTestId('dashboard-panel-right');
    expect(within(right).getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
  });

  it('does not sweep Vault IndexedDB caches from the non-authoritative dashboard session props', () => {
    render(() => <Dashboard {...defaultProps} sessions={[]} />);

    expect(vaultCache.sweepOrphanVaultCaches).not.toHaveBeenCalled();
  });

  // === Structural Tests ===

  it('renders dashboard-floating-panel (single floating panel)', () => {
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.getByTestId('dashboard-floating-panel')).toBeInTheDocument();
  });

  it('does NOT render old dashboard-panels container', () => {
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.queryByTestId('dashboard-panels')).not.toBeInTheDocument();
  });

  it('does NOT render splash-cursor (moved to Layout)', () => {
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.queryByTestId('splash-cursor')).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-323: renders the shuffling CODEFLARE title in uppercase', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false }));
    const random = vi.spyOn(Math, 'random');
    try {
      render(() => <Dashboard {...defaultProps} />);
      const title = screen.getByText('CODEFLARE');
      random.mockReturnValue(0.1);
      await vi.advanceTimersByTimeAsync(3500);
      expect(title.textContent).toHaveLength('CODEFLARE'.length);
      expect(title.textContent).not.toBe('CODEFLARE');
      await vi.advanceTimersByTimeAsync(3500);
      expect(title.textContent).toBe('CODEFLARE');
    } finally {
      random.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('REQ-AUTH-017 AC5: Enterprise uses a local avatar without contacting Gravatar', () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    try {
      for (let mount = 0; mount < 2; mount++) {
        const view = render(() => <Dashboard {...defaultProps} enterpriseMode userName="user@example.com" />);
        expect(screen.getByRole('button', { name: 'User menu' }).querySelector('svg')).toBeInTheDocument();
        expect(screen.queryByRole('img', { name: 'Avatar' })).not.toBeInTheDocument();
        view.unmount();
      }
      expect(request.mock.calls.some(([url]) => String(url).startsWith('https://www.gravatar.com/'))).toBe(false);
    } finally { request.mockRestore(); }
  });

  it('REQ-AUTH-017 AC1: renders the Gravatar belonging to the dashboard user', async () => {
    const probe = vi.spyOn(gravatar, 'gravatarExists').mockResolvedValue(true);
    try {
      render(() => <Dashboard {...defaultProps} userName="user@example.com" />);
      expect(await screen.findByRole('img', { name: 'Avatar' })).toHaveAttribute(
        'src', 'https://www.gravatar.com/avatar/b58996c504c5638798eb6b511e6f49af?s=48&d=404',
      );
      fireEvent.click(screen.getByRole('button', { name: 'User menu' }));
      expect(within(screen.getByTestId('header-user-dropdown')).getByText('user@example.com')).toBeVisible();
    } finally { probe.mockRestore(); }
  });

  it('REQ-SUB-019 AC2: the real limit popup shows counts and progress and dismisses without per-session actions', async () => {
    const { default: SessionLimitPopup } = await vi.importActual<typeof import('../../components/SessionLimitPopup')>('../../components/SessionLimitPopup');
    const { createSignal } = await import('solid-js');
    const [open, setOpen] = createSignal(true);
    render(() => <SessionLimitPopup isOpen={open()} onClose={() => setOpen(false)} sessionsRunning={2} sessionsLimit={3} />);
    const dialog = screen.getByRole('dialog', { name: 'Session limit reached' });
    expect(dialog).toHaveTextContent('You are running 2 of 3 allowed sessions.');
    expect(dialog.querySelector('.slp-progress-fill')).toHaveStyle({ width: '67%' });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /stop|delete/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['chat', 'terminal'] as const)('guides GitHub Latest and Storage Usage without cloning in %s', mode => {
    connectedGithub();
    setStoreSessions([]);
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 140, 40));
    try {
      render(() => <Dashboard {...defaultProps} sessions={[]} workspaceMode={{ value: mode, onSelect: () => {} }} />);
      const steps = visibleSteps('dashboard', { demo: false, pi: true, github: true, vscode: true });
      expect(steps.slice(1, 5).map(step => step.target)).toEqual([
        screen.getByRole('button', { name: /Workspace mode:/i }),
        screen.getByTestId('header-user-menu'),
        screen.getByTestId('dashboard-settings-button'),
        screen.getByTestId('dashboard-new-session'),
      ]);
      const age = steps.find(s => s.target === ageAction());
      expect(steps.find(s => s.target === latest().getByRole('link', { name: 'team/newest' }))?.body).toMatch(/opens.*GitHub/i);
      expect(age?.body).toMatch(/time.*clone/i);
      expect(age?.body).toMatch(mode === 'chat' ? /starts a new Vibe Mode session/ : /choose.*session/i);
      expect(steps.find(s => s.target.contains(screen.getByText('Storage Usage')))?.body).toMatch(/files.*folders.*space/i);
      const lastStep = steps[steps.length - 1];
      if (mode === 'terminal') {
        const guide = (id: string) => steps.find(s => s.target === screen.getByTestId(id));
        expect(guide('github-panel-title')?.title).toBe('GitHub Browser');
        expect(guide('github-search-toggle-btn')?.body).toMatch(/search.*name/i);
        expect(guide('github-repo-link')?.body).toMatch(/new tab/i);
        expect(guide('github-repo-clone-btn')?.body).toMatch(/visibility.*size.*clone/i);
        expect(guide('files-panel-title')?.title).toBe('Storage Browser');
        expect(lastStep.target).toBe(screen.getByText('Refresh storage'));
        expect(lastStep.body).toMatch(/sync/i);
      } else {
        expect(lastStep.target).toContainElement(screen.getByText('Storage Usage'));
        expect(steps.map(s => s.title)).not.toContain('GitHub Browser');
        expect(steps.map(s => s.title)).not.toContain('Storage Browser');
      }
      expect(cloneDialog()).toBeNull();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    } finally { box.mockRestore(); }
  });

  it('walks both Code dashboard browsers on mobile without opening a separate tour', async () => {
    viewportMock.setViewport?.('mobile');
    connectedGithub();
    vi.mocked(getTourProgress).mockResolvedValue({ automatic: true, tours: { dashboard: 'usage', storage: 'dismissed' } });
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 140, 40));
    try {
      let tours!: ReturnType<typeof createGuidedTours>;
      render(() => {
        tours = createGuidedTours(() => 'owner', () => ({ demo: false, pi: true, github: true, vscode: true }));
        return <>
          <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />
          <GuidedTourHost tours={tours} surface="dashboard" />
        </>;
      });
      const advance = (name = 'Next') => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
      await screen.findByRole('dialog', { name: 'Check storage usage' });
      advance();
      expect(await screen.findByRole('dialog', { name: 'GitHub Browser' })).toHaveTextContent(/Dashboard/i);
      advance();
      expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/search.*name/i);
      screen.getByRole('button', { name: 'Search repositories' }).focus();
      expect(screen.getByRole('dialog')).toHaveTextContent(/Dashboard/i);
      advance(); expect(screen.getByRole('dialog')).toHaveAccessibleName('Refresh repositories');
      advance(); expect(screen.getByRole('dialog')).toHaveAccessibleName('Disconnect GitHub');
      advance(); expect(screen.getByRole('dialog')).toHaveAccessibleName('View the source on GitHub');
      advance(); expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/visibility.*clone/i);
      advance();
      expect(await screen.findByRole('dialog', { name: 'Storage Browser' })).toHaveTextContent(/Dashboard/i);
      expect(screen.getByTestId('files-panel-title')).toBeVisible();
      expect(screen.getByTestId('github-panel-title')).not.toBeVisible();
      advance('Back');
      expect(await screen.findByRole('dialog', { name: 'Bring a project into a session' })).toHaveAccessibleDescription(/visibility.*clone/i);
      expect(screen.getByTestId('github-repo-clone-btn')).toBeVisible();

      // A keyboard click must survive the hidden-attribute observer, not just
      // the synchronous face swap and its focus-transfer microtask.
      const afterRefresh = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const flip = async (from: string, to: string, title: string) => {
        const trigger = screen.getByRole('button', { name: from });
        trigger.focus();
        const space = { key: ' ', code: 'Space' };
        expect(fireEvent.keyDown(trigger, space)).toBe(true);
        expect(fireEvent.keyUp(trigger, space)).toBe(true);
        // jsdom has no CSS transforms. Model the first frame of panel-flip-in:
        // rotating a face by 90 degrees leaves its controls with zero height.
        const bounds = new DOMRect(0, 0, 140, 40);
        box.mockImplementation(function (this: HTMLElement) {
          return this.closest('.panel-flip-face[data-active="true"]:not([data-tour-revealed])')
            ? new DOMRect(0, 0, 140, 0) : bounds;
        });
        // jsdom does not synthesize the native button click on Space release.
        fireEvent.click(trigger, { detail: 0 });
        await afterRefresh();
        box.mockReturnValue(bounds);
        expect(screen.getByRole('button', { name: to })).toHaveFocus();
        expect(within(screen.getByTestId('dashboard-panel-right')).getByRole('heading', { name: title })).toBeVisible();
        expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(/Dashboard/i);
        expect(tours.saved('github')).toBeUndefined();
        expect(tours.saved('storage')).toBe('dismissed');
      };
      await flip('Show storage', 'Show GitHub', 'Storage Browser');
      await flip('Show GitHub', 'Show storage', 'GitHub Browser');

      (sessionStore as any)._setR2Ready(false);
      await afterRefresh();
      fireEvent.click(screen.getByRole('button', { name: 'Show storage' }), { detail: 0 });
      await afterRefresh();
      expect(screen.getByRole('button', { name: 'Show GitHub' })).toHaveFocus();
      expect(screen.getByTestId('storage-skeleton')).toBeVisible();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(tours.saved('github')).toBeUndefined();
      expect(tours.saved('storage')).toBe('dismissed');
      expect(cloneDialog()).toBeNull();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    } finally { box.mockRestore(); }
  });

  it('guides the dashboard using the actual launch and settings controls', () => {
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 140, 40));
    try {
      render(() => <Dashboard {...defaultProps} />);
      const steps = visibleSteps('dashboard', { demo: true, pi: true, github: false, vscode: false });
      expect(steps.find(step => step.id === 'create')?.target).toBe(screen.getByTestId('dashboard-new-session'));
      expect(steps.find(step => step.id === 'settings')?.target).toBe(screen.getByTestId('dashboard-settings-button'));
      expect(steps.some(step => step.body.includes('/login'))).toBe(false);
    } finally { box.mockRestore(); }
  });

  it('renders settings button in panel header', () => {
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.getByTestId('dashboard-settings-button')).toBeInTheDocument();
  });

  // === REQ-OPERATOR-040 AC1: dashboard operator control ===

  it('REQ-OPERATOR-040 AC1: places the operator control between the user menu and settings in enterprise mode', () => {
    (sessionStore as any)._setEnterpriseMode(true);
    render(() => <Dashboard {...defaultProps} />);

    const user = screen.getByTestId('header-user-menu');
    const operator = screen.getByRole('button', { name: 'Operator activity' });
    const settings = screen.getByTestId('dashboard-settings-button');
    expect(user.compareDocumentPosition(operator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(operator.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('REQ-OPERATOR-040 AC1: opens the operator overview panel from the dashboard control', async () => {
    (sessionStore as any)._setEnterpriseMode(true);
    render(() => <Dashboard {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Operators' })).toBeInTheDocument();
  });

  it('REQ-OPERATOR-040 AC1: hides the operator control when the profile has no operator access', () => {
    (sessionStore as any)._setEnterpriseMode(false);
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.queryByRole('button', { name: 'Operator activity' })).not.toBeInTheDocument();
  });

  it('renders user dropdown menu when avatar clicked', () => {
    render(() => <Dashboard {...defaultProps} />);

    fireEvent.click(screen.getByTestId('header-user-menu'));
    expect(screen.getByTestId('header-user-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('header-user-dropdown-logout')).toBeInTheDocument();
  });

  it('REQ-AGENT-300: inherits branding only without a current personal choice', async () => {
    const blank = { allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0, uiScale: 90, fontFamily: '', title: '', accentColor: '', iconVersion: '' } as const;
    const expectTips = (visible: boolean) => waitFor(() => expect(screen.queryByTestId('tips-card') !== null).toBe(visible));
    try {
      (sessionStore as any)._setTips({});
      render(() => <Dashboard {...defaultProps} />);
      await expectTips(false);
      applyBranding({ ...blank, tipsDefault: true });
      await expectTips(true);
      (sessionStore as any)._setTips({ showTips: false, tipsRevision: 0 });
      await expectTips(false);
      applyBranding({ ...blank, tipsDefault: true, tipsRevision: 1 });
      await expectTips(true);
      applyBranding({ ...blank, tipsRevision: 1 });
      await expectTips(false);
      (sessionStore as any)._setTips({ showTips: true, tipsRevision: 1 });
      await expectTips(true);
      (sessionStore as any)._setTips({});
      await expectTips(false);
    } finally { applyBranding(blank); }
  });

  it('REQ-GITHUB-331: one preference controls the strip and all five guides without hiding actions', async () => {
    connectedGithub();
    const setTips = (showTips: boolean) => (sessionStore as any)._setTips({ showTips, tipsRevision: 0 });
    const guides = [/Open or resume a session/i, /timestamp to clone/i, /how much space/i, /visibility or size/i, /file counts and sizes/i];
    try {
      setTips(false);
      render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
      const launch = screen.getByTestId('dashboard-new-session');
      const checkHidden = () => {
        expect(screen.queryByTestId('tips-card')).toBeNull();
        expect(screen.queryByText(/Welcome Back/i)).toBeNull();
        for (const guide of guides) expect(screen.queryByText(guide)).toBeNull();
        expect(launch).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Search repositories' })).toBeVisible();
        expect(screen.getByText('Refresh storage')).toBeVisible();
      };
      checkHidden();
      setTips(true);
      expect(await screen.findByTestId('tips-card')).toBeVisible();
      for (const guide of guides) {
        const tip = screen.getByText(guide);
        expect(tip).toBeVisible();
        expect(tip.textContent?.split('\n')).toEqual([expect.stringMatching(/\S/), expect.stringMatching(/\S/)]);
      }
      setTips(false);
      await waitFor(checkHidden);
    } finally {
      (sessionStore as any)._setTips({});
    }
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-334: zero sessions omit the track without hiding launch, tips or populated summaries in %s', mode => {
    githubFixture._setEnabled(true);
    (storageStore as any)._setStats({ totalFiles: 17, totalFolders: 2, totalSizeBytes: 4096, bucketName: 'fixture', maxStorageBytes: null });
    render(() => <Dashboard {...defaultProps} sessions={[]} workspaceMode={{ value: mode, onSelect: () => {} }} />);
    expect(screen.queryByText('Recent Sessions')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-session-list')).not.toBeInTheDocument();
    expect(screen.queryByText('Scroll to see more')).not.toBeInTheDocument();
    expect(screen.getByTestId('tips-card')).toBeVisible();
    expect(screen.getByTestId('dashboard-new-session')).toBeEnabled();
    expect(latest().getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' })).toBeVisible();
    expect(screen.getByTestId('stat-card-files')).toHaveTextContent('17');
    if (mode === 'terminal') expect(screen.getByTestId('storage-browser')).toBeVisible();
  });

  it.each(['chat', 'terminal'] as const)('REQ-GITHUB-334: no scroll hint; only overflow adds a keyboard stop in %s', async mode => {
    connectedGithub();
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...mockSessions[0]!, id: `row-${i}`, name: `Workspace ${i}` }));
    const [sessions, setSessions] = createSignal<SessionWithStatus[]>(rows.slice(0, 1));
    // jsdom has no layout engine. Supply the settled scrollport measurements,
    // including content changes without a change in session count.
    const resize = new EventTarget();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe() { resize.addEventListener('resize', this.callback); }
      unobserve() {}
      disconnect() { resize.removeEventListener('resize', this.callback); }
    });
    try {
      render(() => <Dashboard {...defaultProps} sessions={sessions()} workspaceMode={{ value: mode, onSelect: () => {} }} />);
      const list = screen.getByTestId('dashboard-session-list');
      let viewport = 368;
      let content = 100;
      Object.defineProperties(list, {
        clientHeight: { get: () => viewport },
        scrollHeight: { get: () => Math.max(viewport, content) },
      });
      const settle = async (overflow: boolean) => {
        resize.dispatchEvent(new Event('resize'));
        await waitFor(() => {
          expect(screen.getByTestId('dashboard-session-list')).toBe(list);
          expect(screen.queryByText('Scroll to see more')).not.toBeInTheDocument();
          if (overflow) {
            expect(screen.getByRole('region', { name: 'Recent Sessions' })).toBe(list);
            expect(list.tabIndex).toBe(0);
          } else {
            expect(list.tabIndex).toBeLessThan(0);
          }
        });
      };
      await settle(false);
      setSessions(rows.slice(0, 3));
      content = 316;
      await settle(false);
      content = 400; // wrapped metrics can overflow with just three cards
      await settle(true);
      content = 316;
      await settle(false);
      setSessions(rows.slice(0, 4));
      content = 424;
      await settle(true);
      viewport = 424;
      await settle(false);
      viewport = 368;
      await settle(true);
      setSessions([{ ...rows[0]!, cardMisses: 3 }, ...rows.slice(1, 4)]);
      content = 316;
      await settle(false);
      expect(screen.queryByTestId('session-card-row-0')).not.toBeInTheDocument();
      setSessions(rows);
      content = 1288;
      await settle(true);
      list.focus();
      expect(list).toHaveFocus();
      expect(fireEvent.keyDown(list, { key: 'End', cancelable: true })).toBe(true);
      expect(fireEvent.wheel(list, { deltaY: 400, cancelable: true })).toBe(true);
      list.scrollTop = content - viewport;
      fireEvent.scroll(list);
      const last = within(list).getByTestId('select-row-11');
      last.focus();
      expect(last).toHaveFocus();
      fireEvent.click(last, { detail: 0 });
      expect(defaultProps.onOpenSessionById).toHaveBeenCalledWith('row-11');
      for (const narrow of ['tablet', 'mobile'] as const) {
        viewportMock.setViewport?.(narrow);
        viewport = content;
        await settle(false);
        expect(last).toBeVisible();
      }
      setSessions([]);
      await waitFor(() => expect(list).not.toBeInTheDocument());
      expect(screen.queryByText('Recent Sessions')).not.toBeInTheDocument();
    } finally { cleanup(); vi.unstubAllGlobals(); }
  });

  it.each(['desktop', 'mobile'] as const)('REQ-ENTERPRISE-019: rechecks download policy only on visible Storage entry on %s', viewport => {
    viewportMock.setViewport?.(viewport);
    connectedGithub();
    const [mode, setMode] = createSignal<'chat' | 'terminal'>('chat');
    const policyEntries: string[] = [];
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: mode(), onSelect: setMode }}
      onStorageEntry={async () => { policyEntries.push(mode()); return true; }} />);
    expect(policyEntries).toEqual([]);
    setMode('terminal');
    flush();
    if (viewport === 'mobile') {
      expect(policyEntries).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Show storage' }));
    }
    expect(policyEntries).toEqual(['terminal']);
    setMode('chat');
    (sessionStore as any)._setR2Ready(false);
    flush();
    (sessionStore as any)._setR2Ready(true);
    flush();
    expect(policyEntries).toEqual(['terminal']);
    setMode('terminal');
    flush();
    const flip = screen.queryByRole('button', { name: 'Show storage' });
    if (flip) fireEvent.click(flip);
    expect(screen.getByRole('heading', { name: 'Storage Browser' })).toBeVisible();
    expect(policyEntries).toEqual(['terminal', 'terminal']);
  });

  it('REQ-STOR-015 AC6: returns from a dashboard file preview to the mounted Storage browser', async () => {
    render(() => <Dashboard {...defaultProps} />);
    const browser = screen.getByTestId('storage-browser');
    (storageStore as typeof storageStore & { _setPreviewFile(value: { key: string }): void })._setPreviewFile({ key: 'example.txt' });
    try {
      expect(await screen.findByTestId('file-preview')).toBeVisible();
      expect(browser).not.toBeVisible();
      fireEvent.click(screen.getByTestId('fp-back'));
      expect(browser).toBeVisible();
      expect(screen.queryByTestId('file-preview')).not.toBeInTheDocument();
    } finally { storageStore.closePreview(); }
  });

  it('REQ-GITHUB-002 AC5: flips one GitHub/storage face at a time on mobile', async () => {
    viewportMock.setViewport?.('mobile');
    connectedGithub();
    render(() => <Dashboard {...defaultProps} />);
    const browsers = within(screen.getByTestId('dashboard-panel-right'));
    const expectGithub = () => {
      expect(browsers.getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
      expect(browsers.getByRole('button', { name: 'Show storage' })).toBeVisible();
      expect(browsers.queryByRole('heading', { name: 'Storage Browser' })).not.toBeInTheDocument();
      expect(browsers.queryByRole('button', { name: 'Show GitHub' })).not.toBeInTheDocument();
    };
    expectGithub();
    const repos = browsers.getByRole('region', { name: 'Repositories' });
    Object.defineProperties(repos, { clientHeight: { value: 264 }, scrollHeight: { value: 800 } });
    repos.scrollTop = 132;
    fireEvent.scroll(repos);
    fireEvent.click(browsers.getByRole('button', { name: 'Show storage' }));
    expect(browsers.queryByRole('region', { name: 'Repositories' })).not.toBeInTheDocument();
    expect(browsers.queryByRole('button', { name: 'Show storage' })).not.toBeInTheDocument();
    expect(browsers.getByRole('heading', { name: 'Storage Browser' })).toBeVisible();
    const back = browsers.getByRole('button', { name: 'Show GitHub' });
    await waitFor(() => expect(back).toHaveFocus());
    fireEvent.click(back);
    expectGithub();
    expect(browsers.getByRole('region', { name: 'Repositories' }).scrollTop).toBe(132);
  });

  it.each(['mobile', 'tablet', 'desktop'] as const)('REQ-GITHUB-010: forces the storage face active when GitHub is disabled so the empty GitHub panel cannot cover R2', viewport => {
    viewportMock.setViewport?.(viewport);
    const [mode, setMode] = createSignal<'terminal' | 'chat'>('terminal');
    render(() => <Dashboard {...defaultProps} sessions={[]} workspaceMode={{ value: mode(), onSelect: setMode }} />);
    expect(screen.getByRole('heading', { name: 'Storage Browser' })).toBeVisible();
    expect(screen.getByTestId('storage-browser')).toBeVisible();
    for (const value of ['terminal', 'chat'] as const) {
      setMode(value);
      flush();
      expect(screen.getByTestId('stat-cards')).toBeVisible();
      expect(screen.queryByRole('region', { name: 'GitHub Latest' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('github-panel')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /show github|show storage|connect github/i })).not.toBeInTheDocument();
    }
  });

  it('REQ-GITHUB-010: defaults to the GitHub face and offers the storage back-button when GitHub is enabled', () => {
    viewportMock.setViewport?.('mobile');
    githubFixture._setEnabled(true);
    render(() => <Dashboard {...defaultProps} />);
    const browsers = within(screen.getByTestId('dashboard-panel-right'));
    expect(browsers.getByRole('button', { name: 'NOT CONNECTED CONNECT GITHUB' })).toBeVisible();
    fireEvent.click(browsers.getByRole('button', { name: 'Show storage' }));
    expect(browsers.getByRole('button', { name: 'Show GitHub' })).toBeEnabled();
    expect(browsers.getByTestId('files-panel-title')).toHaveTextContent('Storage Browser');
    expect(browsers.getByTestId('files-panel-header')).toBeVisible();
  });

  it('REQ-GITHUB-007: renders the GitHub face as the default for a standard (non-advanced, non-enterprise) session whenever GitHub is enabled — no session-tier gate', () => {
    githubFixture._setEnabled(true);
    (sessionStore as any)._setSessionMode('standard'); // not advanced, not enterprise
    render(() => <Dashboard {...defaultProps} />);

    const right = screen.getByTestId('dashboard-panel-right');
    // The GitHub face is rendered and leads — the advanced/enterprise gate is gone,
    // so a plain enabled session still gets the GitHub browser (connect card included).
    expect(within(right).getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(screen.queryByTestId('storage-flip-btn')).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-007: shows the GitHub face for an enterprise session regardless of session mode', () => {
    githubFixture._setEnabled(true);
    (sessionStore as any)._setSessionMode('standard');
    (sessionStore as any)._setEnterpriseMode(true);
    render(() => <Dashboard {...defaultProps} />);

    const right = screen.getByTestId('dashboard-panel-right');
    expect(within(right).getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
  });

  it('REQ-GITHUB-010: switches on the first mobile tap without a browser-generated click', async () => {
    viewportMock.setViewport?.('mobile');
    connectedGithub();
    render(() => <Dashboard {...defaultProps} />);
    const browsers = within(screen.getByTestId('dashboard-panel-right'));
    const point = { identifier: 1, clientX: 24, clientY: 22 };
    for (const [from, to] of [['Show storage', 'Show GitHub'], ['Show GitHub', 'Show storage']]) {
      const button = browsers.getByRole('button', { name: from });
      const icon = button.querySelector('svg') ?? button;
      fireEvent.touchStart(icon, { touches: [point] });
      expect(fireEvent.touchEnd(icon, { cancelable: true, touches: [], changedTouches: [point] })).toBe(false);
      await waitFor(() => expect(browsers.getByRole('button', { name: to })).toHaveFocus());
      expect(browsers.queryByRole('button', { name: from })).not.toBeInTheDocument();
    }
  });

  it('REQ-GITHUB-010: leaves scrolling and cancelled touches on the flip control alone', () => {
    viewportMock.setViewport?.('mobile');
    connectedGithub();
    render(() => <Dashboard {...defaultProps} />);
    const button = screen.getByRole('button', { name: 'Show storage' });
    const point = { identifier: 1, clientX: 24, clientY: 22 };
    fireEvent.touchStart(button, { touches: [point] });
    expect(fireEvent.touchMove(button, { touches: [{ ...point, clientY: 80 }] })).toBe(true);
    expect(fireEvent.touchEnd(button, { cancelable: true, touches: [], changedTouches: [point] })).toBe(true);
    fireEvent.touchStart(button, { touches: [point] });
    fireEvent.touchCancel(button);
    expect(fireEvent.touchEnd(button, { cancelable: true, touches: [], changedTouches: [point] })).toBe(true);
    expect(button).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show GitHub' })).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-010: flips GitHub <-> storage when enabled and the flip controls are used', async () => {
    viewportMock.setViewport?.('mobile');
    githubFixture._setEnabled(true);
    render(() => <Dashboard {...defaultProps} />);

    const right = screen.getByTestId('dashboard-panel-right');
    const showStorage = screen.getByTestId('github-flip-btn');
    showStorage.focus();
    fireEvent.click(showStorage, { detail: 0 });
    expect(within(right).getByRole('heading', { name: 'Storage Browser' })).toBeVisible();
    const showGitHub = screen.getByTestId('storage-flip-btn');
    await waitFor(() => expect(showGitHub).toHaveFocus());
    fireEvent.click(showGitHub, { detail: 0 });
    expect(within(right).getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    await waitFor(() => expect(showStorage).toHaveFocus());
  });

  it.each(['desktop', 'tablet'] as const)('REQ-GITHUB-010: keeps both Code browsers without flip controls on %s', viewport => {
    viewportMock.setViewport?.(viewport);
    githubFixture._setEnabled(true);
    render(() => <Dashboard {...defaultProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const browsers = within(screen.getByTestId('dashboard-panel-right'));
    expect(browsers.getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(browsers.getByRole('heading', { name: 'Storage Browser' })).toBeVisible();
    expect(browsers.getByTestId('storage-browser')).toBeVisible();
    expect(screen.queryByTestId('github-flip-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('storage-flip-btn')).not.toBeInTheDocument();
  });

  // === Expansion Tests ===

  it('adds dashboard-floating-panel--expanded class when viewState is expanding', () => {
    render(() => <Dashboard {...defaultProps} viewState="expanding" />);

    const panel = screen.getByTestId('dashboard-floating-panel');
    expect(panel.classList.contains('dashboard-panel--expanded')).toBe(true);
  });

  it('does NOT have --expanded class when viewState is dashboard', () => {
    render(() => <Dashboard {...defaultProps} viewState="dashboard" />);

    const panel = screen.getByTestId('dashboard-floating-panel');
    expect(panel.classList.contains('dashboard-panel--expanded')).toBe(false);
  });

  it('starts with --expanded class when viewState is collapsing, removes on next frame', async () => {
    render(() => <Dashboard {...defaultProps} viewState="collapsing" />);

    const panel = screen.getByTestId('dashboard-floating-panel');
    // Immediately after render, --expanded should be present (collapsing starts from expanded state)
    expect(panel.classList.contains('dashboard-panel--expanded')).toBe(true);

    // Wait for the double-rAF to fire and remove the class
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    expect(panel.classList.contains('dashboard-panel--expanded')).toBe(false);
  });

  // === Interaction Tests ===

  it('REQ-SESSION-016 AC5: Dashboard mount sends the browser timezone and stays usable after rejection', async () => {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    const timezone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ ...resolved, timeZone: 'Europe/Zurich' });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const updates: unknown[] = [];
    const created: unknown[][] = [];
    vi.mocked(sessionStore.updatePreferences).mockImplementationOnce(async prefs => {
      updates.push(prefs);
      throw new Error('Preference service unavailable');
    });
    try {
      render(() => <Dashboard {...defaultProps} onCreateSession={(...args) => { created.push(args); }} />);
      await waitFor(() => expect(updates).toEqual([{ userTimezone: 'Europe/Zurich' }]));
      // Let the actual best-effort helper handle the rejection, then exercise a real dashboard action.
      await Promise.resolve();
      fireEvent.click(screen.getByTestId('dashboard-new-session'));
      expect(screen.getByTestId('create-session-dialog').getAttribute('data-open')).toBe('true');
      fireEvent.click(screen.getByTestId('csd-select-agent'));
      expect(created).toEqual([['claude-code', undefined]]);
      expect(screen.getByTestId('dashboard-new-session')).toBeDefined();
    } finally {
      timezone.mockRestore();
      warning.mockRestore();
    }
  });

  it('REQ-ENTERPRISE-304: New Session opens the creation dialog when storage is ready and not migrating', () => {
    render(() => <Dashboard {...defaultProps} userName={undefined} />);

    expect(screen.queryByRole('button', { name: 'Retry migration' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create new session' }));

    const dialog = screen.getByTestId('create-session-dialog');
    expect(dialog).toHaveAttribute('data-open', 'true');
  });

  it('calls onCreateSession when agent is selected from dialog', () => {
    const onCreateSession = vi.fn();
    render(() => <Dashboard {...defaultProps} onCreateSession={onCreateSession} />);

    fireEvent.click(screen.getByTestId('dashboard-new-session'));
    fireEvent.click(screen.getByTestId('csd-select-agent'));

    expect(onCreateSession).toHaveBeenCalledWith('claude-code', undefined);
  });

  it('calls onOpenSessionById when session card selected', () => {
    const onOpenSessionById = vi.fn();
    render(() => <Dashboard {...defaultProps} onOpenSessionById={onOpenSessionById} />);

    fireEvent.click(screen.getByTestId('select-sess1'));

    expect(onOpenSessionById).toHaveBeenCalledWith('sess1');
  });

  it('calls onSettingsClick when settings button clicked', () => {
    const onSettingsClick = vi.fn();
    render(() => <Dashboard {...defaultProps} onSettingsClick={onSettingsClick} />);

    fireEvent.click(screen.getByTestId('dashboard-settings-button'));

    expect(onSettingsClick).toHaveBeenCalledTimes(1);
  });

  it('REQ-SETUP-034: shows the configured title and only an uploaded Dashboard icon', async () => {
    render(() => <Dashboard {...defaultProps} />);
    const logo = document.querySelector('.header-logo')!;
    expect(logo.querySelector('img,svg')).toBeNull();
    try {
      applyBranding({ allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0, uiScale: 90, fontFamily: '', title: 'Studio', accentColor: '', iconVersion: 'a'.repeat(64) });
      await waitFor(() => expect(logo).toHaveTextContent('Studio'));
      expect(logo.querySelector('img')).toHaveAttribute('src', '/api/branding/icon/' + 'a'.repeat(64));
    } finally {
      applyBranding({ allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0, uiScale: 90, fontFamily: '', title: '', accentColor: '', iconVersion: '' });
    }
    await waitFor(() => expect(logo).toHaveTextContent('CODEFLARE'));
    expect(logo.querySelector('img,svg')).toBeNull();
  });

  it('logout dropdown item redirects to /auth/logout', () => {
    const originalLocation = window.location;
    const mockLocation = { ...originalLocation, href: '', origin: 'https://codeflare.example.com' };
    Object.defineProperty(window, 'location', { value: mockLocation, writable: true });

    render(() => <Dashboard {...defaultProps} />);
    fireEvent.click(screen.getByTestId('header-user-menu'));
    fireEvent.click(screen.getByTestId('header-user-dropdown-logout'));

    expect(mockLocation.href).toBe('/auth/logout');

    Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
  });

  // === Session Limit Tests ===

  it('REQ-SUB-013 AC3 / REQ-SUB-019: shows limit feedback without opening the create dialog', () => {
    (sessionStore as any)._setTestLimit(true, 3);
    render(() => <Dashboard {...defaultProps} />);

    fireEvent.click(screen.getByTestId('dashboard-new-session'));

    const popup = screen.getByTestId('session-limit-popup');
    expect(popup.getAttribute('data-open')).toBe('true');

    const dialog = screen.getByTestId('create-session-dialog');
    expect(dialog.getAttribute('data-open')).toBe('false');

    // Reset
    (sessionStore as any)._setTestLimit(false);
  });

  it('shows CreateSessionDialog when under limit', () => {
    (sessionStore as any)._setTestLimit(false, 3);
    render(() => <Dashboard {...defaultProps} />);

    fireEvent.click(screen.getByTestId('dashboard-new-session'));

    const dialog = screen.getByTestId('create-session-dialog');
    expect(dialog.getAttribute('data-open')).toBe('true');

    const popup = screen.getByTestId('session-limit-popup');
    expect(popup.getAttribute('data-open')).toBe('false');
  });

  it('applies limited CSS class when at session limit', () => {
    (sessionStore as any)._setTestLimit(true, 3);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn.classList.contains('dashboard-new-session-btn--limited')).toBe(true);

    // Reset
    (sessionStore as any)._setTestLimit(false);
  });

  // === R2 Readiness Tests ===

  it('should disable New Session button when r2Ready is false', () => {
    (sessionStore as any)._setR2Ready(false);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).toBeDisabled();

    // Reset
    (sessionStore as any)._setR2Ready(true);
  });

  it('should enable New Session button when r2Ready is true', () => {
    (sessionStore as any)._setR2Ready(true);
    (sessionStore as any)._setTestLimit(false);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).not.toBeDisabled();
  });

  it('should show storage skeleton when r2Ready is false', () => {
    (sessionStore as any)._setR2Ready(false);
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.getByTestId('storage-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('storage-browser')).not.toBeInTheDocument();

    // Reset
    (sessionStore as any)._setR2Ready(true);
  });

  it('should show StorageBrowser when r2Ready is true', () => {
    (sessionStore as any)._setR2Ready(true);
    render(() => <Dashboard {...defaultProps} />);

    expect(screen.getByTestId('storage-browser')).toBeInTheDocument();
    expect(screen.queryByTestId('storage-skeleton')).not.toBeInTheDocument();
  });

  // REQ-AGENT-049: preseed upgrade UI lockdown
  it('should disable new session button and show Updating during preseed upgrade', () => {
    (sessionStore as any)._setPreseedUpgrading(true);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).toBeDisabled();
    expect(btn.textContent).toBe('Updating');
    expect(btn).toHaveAttribute('data-seed-update');
    expect(btn).toHaveAttribute('aria-label', 'Updating session environment');

    cleanup();
    (sessionStore as any)._setPreseedUpgrading(false);
  });

  it('should show normal button text when preseed upgrade is not running', () => {
    (sessionStore as any)._setPreseedUpgrading(false);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).toHaveTextContent('New Session');
    expect(btn).toHaveAccessibleName('Create new session');
    expect(btn).not.toHaveAttribute('data-seed-update');

    cleanup();
  });

  it('disables New Session while a managed release is update_pending', () => {
    (sessionStore as any)._setManagedReleaseStatus('update_pending');
    render(() => <Dashboard {...defaultProps} />);

    const button = screen.getByTestId('dashboard-new-session');
    expect(button).toBeDisabled();
    expect(button.textContent).toBe('Update pending');
    expect(button).toHaveAttribute('data-seed-update');
    expect(button).toHaveAttribute('aria-label', 'Session environment update pending until session stops');
  });

  it.each([null, 'runtime_incompatible'] as const)('REQ-STOR-023 AC5 / REQ-AGENT-175: preserves the existing pending state without a separate recovery panel (%s)', (reason) => {
    (sessionStore as any)._setManagedReleaseStatus('update_pending');
    (sessionStore as { managedReleaseBlockedReason: 'runtime_incompatible' | null }).managedReleaseBlockedReason = reason;
    render(() => <Dashboard {...defaultProps} sessions={[]} />);

    const button = screen.getByTestId('dashboard-new-session');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Update pending');
    expect(button).toHaveAttribute('aria-label', 'Session environment update pending until session stops');
    expect(screen.queryByText('Update blocked')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check update status' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Stop any sessions/)).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.getByTestId('create-session-dialog')).toHaveAttribute('data-open', 'false');
  });

  it('REQ-AGENT-175: the existing pending control advances through managed updating to ready', async () => {
    (sessionStore as any)._setManagedReleaseStatus('update_pending');
    render(() => <Dashboard {...defaultProps} sessions={[]} />);
    expect(screen.getByTestId('dashboard-new-session')).toBeDisabled();
    expect(screen.getByTestId('dashboard-new-session')).toHaveTextContent('Update pending');

    (sessionStore as any)._setManagedReleaseStatus('upgrading');
    await waitFor(() => expect(screen.getByTestId('dashboard-new-session')).toHaveTextContent('Upgrading'));
    expect(screen.getByTestId('dashboard-new-session')).toBeDisabled();

    const launch = screen.getByTestId('dashboard-new-session');
    (sessionStore as any)._setPreseedUpgrading(true);
    flush();
    for (const phase of ['writing', 'finalizing']) {
      (sessionStore as any)._setManagedReleaseProgress({ phase, completed: 10, total: 10 });
      (sessionStore as any)._setPreseedUpgrading(false);
      await waitFor(() => expect(launch).toHaveTextContent(phase === 'writing' ? 'UPGRADING 10/10' : 'Finalizing'));
      expect(launch).toBeDisabled();
      expect(launch).toHaveAttribute('data-seed-update');
      launch.click();
      expect(screen.getByTestId('create-session-dialog')).toHaveAttribute('data-open', 'false');
    }
    (sessionStore as any)._setR2Ready(false);
    (sessionStore as any)._setManagedReleaseStatus('current');
    await waitFor(() => expect(launch).not.toHaveAttribute('data-seed-update'));
    expect(launch).toBeDisabled();
    (sessionStore as any)._setR2Ready(true);
    await waitFor(() => expect(screen.getByTestId('dashboard-new-session')).toBeEnabled());
    expect(screen.getByTestId('dashboard-new-session')).toHaveTextContent('New Session');
    expect(screen.getByTestId('dashboard-new-session')).toHaveAccessibleName('Create new session');
    expect(screen.getByTestId('create-session-dialog')).toHaveAttribute('data-open', 'false');
  });

  it('REQ-AGENT-049: offers an actionable Retry upgrade after failure without creating a session or full Recreate', () => {
    upgradeRecovery.preseedUpgradeFailed = true;
    (sessionStore as any)._setPreseedUpgrading(false);
    (sessionStore as any)._setManagedReleaseStatus('upgrading');
    (sessionStore as any)._setManagedReleaseProgress({ phase: 'finalizing', completed: 61, total: 61 });
    render(() => <Dashboard {...defaultProps} sessions={[]} />);

    const retry = screen.getByRole('button', { name: /retry upgrade/i });
    expect(retry).toBeEnabled();
    expect(retry).toHaveTextContent('Retry upgrade');
    fireEvent.click(retry);

    expect(upgradeRecovery.retryPreseedUpgrade).toHaveBeenCalledTimes(1);
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('create-session-dialog')).toHaveAttribute('data-open', 'false');
    expect(storageApi.recreateAgentConfigs).not.toHaveBeenCalled();
    expect(screen.getByTestId('storage-browser')).toBeInTheDocument();
  });

  it('REQ-AGENT-213: recovery backup uses the existing full Recreate operation without retry or session creation', async () => {
    upgradeRecovery.preseedUpgradeFailed = true;
    vi.mocked(storageApi.recreateAgentConfigs).mockResolvedValue({ success: true, bucketCreated: false, written: ['file'], skipped: [], deleted: ['old-file'] });
    render(() => <Dashboard {...defaultProps} sessions={[]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Recreate Agent Skills & Rules' }));

    await waitFor(() => expect(storageApi.recreateAgentConfigs).toHaveBeenCalledTimes(1));
    expect(sessionStore.runPreseedUpdate).toHaveBeenCalledWith(storageApi.recreateAgentConfigs);
    expect(await screen.findByText('Recreated 1 agent config file(s). Removed 1 file(s) from previous mode.')).toHaveRole('status');
    expect(upgradeRecovery.retryPreseedUpgrade).not.toHaveBeenCalled();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
  });

  it('REQ-AGENT-213: recovery hides during an update and returns after settlement', async () => {
    upgradeRecovery.preseedUpgradeFailed = true;
    let finish!: () => void;
    vi.mocked(storageApi.recreateAgentConfigs).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, bucketCreated: false, written: [], skipped: [], deleted: [] });
    }));
    render(() => <Dashboard {...defaultProps} sessions={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Recreate Agent Skills & Rules' }));
    // The store's exclusion is covered by its real-store test. Drive its public
    // reactive state here to verify the dashboard's in-flight presentation.
    (sessionStore as any)._setPreseedUpgrading(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Recreate Agent Skills & Rules' })).not.toBeInTheDocument());
    expect(screen.getByTestId('dashboard-new-session')).toBeDisabled();
    finish();
    expect(await screen.findByText('Recreated 0 agent config file(s).')).toHaveRole('status');
    (sessionStore as any)._setPreseedUpgrading(false);
    expect(await screen.findByRole('button', { name: 'Recreate Agent Skills & Rules' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Retry upgrade' })).toBeEnabled();
  });

  it('REQ-AGENT-213: recovery backup exposes Recreate failure and allows another explicit attempt', async () => {
    upgradeRecovery.preseedUpgradeFailed = true;
    vi.mocked(storageApi.recreateAgentConfigs).mockRejectedValueOnce(new Error('Storage unavailable'));
    render(() => <Dashboard {...defaultProps} sessions={[]} />);
    const button = screen.getByRole('button', { name: 'Recreate Agent Skills & Rules' });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Storage unavailable'));
    expect(button).toBeEnabled();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
  });

  it.each(['normal', 'in-flight', 'pending', 'migration'] as const)('REQ-AGENT-213: hides Recreate backup outside Retry upgrade state (%s)', (state) => {
    upgradeRecovery.preseedUpgradeFailed = state !== 'normal';
    (sessionStore as any)._setPreseedUpgrading(state === 'in-flight');
    (sessionStore as any)._setManagedReleaseStatus(state === 'pending' ? 'update_pending' : null);
    (sessionStore as any)._setBucketMigrating(state === 'migration');
    render(() => <Dashboard {...defaultProps} />);
    expect(screen.queryByRole('button', { name: 'Recreate Agent Skills & Rules' })).not.toBeInTheDocument();
  });

  it.each(['in-flight upgrade', 'update_pending'] as const)('REQ-STOR-037: Retry upgrade cannot bypass %s gating', (blockedBy) => {
    upgradeRecovery.preseedUpgradeFailed = true;
    (sessionStore as any)._setPreseedUpgrading(blockedBy === 'in-flight upgrade');
    (sessionStore as any)._setManagedReleaseStatus(blockedBy === 'update_pending' ? 'update_pending' : 'upgrading');
    render(() => <Dashboard {...defaultProps} sessions={[]} />);

    const retry = screen.queryByRole('button', { name: /retry upgrade/i });
    if (retry) expect(retry).toBeDisabled();
    expect(screen.getByTestId('dashboard-new-session')).toBeDisabled();
    if (blockedBy === 'update_pending') {
      expect(screen.getByTestId('dashboard-new-session')).toHaveTextContent('Update pending');
    }
    expect(upgradeRecovery.retryPreseedUpgrade).not.toHaveBeenCalled();
    expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    expect(storageApi.recreateAgentConfigs).not.toHaveBeenCalled();
  });

  it('REQ-STOR-260: whole-button progress keeps the upgrade count through completion', () => {
    (sessionStore as any)._setManagedReleaseStatus('upgrading');
    render(() => <Dashboard {...defaultProps} />);

    const starting = screen.getByTestId('dashboard-new-session');
    expect(starting.textContent).toBe('Upgrading');
    expect(starting).toHaveAttribute('data-seed-update');
    expect(starting.style.getPropertyValue('--upgrade-progress')).toBe('0%');

    cleanup();
    (sessionStore as any)._setManagedReleaseProgress({ phase: 'writing', completed: 25, total: 100 });
    render(() => <Dashboard {...defaultProps} />);

    const button = screen.getByTestId('dashboard-new-session');
    expect(button).toBeDisabled();
    expect(button.textContent).toBe('UPGRADING\n25/100');
    expect(button).toHaveAttribute('aria-label', 'Upgrading managed resources, 25 of 100 complete');
    expect(button).toHaveAttribute('data-seed-update');
    expect(button.style.getPropertyValue('--upgrade-progress')).toBe('25%');
    expect(button.querySelector('[role="progressbar"]')).toBeNull();

    cleanup();
    (sessionStore as any)._setManagedReleaseProgress({ phase: 'writing', completed: 100, total: 100 });
    render(() => <Dashboard {...defaultProps} />);
    const complete = screen.getByTestId('dashboard-new-session');
    expect(complete.textContent).toBe('UPGRADING\n100/100');
    expect(complete.style.getPropertyValue('--upgrade-progress')).toBe('100%');
  });

  it('REQ-AGENT-175 AC6: shows planning and finalizing managed upgrade phases', () => {
    (sessionStore as any)._setManagedReleaseStatus('upgrading');
    (sessionStore as any)._setManagedReleaseProgress({ phase: 'planning', completed: 0, total: 0 });
    render(() => <Dashboard {...defaultProps} />);

    const planning = screen.getByTestId('dashboard-new-session');
    expect(planning.textContent).toBe('Upgrading');
    expect(planning).toHaveAttribute('aria-label', 'Upgrading managed resources');
    expect(planning).toHaveAttribute('data-seed-update');
    expect(planning.style.getPropertyValue('--upgrade-progress')).toBe('0%');

    cleanup();
    (sessionStore as any)._setManagedReleaseProgress({ phase: 'finalizing', completed: 100, total: 100 });
    render(() => <Dashboard {...defaultProps} />);

    const finalizing = screen.getByTestId('dashboard-new-session');
    expect(finalizing.textContent).toBe('Finalizing');
    expect(finalizing).toHaveAttribute('data-seed-update');
    expect(finalizing).toHaveAttribute('aria-label', 'Finalizing managed resources');
  });

  // REQ-ENTERPRISE-021 AC3: Governed Mode migrating-button label
  it('REQ-ENTERPRISE-021 AC3: disables the button and shows "Migrating" when migrating with no percent known yet', () => {
    (sessionStore as any)._setBucketMigrating(true);
    (sessionStore as any)._setBucketMigrationPercent(null);
    render(() => <Dashboard {...defaultProps} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/^Migrating$/);

    cleanup();
    (sessionStore as any)._setBucketMigrating(false);
  });

  it('REQ-ENTERPRISE-304: active migration shows its percent and does not offer Retry migration', () => {
    (sessionStore as any)._setBucketMigrating(true);
    (sessionStore as any)._setBucketMigrationPercent(42);
    render(() => <Dashboard {...defaultProps} userName={undefined} />);

    const btn = screen.getByTestId('dashboard-new-session');
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent('Migrating 42%');
    expect(screen.queryByRole('button', { name: 'Retry migration' })).not.toBeInTheDocument();

    cleanup();
    (sessionStore as any)._setBucketMigrating(false);
    (sessionStore as any)._setBucketMigrationPercent(null);
  });

  const haltedAt = '2026-11-21T14:23:45.678Z';
  const renderMigrationDashboard = () => render(() => <>
    <section ref={el => { noticeOverlay = el; }}><MigrationRetryNotice retry={migrationRetry} /></section>
    <Dashboard {...defaultProps} userName={undefined} />
  </>);

  it.each([false, true])('REQ-ENTERPRISE-304: a halt keeps creation disabled and offers an icon-only retry (bucketMigrating=%s)', (bucketMigrating) => {
    (sessionStore as any)._setBucketMigrating(bucketMigrating);
    upgradeRecovery.preseedUpgradeFailed = true;
    setBucketMigrationHaltedAt(haltedAt);
    renderMigrationDashboard();

    const status = screen.getByTestId('dashboard-new-session');
    expect(status).toHaveTextContent(/^Migration halted$/);
    expect(status).toBeDisabled();
    const retry = screen.getByRole('button', { name: 'Retry migration' });
    expect(retry).toBeEnabled();
    expect(retry).toHaveAccessibleName('Retry migration');
    expect(retry).toHaveAttribute('title', 'Retry migration');
    expect(retry.textContent?.trim()).toBe('');
    expect(retry.querySelector('svg path')).toHaveAttribute('d', mdiReflectHorizontal);
    expect(screen.queryByRole('button', { name: 'Recreate Agent Skills & Rules' })).not.toBeInTheDocument();
  });

  it('REQ-AGENT-213: clearing a halt does not transfer focus to seed recreation', async () => {
    upgradeRecovery.preseedUpgradeFailed = true;
    setBucketMigrationHaltedAt(haltedAt);
    renderMigrationDashboard();

    const retry = screen.getByRole('button', { name: 'Retry migration' });
    retry.focus();
    expect(retry).toHaveFocus();
    setBucketMigrationHaltedAt(null);

    const recreate = await screen.findByRole('button', { name: 'Recreate Agent Skills & Rules' });
    expect(retry).not.toBeInTheDocument();
    expect(recreate).toBeEnabled();
    expect(recreate).not.toHaveFocus();
  });

  it('REQ-ENTERPRISE-304: Retry migration submits the halt timestamp once while pending and does not unlock New Session on success', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    let finish!: (result: { success: true }) => void;
    retryBucketMigration.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderMigrationDashboard();

    const retry = screen.getByRole('button', { name: 'Retry migration' });
    const progress = within(noticeOverlay).getByRole('status');
    expect(progress.textContent).toBe('');
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    expect(retry).toHaveAccessibleName('Retry migration');
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(progress).toHaveTextContent('Retrying migration');
    expect(progress).toBeVisible();
    expect(within(noticeOverlay).queryByRole('button', { name: 'Dismiss migration notification' })).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(retryBucketMigration.mock.calls).toEqual([[haltedAt]]);
    expect(upgradeRecovery.retryPreseedUpgrade).not.toHaveBeenCalled();
    expect(storageApi.recreateAgentConfigs).not.toHaveBeenCalled();
    const status = screen.getByTestId('dashboard-new-session');
    expect(status).toHaveTextContent(/^Migration halted$/);
    expect(status).toBeDisabled();
    expect(screen.getByTestId('create-session-dialog')).toHaveAttribute('data-open', 'false');

    finish({ success: true });
    await waitFor(() => expect(progress).toHaveTextContent('Retry accepted. Waiting for updated migration status.'));
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(retryBucketMigration.mock.calls).toEqual([[haltedAt]]);
    expect(progress).toBeInTheDocument();
    expect(status).toHaveTextContent(/^Migration halted$/);
    expect(status).toBeDisabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    setBucketMigrationHaltedAt('2026-11-21T14:25:00.000Z');
    await waitFor(() => expect(retry).toBeEnabled());
    expect(progress).not.toHaveTextContent('Retry accepted.');
    (sessionStore as any)._setBucketMigrating(true);
    setBucketMigrationHaltedAt(null);
    expect(await screen.findByRole('button', { name: 'Migrating' })).toBeDisabled();
    expect(progress.textContent).toBe('');
  });

  it('REQ-ENTERPRISE-304: pending feedback survives the halt clearing before the retry settles', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    let finish!: (result: { success: true }) => void;
    retryBucketMigration.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderMigrationDashboard();

    const progress = within(noticeOverlay).getByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));
    (sessionStore as any)._setBucketMigrating(true);
    setBucketMigrationHaltedAt(null);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry migration' })).not.toBeInTheDocument());
    expect(progress).toHaveTextContent('Retrying migration');
    expect(screen.getByRole('button', { name: 'Migrating' })).toBeDisabled();

    finish({ success: true });
    await waitFor(() => expect(progress).toHaveTextContent('Storage migration is running.'));
    expect(screen.getByRole('button', { name: 'Migrating' })).toBeDisabled();

    (sessionStore as any)._setBucketMigrating(false);
    await waitFor(() => expect(progress).toHaveTextContent('Storage is ready.'));
    fireEvent.click(within(noticeOverlay).getByRole('button', { name: 'Dismiss migration notification' }));
    expect(progress.textContent).toBe('');
  });

  it('REQ-ENTERPRISE-304: a rejected retry is reported without rendering server markup or lifting the halt', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    retryBucketMigration.mockRejectedValueOnce(new ApiError(
      'Migration retry was rejected. <strong data-retry-error-probe>diagnostic</strong>', 409, 'Conflict',
    ));
    renderMigrationDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));

    expect(await within(noticeOverlay).findByRole('alert')).toHaveTextContent('Migration retry was rejected.');
    expect(document.querySelector('[data-retry-error-probe]')).not.toBeInTheDocument();
    const status = screen.getByTestId('dashboard-new-session');
    expect(status).toHaveTextContent(/^Migration halted$/);
    expect(status).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Retry migration' })).toBeEnabled();
  });

  it.each([
    new TypeError('Failed to fetch'),
    new ApiError('The migration status changed. Refresh the dashboard before retrying.', 409, 'Conflict'),
  ])('REQ-ENTERPRISE-323: reports running instead of retry failure after an updated status (%s)', async (error) => {
    setBucketMigrationHaltedAt(haltedAt);
    retryBucketMigration.mockRejectedValueOnce(error);
    vi.mocked(sessionStore.refreshSessionAncillaryStatus).mockImplementationOnce(async () => {
      (sessionStore as any)._setBucketMigrating(true);
      setBucketMigrationHaltedAt(null);
    });
    renderMigrationDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));

    expect(await within(noticeOverlay).findByText('Storage migration is running.')).toBeVisible();
    expect(within(noticeOverlay).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry migration' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Migrating' })).toBeDisabled();
    expect(retryBucketMigration.mock.calls).toEqual([[haltedAt]]);
  });

  it('REQ-ENTERPRISE-323: a sign-in redirect settles retry without refreshing status or showing a refusal', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    const error = new ApiError('Session expired. Redirecting to sign in.', 401, 'Unauthorized');
    error.authRedirect = true;
    retryBucketMigration.mockRejectedValueOnce(error);
    renderMigrationDashboard();

    const retry = screen.getByRole('button', { name: 'Retry migration' });
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    await waitFor(() => expect(retry).toBeEnabled());
    expect(within(noticeOverlay).getByRole('status').textContent).toBe('');
    expect(within(noticeOverlay).queryByRole('alert')).not.toBeInTheDocument();
    expect(sessionStore.refreshSessionAncillaryStatus).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-304 AC7: shows refusals before refresh and keeps dismissed notices hidden on resumption', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    retryBucketMigration.mockRejectedValueOnce(new ApiError('Stop your running sessions.', 409, 'Conflict'));
    let settleRefresh!: () => void;
    vi.mocked(sessionStore.refreshSessionAncillaryStatus).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { settleRefresh = resolve; });
      (sessionStore as any)._setBucketMigrationPercent(42);
      (sessionStore as any)._setBucketMigrating(true);
      setBucketMigrationHaltedAt(null);
    });
    renderMigrationDashboard();

    const retry = screen.getByRole('button', { name: 'Retry migration' });
    const overlay = within(noticeOverlay);
    fireEvent.click(retry);
    expect(await overlay.findByRole('alert')).toHaveTextContent('Stop your running sessions.');
    expect(retry).toBeEnabled();
    expect(overlay.queryByText('Retrying migration')).not.toBeInTheDocument();

    fireEvent.click(overlay.getByRole('button', { name: 'Dismiss migration notification' }));
    expect(overlay.queryByRole('alert')).not.toBeInTheDocument();
    settleRefresh();

    expect(await screen.findByRole('button', { name: 'Migrating 42%' })).toBeDisabled();
    expect(overlay.queryByRole('alert')).not.toBeInTheDocument();
    expect(overlay.getByRole('status').textContent).toBe('');
  });

  it('REQ-ENTERPRISE-304: a retry refusal belongs only to the halt that was retried', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    retryBucketMigration.mockRejectedValueOnce(new ApiError('Retry refused for the first halt', 409, 'Conflict'));
    renderMigrationDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Retry refused for the first halt');
    setBucketMigrationHaltedAt('2026-11-21T14:25:00.000Z');
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry migration' })).toBeEnabled();
  });

  it('REQ-ENTERPRISE-304: a late refusal stays hidden after a different halt becomes current', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    let refuse!: (error: ApiError) => void;
    retryBucketMigration.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = reject; }));
    renderMigrationDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));
    setBucketMigrationHaltedAt('2026-11-21T14:25:00.000Z');
    flush();
    expect(screen.getByRole('button', { name: 'Retry migration' })).toBeDisabled();
    refuse(new ApiError('Retry refused for the previous halt', 409, 'Conflict'));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry migration' })).toBeEnabled());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('REQ-ENTERPRISE-323: a late retry acknowledgment does not revive feedback after a replacement halt clears', async () => {
    setBucketMigrationHaltedAt(haltedAt);
    let finish!: (result: { success: true }) => void;
    retryBucketMigration.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderMigrationDashboard();

    const progress = within(noticeOverlay).getByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Retry migration' }));
    setBucketMigrationHaltedAt('2026-11-21T14:25:00.000Z');
    flush();
    (sessionStore as any)._setBucketMigrating(true);
    setBucketMigrationHaltedAt(null);
    flush();
    expect(progress).toHaveTextContent('Retrying migration');

    finish({ success: true });
    await waitFor(() => expect(progress).not.toHaveTextContent('Retrying migration'));
    expect(progress.textContent).toBe('');
    expect(screen.getByRole('button', { name: 'Migrating' })).toBeDisabled();
  });

});
