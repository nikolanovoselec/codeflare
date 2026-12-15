import { Component, Show } from 'solid-js';
import { mdiGithub, mdiSync, mdiConnection, mdiMagnify } from '@mdi/js';
import ConnectCard from './ConnectCard';
import Icon from '../Icon';
import IconButton from '../ui/IconButton';
import { githubStore } from '../../stores/github';

interface ConnectedHeaderProps {
  dialogEpoch: number;
  /** REQ-GITHUB-011: when provided, a magnify control renders to the left of Refresh
      and toggles the search bar's visibility. Provided on every breakpoint now — the
      search bar is disclosed on demand on desktop too, not always shown. */
  onToggleSearch?: () => void;
  /** Reflects the search bar's open state on the magnify toggle. */
  searchOpen?: boolean;
}

// Shows the connected login (linking out to the user's GitHub page), a Refresh
// control that reloads the repo list, and a plug for configured corporate
// sign-in or direct disconnect when corporate sign-in is not configured.
const ConnectedHeader: Component<ConnectedHeaderProps> = (props) => {
  return (
    <div class="github-connected-header" data-testid="github-connected-header">
      <Show
        when={githubStore.login}
        fallback={
          <span class="github-connected-login" data-testid="github-connected-login">
            Connected
          </span>
        }
      >
        {(login) => (
          <a
            class="github-connected-login"
            data-testid="github-connected-login"
            href={`https://github.com/${encodeURIComponent(login())}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon path={mdiGithub} size={16} aria-hidden="true" />
            {login()}
          </a>
        )}
      </Show>
      <div class="github-connected-actions">
        <Show when={props.onToggleSearch}>
          <IconButton
            icon={mdiMagnify}
            label="Search repositories"
            active={props.searchOpen}
            onClick={() => props.onToggleSearch!()}
            testId="github-search-toggle-btn"
          />
        </Show>
        <IconButton
          icon={mdiSync}
          label="Refresh repositories"
          onClick={() => void githubStore.loadRepos()}
          disabled={githubStore.loading}
          spinning={githubStore.loading}
          testId="github-refresh-btn"
        />
        <Show when={githubStore.status?.signInUrl} fallback={
          <IconButton
            icon={mdiConnection}
            label="Disconnect GitHub"
            onClick={() => void githubStore.disconnect()}
            testId="github-disconnect-btn"
          />
        }><ConnectCard connected dialogEpoch={props.dialogEpoch} /></Show>
      </div>
    </div>
  );
};

export default ConnectedHeader;
