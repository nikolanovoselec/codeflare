import { createSignal, createStore } from 'solid-js';
import { publishStore, synchronousSetter } from './store-write';
import { ApiError } from '../api/fetch-helper';
import * as githubApi from '../api/github';
import type { GithubStatus, GithubRepo } from '../api/github';
import { DASHBOARD_LIST_FRESHNESS_MS } from '../lib/constants';

interface GithubState {
  // null until the first status load resolves. The panel renders nothing
  // while status is null OR status.enabled is false.
  status: GithubStatus | null;
  statusLoaded: boolean;
  repos: GithubRepo[];
  page: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  continuationFailed: boolean;
  error: string | null;
  repoErrorCode?: string;
  initialRepoFailure: boolean;
  searchQuery: string;
}

const initialState: GithubState = {
  status: null,
  statusLoaded: false,
  repos: [],
  page: 0,
  hasMore: false,
  loading: false,
  loadingMore: false,
  continuationFailed: false,
  error: null,
  repoErrorCode: undefined,
  initialRepoFailure: false,
  searchQuery: '',
};

const [state, writeState] = createStore<GithubState>({ ...initialState });
const setState = synchronousSetter(writeState);
let lastRepoAttemptAt: number | undefined;
let repoGeneration = 0;
let statusGeneration = 0;
let loadingFirstPage = false;

interface CountsAccount {
  login: string;
  source: 'oauth' | 'app';
}
type OwnedCounts = NonNullable<Awaited<ReturnType<typeof githubApi.getGithubOwnedRepoCounts>>['counts']>;
const [ownedCounts, setOwnedCounts] = createSignal<{ key: string; counts: OwnedCounts }>();
let countsGeneration = 0;
const countsKey = (account: CountsAccount) => `${account.source}:${account.login.toLowerCase()}`;

export function getCachedOwnedRepoCounts(account: CountsAccount) {
  const cached = ownedCounts();
  return cached?.key === countsKey(account) ? cached.counts : undefined;
}

export async function refreshOwnedRepoCounts(account: CountsAccount) {
  const generation = ++countsGeneration;
  const key = countsKey(account);
  try {
    const result = await githubApi.getGithubOwnedRepoCounts();
    if (generation === countsGeneration && result.counts && result.login.toLowerCase() === account.login.toLowerCase()) {
      const counts = result.counts;
      publishStore(() => setOwnedCounts({ key, counts }));
    }
  } catch (error) {
    if (generation === countsGeneration && error instanceof ApiError && error.code === 'GITHUB_CREDENTIAL_REJECTED') {
      resetOwnedCounts();
    }
    // Other failures keep the last confirmed data for the same connection.
  }
}

function resetOwnedCounts() {
  countsGeneration++;
  publishStore(() => setOwnedCounts(undefined));
}

function resetRepos() {
  repoGeneration++;
  resetOwnedCounts();
  lastRepoAttemptAt = undefined;
  loadingFirstPage = false;
  setState(s => ({ ...initialState, status: s.status, statusLoaded: s.statusLoaded }));
}

export const githubStore = {
  get status() { return state.status; },
  get statusLoaded() { return state.statusLoaded; },
  get enabled() { return state.status?.enabled === true; },
  get connected() { return state.status?.connected === true; },
  get login() { return state.status?.login; },
  get source() { return state.status?.source; },
  get repos() { return state.repos; },
  get page() { return state.page; },
  get hasMore() { return state.hasMore; },
  get loading() { return state.loading; },
  get loadingMore() { return state.loadingMore; },
  get continuationFailed() { return state.continuationFailed; },
  get error() { return state.error; },
  get repoErrorCode() { return state.repoErrorCode; },
  get canRetryInitialRepos() {
    return state.status?.connected === true && state.initialRepoFailure && state.page === 0 && !state.loading && !loadingFirstPage;
  },
  async retryInitialRepos() {
    if (githubStore.canRetryInitialRepos) await githubStore.loadRepos();
  },
  get searchQuery() { return state.searchQuery; },

  // Client-side filter over the already-loaded repos, by full_name.
  // Mirrors StorageBrowser's searchQuery filter chain.
  get filteredRepos() {
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return state.repos;
    return state.repos.filter((r) => r.full_name.toLowerCase().includes(q));
  },

  setSearchQuery(query: string) {
    setState(s => { s.searchQuery = query; });
  },

  async loadStatus() {
    const generation = ++statusGeneration;
    try {
      const status = await githubApi.getGithubStatus();
      if (generation !== statusGeneration) return;
      publishStore(() => {
        const previous = state.status;
        if (previous?.enabled !== status.enabled || previous?.connected !== status.connected
          || previous?.login !== status.login || previous?.source !== status.source) resetRepos();
        setState(s => { s.status = status; s.statusLoaded = true; });
      });
      if (status.enabled && status.connected && !loadingFirstPage && !state.loadingMore && !state.continuationFailed && state.page <= 1
        && state.repoErrorCode !== 'NOT_CONNECTED' && state.repoErrorCode !== 'GITHUB_CREDENTIAL_REJECTED'
        && (lastRepoAttemptAt === undefined || Date.now() - lastRepoAttemptAt >= DASHBOARD_LIST_FRESHNESS_MS)) {
        await githubStore.loadRepos({ silent: state.page === 1 });
      }
    } catch (err) {
      if (generation !== statusGeneration) return;
      setState(s => {
        s.statusLoaded = true;
        if (s.page === 0) s.error = err instanceof Error ? err.message : String(err);
      });
    }
  },

  // Manual reload starts a new first page immediately, even during a background request.
  async loadRepos({ silent = false } = {}) {
    const generation = ++repoGeneration;
    lastRepoAttemptAt = Date.now();
    loadingFirstPage = true;
    setState(s => {
      s.loading = !silent;
      s.loadingMore = false;
      s.continuationFailed = false;
      s.error = null;
      s.repoErrorCode = undefined;
      s.initialRepoFailure = false;
    });
    try {
      const result = await githubApi.getGithubRepos(1);
      if (generation !== repoGeneration) return;
      setState(s => { s.repos = result.repos; s.page = result.page; s.hasMore = result.hasMore; });
    } catch (err) {
      if (generation !== repoGeneration) return;
      const code = err instanceof ApiError ? err.code : undefined;
      publishStore(() => {
        const reconnectRequired = code === 'NOT_CONNECTED' || code === 'GITHUB_CREDENTIAL_REJECTED';
        if (reconnectRequired) resetOwnedCounts();
        if (reconnectRequired || !silent) {
          setState(s => {
            s.error = err instanceof Error ? err.message : String(err);
            s.repoErrorCode = code;
            s.initialRepoFailure = !silent && !reconnectRequired && s.page === 0
              && (!(err instanceof ApiError) || err.status === 0 || err.status === 429 || err.status >= 500);
          });
        }
      });
    } finally {
      if (generation === repoGeneration) {
        loadingFirstPage = false;
        setState(s => { s.loading = false; });
      }
    }
  },

  // Fetch the next page and append (pagination via hasMore).
  async loadMore({ retry = false } = {}) {
    if (!state.hasMore || !githubStore.connected || state.loadingMore || state.loading || state.searchQuery.trim()
      || (state.error && !(retry && state.continuationFailed))) return;
    // A continuation wins over a quiet page-one refresh.
    const generation = ++repoGeneration;
    loadingFirstPage = false;
    setState((s) => {
      s.loadingMore = true;
      s.continuationFailed = false;
      s.error = null;
      s.repoErrorCode = undefined;
      s.initialRepoFailure = false;
    });
    try {
      const result = await githubApi.getGithubRepos(state.page + 1);
      if (generation !== repoGeneration) return;
      setState((s) => {
        s.repos = [...s.repos, ...result.repos];
        s.page = result.page;
        s.hasMore = result.hasMore;
        s.loadingMore = false;
      });
    } catch (err) {
      if (generation !== repoGeneration) return;
      const code = err instanceof ApiError ? err.code : undefined;
      publishStore(() => {
        const reconnectRequired = code === 'NOT_CONNECTED' || code === 'GITHUB_CREDENTIAL_REJECTED';
        if (reconnectRequired) resetOwnedCounts();
        setState(s => {
          s.error = err instanceof Error ? err.message : String(err);
          s.repoErrorCode = code;
          s.continuationFailed = !reconnectRequired;
          s.loadingMore = false;
        });
      });
    }
  },

  async disconnect() {
    try {
      await githubApi.disconnectGithub();
      statusGeneration++;
      publishStore(() => {
        resetRepos();
        setState(s => { if (s.status) Object.assign(s.status, { connected: false, login: undefined, source: undefined }); });
      });
    } catch (err) {
      setState(s => { s.error = err instanceof Error ? err.message : String(err); });
    }
  },
};

/** @internal test-only */
export function _resetForTests() {
  statusGeneration++;
  resetRepos();
  setState(() => ({ ...initialState }));
}
