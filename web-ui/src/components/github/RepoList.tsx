import { Component, For, Show } from 'solid-js';
import { githubStore } from '../../stores/github';
import RepoRow from './RepoRow';
import ConnectCard from './ConnectCard';

const RepoList: Component<{ vibeOnly?: boolean }> = (props) => {
  const blockingError = () => githubStore.error && !githubStore.continuationFailed;
  return (
    <div class="github-repo-list" data-testid="github-repo-list">
      <Show when={githubStore.loading}>
        <div class="github-loading" data-testid="github-loading">
          <div class="github-loading-spinner" />
          <span>Loading repositories...</span>
        </div>
      </Show>

      <Show when={!githubStore.loading && blockingError()}>
        <div class="github-error" data-testid="github-error">
          <Show when={githubStore.repoErrorCode === 'GITHUB_CREDENTIAL_REJECTED' || githubStore.repoErrorCode === 'NOT_CONNECTED'} fallback={
            <>
              <p role="status">Couldn’t load repositories. Try again in a moment.</p>
              <button type="button" class="github-retry-btn" data-testid="github-retry-btn"
                onClick={() => void githubStore.loadRepos()}>Retry loading repositories</button>
            </>
          }>
            <p role="status">{githubStore.repoErrorCode === 'NOT_CONNECTED'
              ? 'Connect GitHub to load your repositories.'
              : 'GitHub rejected your connection. Reconnect to load your repositories.'}</p>
            <ConnectCard reconnect={githubStore.repoErrorCode !== 'NOT_CONNECTED'} />
          </Show>
        </div>
      </Show>

      <Show when={!githubStore.loading && !blockingError() && githubStore.repos.length === 0}>
        <div class="github-empty" data-testid="github-empty" data-empty-state="no-repositories">
          You currently have no repositories, start a session and create one.
        </div>
      </Show>

      <Show when={!githubStore.loading && !blockingError() && githubStore.repos.length > 0 && githubStore.filteredRepos.length === 0}>
        <div class="github-empty" data-testid="github-empty" data-empty-state="no-search-results">
          No repositories found.
        </div>
      </Show>

      <Show when={!githubStore.loading && !blockingError() && githubStore.filteredRepos.length > 0}>
        <div class="github-repo-rows" data-testid="github-repo-rows" role="region" aria-label="Repositories" tabIndex={0}
          onScroll={({ currentTarget: list }) => {
            if (list.clientHeight > 0 && list.scrollTop > 0 && list.scrollHeight - list.clientHeight - list.scrollTop <= 52) {
              void githubStore.loadMore();
            }
          }}>
          <For each={githubStore.filteredRepos}>
            {(repo) => <RepoRow repo={repo} vibeOnly={props.vibeOnly} />}
          </For>
        </div>
      </Show>

      <Show when={githubStore.loadingMore}>
        <div class="github-pagination-status" role="status">Loading more repositories…</div>
      </Show>
      <Show when={githubStore.continuationFailed}>
        <div class="github-pagination-status">
          <p role="status">Couldn’t load more repositories.</p>
          <button type="button" class="github-retry-btn" onClick={() => void githubStore.loadMore({ retry: true })}>
            Retry loading more repositories
          </button>
        </div>
      </Show>
    </div>
  );
};

export default RepoList;
