import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/fetch-helper';
import { getGithubOwnedRepoCounts, getGithubRepos, getGithubStatus } from '../../api/github';
import type { GithubRepo } from '../../api/github';
import { _resetForTests, getCachedOwnedRepoCounts, githubStore, refreshOwnedRepoCounts } from '../../stores/github';

vi.mock('../../api/github', () => ({ getGithubOwnedRepoCounts: vi.fn(), getGithubRepos: vi.fn(), getGithubStatus: vi.fn(), disconnectGithub: vi.fn() }));

const repo = (full_name: string): GithubRepo => ({
  full_name, name: full_name.split('/')[1], owner: full_name.split('/')[0],
  private: false, visibility: 'public', default_branch: 'main', updated_at: '2026-11-20T12:00:00Z',
});

const repos = vi.mocked(getGithubRepos);
const status = vi.mocked(getGithubStatus);

describe('Dashboard GitHub listing freshness', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    _resetForTests();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    status.mockResolvedValue({ enabled: true, connected: true, login: 'owner', source: 'oauth' });
  });
  afterEach(() => vi.useRealTimers());

  it('REQ-GITHUB-002: validates optional GitHub size without losing legacy or malformed-size rows', async () => {
    const api = await vi.importActual<typeof import('../../api/github')>('../../api/github');
    repos.mockImplementation(api.getGithubRepos);
    const requests: Array<[string, RequestCredentials | undefined]> = [];
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      requests.push([String(input), init?.credentials]);
      if (String(input) === '/api/github/repos?page=1') return Response.json({
        page: 1, hasMore: true, repos: [{ ...repo('team/first'), size: 1537 }, repo('team/legacy')],
      });
      return Response.json({ page: 2, hasMore: false, repos: [0, -1, null, '13', 2.5, false, Number.MAX_SAFE_INTEGER + 1]
        .map((size, index) => ({ ...repo(`team/next-${index}`), size })) });
    });
    try {
      await githubStore.loadStatus();
      await githubStore.loadMore();
      expect(githubStore.error).toBeNull();
      expect(githubStore.repos).toEqual([
        { ...repo('team/first'), size: 1537 }, repo('team/legacy'), { ...repo('team/next-0'), size: 0 },
        ...[1, 2, 3, 4, 5, 6].map(index => repo(`team/next-${index}`)),
      ]);
      expect(requests).toEqual([['/api/github/repos?page=1', 'same-origin'], ['/api/github/repos?page=2', 'same-origin']]);
    } finally { transport.mockRestore(); }
  });

  it('REQ-GITHUB-002 AC7: ignores late repository sizes from a previous connection', async () => {
    let deliver!: (page: Awaited<ReturnType<typeof getGithubRepos>>) => void;
    const latePage = new Promise<Awaited<ReturnType<typeof getGithubRepos>>>(resolve => { deliver = resolve; });
    const previous = { ...repo('team/shared'), size: 1234 };
    repos.mockResolvedValueOnce({ repos: [previous], page: 1, hasMore: true }).mockReturnValueOnce(latePage)
      .mockResolvedValueOnce({ repos: [repo('team/shared')], page: 1, hasMore: false });
    await githubStore.loadStatus();
    const append = githubStore.loadMore();
    status.mockResolvedValueOnce({ enabled: true, connected: true, login: 'other', source: 'oauth' });
    await githubStore.loadStatus();
    const privateRepo = { ...repo('owner/private'), size: 987, private: true, visibility: 'private' };
    deliver({ repos: [privateRepo], page: 2, hasMore: false });
    await append;
    expect(githubStore.login).toBe('other');
    expect(githubStore.repos).toEqual([repo('team/shared')]);
    expect(githubStore.page).toBe(1);
  });

  it('REQ-GITHUB-002 AC7: reuses fresh repositories and quietly refreshes stale results without clearing search', async () => {
    let finishRefresh!: (page: Awaited<ReturnType<typeof getGithubRepos>>) => void;
    const pendingPage = new Promise<Awaited<ReturnType<typeof getGithubRepos>>>(resolve => { finishRefresh = resolve; });
    repos.mockResolvedValueOnce({ repos: [repo('owner/original')], page: 1, hasMore: false })
      .mockReturnValueOnce(pendingPage);
    await githubStore.loadStatus();
    githubStore.setSearchQuery('owner/');
    await vi.advanceTimersByTimeAsync(299_999);
    await githubStore.loadStatus();
    expect(githubStore.filteredRepos.map(row => row.full_name)).toEqual(['owner/original']);
    await vi.advanceTimersByTimeAsync(1);
    const refresh = githubStore.loadStatus();
    await Promise.resolve();
    expect(githubStore.filteredRepos.map(row => row.full_name)).toEqual(['owner/original']);
    expect(githubStore.loading).toBe(false);
    finishRefresh({ repos: [repo('owner/original'), repo('owner/new-repo')], page: 1, hasMore: false });
    await refresh;
    expect(githubStore.searchQuery).toBe('owner/');
    expect(githubStore.filteredRepos.map(row => row.full_name)).toEqual(['owner/original', 'owner/new-repo']);
  });

  it('REQ-GITHUB-002 AC7: a failed background refresh leaves rows visible and does not retry on the next return', async () => {
    repos.mockResolvedValueOnce({ repos: [repo('owner/old')], page: 1, hasMore: false })
      .mockRejectedValueOnce(new Error('GitHub unavailable'))
      .mockResolvedValueOnce({ repos: [repo('owner/reloaded')], page: 1, hasMore: false });
    await githubStore.loadStatus();
    await vi.advanceTimersByTimeAsync(300_000);
    await githubStore.loadStatus();
    await githubStore.loadStatus();
    expect(githubStore.error).toBeNull();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/old']);
    await githubStore.loadRepos();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/reloaded']);
  });

  it('keeps confirmed counts through refresh failure but drops them and late results on a connection change', async () => {
    const counts = { private: 8, public: 3, total: 11 };
    const account = { login: 'owner', source: 'oauth' } as const;
    const countsApi = vi.mocked(getGithubOwnedRepoCounts);
    let settle!: (value: { login: string; counts: typeof counts }) => void;
    const late = new Promise<{ login: string; counts: typeof counts }>(resolve => { settle = resolve; });
    countsApi.mockResolvedValueOnce({ login: 'owner', counts })
      .mockRejectedValueOnce(new Error('GitHub unavailable')).mockReturnValueOnce(late);
    repos.mockResolvedValue({ repos: [], page: 1, hasMore: false });
    await githubStore.loadStatus();
    await refreshOwnedRepoCounts(account);
    await refreshOwnedRepoCounts(account);
    expect(getCachedOwnedRepoCounts(account)).toEqual(counts);
    const refreshing = refreshOwnedRepoCounts(account);
    status.mockResolvedValueOnce({ enabled: true, connected: true, login: 'owner', source: 'app' });
    await githubStore.loadStatus();
    settle({ login: 'owner', counts });
    await refreshing;
    expect(getCachedOwnedRepoCounts(account)).toBeUndefined();
    expect(getCachedOwnedRepoCounts({ ...account, source: 'app' })).toBeUndefined();
  });

  it.each(['counts', 'repositories'])('clears cached counts when credential rejection is reported by %s', async endpoint => {
    const account = { login: 'owner', source: 'oauth' } as const;
    const counts = { private: 8, public: 3, total: 11 };
    vi.mocked(getGithubOwnedRepoCounts).mockResolvedValueOnce({ login: 'owner', counts });
    repos.mockResolvedValueOnce({ repos: [], page: 1, hasMore: false });
    await githubStore.loadStatus();
    await refreshOwnedRepoCounts(account);
    expect(getCachedOwnedRepoCounts(account)).toEqual(counts);
    const rejected = Object.assign(new ApiError('GitHub rejected the credential', endpoint === 'counts' ? 409 : 502,
      endpoint === 'counts' ? 'Conflict' : 'Bad Gateway'), { code: 'GITHUB_CREDENTIAL_REJECTED' });
    if (endpoint === 'counts') {
      vi.mocked(getGithubOwnedRepoCounts).mockRejectedValueOnce(rejected);
      await refreshOwnedRepoCounts(account);
    } else {
      repos.mockRejectedValueOnce(rejected);
      await vi.advanceTimersByTimeAsync(300_000);
      await githubStore.loadStatus();
    }
    expect(getCachedOwnedRepoCounts(account)).toBeUndefined();
    expect(githubStore.connected).toBe(true);
  });

  it('surfaces a rejected credential during a quiet refresh after a successful list', async () => {
    repos.mockResolvedValueOnce({ repos: [repo('owner/cached')], page: 1, hasMore: false })
      .mockRejectedValueOnce(Object.assign(new ApiError('GitHub repo list failed', 502, 'Bad Gateway'),
        { code: 'GITHUB_CREDENTIAL_REJECTED' }));
    await githubStore.loadStatus();
    expect(githubStore.repos).toHaveLength(1);
    await githubStore.loadRepos({ silent: true });
    expect(githubStore.repoErrorCode).toBe('GITHUB_CREDENTIAL_REJECTED');
    expect(githubStore.error).toBe('GitHub repo list failed');
    expect(githubStore.canRetryInitialRepos).toBe(false);
    repos.mockResolvedValueOnce({ repos: [repo('owner/should-not-load')], page: 1, hasMore: false });
    await vi.advanceTimersByTimeAsync(300_000);
    await githubStore.loadStatus();
    expect(githubStore.repoErrorCode).toBe('GITHUB_CREDENTIAL_REJECTED');
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/cached']);
  });

  it('does not offer automatic first-page retry for a rejected GitHub credential', async () => {
    repos.mockRejectedValueOnce(Object.assign(new ApiError('GitHub repo list failed', 502, 'Bad Gateway'),
      { code: 'GITHUB_CREDENTIAL_REJECTED' }));
    await githubStore.loadStatus();
    expect(githubStore.connected).toBe(true);
    expect(githubStore.repoErrorCode).toBe('GITHUB_CREDENTIAL_REJECTED');
    expect(githubStore.canRetryInitialRepos).toBe(false);
  });

  it('REQ-GITHUB-332: retries a transient first-page failure to a confirmed empty list', async () => {
    repos.mockRejectedValueOnce(new ApiError('GitHub unavailable', 503, 'Service Unavailable'))
      .mockResolvedValueOnce({ repos: [], page: 1, hasMore: false });
    await githubStore.loadStatus();
    expect(githubStore.canRetryInitialRepos).toBe(true);
    await githubStore.retryInitialRepos();
    expect(githubStore.page).toBe(1);
    expect(githubStore.repos).toEqual([]);
    expect(githubStore.error).toBeNull();
    expect(githubStore.canRetryInitialRepos).toBe(false);
  });

  it('REQ-GITHUB-332: preserves reconnect-required status without retrying the list', async () => {
    repos.mockRejectedValueOnce(Object.assign(new ApiError('GitHub is not connected', 409, 'Conflict'), { code: 'NOT_CONNECTED' }))
      .mockResolvedValueOnce({ repos: [repo('owner/should-not-load')], page: 1, hasMore: false });
    await githubStore.loadStatus();
    await githubStore.retryInitialRepos();
    await vi.advanceTimersByTimeAsync(300_000);
    await githubStore.loadStatus();
    expect(githubStore.repoErrorCode).toBe('NOT_CONNECTED');
    expect(githubStore.repos).toEqual([]);
  });

  it('REQ-GITHUB-332: initial-page retry does not replace loaded pages after a failed continuation', async () => {
    repos.mockResolvedValueOnce({ repos: [repo('owner/first')], page: 1, hasMore: true })
      .mockResolvedValueOnce({ repos: [repo('owner/second')], page: 2, hasMore: true })
      .mockRejectedValueOnce(new Error('GitHub unavailable'))
      .mockResolvedValueOnce({ repos: [repo('owner/replaced')], page: 1, hasMore: false });
    await githubStore.loadStatus();
    await githubStore.loadMore();
    await githubStore.loadMore();
    await githubStore.retryInitialRepos();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/first', 'owner/second']);
    expect(githubStore.error).toBe('GitHub unavailable');
  });

  it('REQ-GITHUB-009: continuation retry cannot fetch under a nonblank search', async () => {
    repos.mockResolvedValueOnce({ repos: [repo('owner/first')], page: 1, hasMore: true })
      .mockRejectedValueOnce(new Error('GitHub unavailable'))
      .mockResolvedValueOnce({ repos: [repo('owner/second')], page: 2, hasMore: false });
    await githubStore.loadStatus();
    await githubStore.loadMore();
    githubStore.setSearchQuery(' first ');
    await githubStore.loadMore({ retry: true });
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/first']);
    expect(githubStore.error).toBe('GitHub unavailable');
    githubStore.setSearchQuery('');
    await githubStore.loadMore({ retry: true });
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/first', 'owner/second']);
    expect(repos.mock.calls.flat()).toEqual([1, 2, 2]);
  });

  it('REQ-GITHUB-002 AC7: preserves loaded pages until manual reload or account change', async () => {
    repos.mockResolvedValueOnce({ repos: [repo('owner/first')], page: 1, hasMore: true })
      .mockResolvedValueOnce({ repos: [repo('owner/second')], page: 2, hasMore: false });
    await githubStore.loadStatus();
    await githubStore.loadMore();
    await vi.advanceTimersByTimeAsync(300_000);
    await githubStore.loadStatus();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/first', 'owner/second']);
    repos.mockResolvedValueOnce({ repos: [repo('owner/reloaded')], page: 1, hasMore: false });
    await githubStore.loadRepos();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['owner/reloaded']);
    status.mockResolvedValueOnce({ enabled: true, connected: true, login: 'other', source: 'oauth' });
    repos.mockResolvedValueOnce({ repos: [repo('other/fresh')], page: 1, hasMore: false });
    await githubStore.loadStatus();
    expect(githubStore.repos.map(row => row.full_name)).toEqual(['other/fresh']);
  });
});
