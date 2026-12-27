import { Component, type JSX, Show, createEffect, createSignal, on, onMount } from 'solid-js';
import { mdiFlipVertical } from '@mdi/js';
import { githubStore } from '../../stores/github';
import { consumeGithubConnectReturn } from '../../lib/github-connect-return';
import { isTouchDevice, scrollFieldAboveKeyboard } from '../../lib/mobile';
import ConnectCard from './ConnectCard';
import ConnectedHeader from './ConnectedHeader';
import RepoSearch from './RepoSearch';
import RepoList from './RepoList';
import IconButton from '../ui/IconButton';
import '../../styles/github-panel.css';

interface GitHubPanelProps {
  guide?: JSX.Element;
  /** When provided, renders a mobile-only flip control in the header that
      swaps this panel for the R2 storage panel. */
  onFlip?: () => void;
  /** When supplied, the embedding Dashboard owns OAuth callback feedback. */
  connectReturnError?: string | null;
}

// Container for the GitHub panel. Renders nothing when GitHub is not
// enabled (or status has not yet loaded). When connected, composes the
// connected header + search + repo list; otherwise the connect card.
const GitHubPanel: Component<GitHubPanelProps> = (props) => {
  const [returnError, setReturnError] = createSignal<string | null>(null);

  // A hidden face keeps its list, scroll position and search, but its portals
  // live outside that face. Invalidate those anchors without remounting rows.
  const [dialogEpoch, setDialogEpoch] = createSignal(0);
  const dismissDialogs = () => setDialogEpoch(epoch => epoch + 1);
  createEffect(on(() => [githubStore.login, githubStore.source, !!props.onFlip], (current, previous) => {
    if (previous && current.some((value, i) => value !== previous[i])) dismissDialogs();
  }));

  // REQ-GITHUB-011: search disclosure and focus are shared across breakpoints.
  const touch = isTouchDevice();
  const [searchOpen, setSearchOpen] = createSignal(Boolean(githubStore.searchQuery));
  let searchInput: HTMLInputElement | undefined;
  const toggleSearch = () => {
    const next = !searchOpen();
    setSearchOpen(next);
    if (next) {
      // The input mounts synchronously when searchOpen flips; focus it in the same
      // tap handler so iOS Safari opens the on-screen keyboard (it only does so on a
      // synchronous focus() within the user gesture).
      searchInput?.focus();
      // On touch only, scroll it above the on-screen keyboard once it animates in —
      // the panel sits low on mobile, so the keyboard would otherwise cover the field.
      if (touch && searchInput) scrollFieldAboveKeyboard(searchInput);
    } else {
      // Closing clears the filter so a hidden search box never silently narrows the list.
      githubStore.setSearchQuery('');
    }
  };

  onMount(() => {
    if (props.connectReturnError === undefined) setReturnError(consumeGithubConnectReturn());
    // Only load status if it has not already been loaded. The Dashboard now kicks
    // off loadStatus() on its own mount (to break the enabled-gates-the-panel
    // deadlock), so by the time this panel mounts status is already loaded; loading
    // it again would fire a second /status (+ /repos for a connected user) whose
    // failure could clobber the first success and hide the loaded rows behind an
    // error. Standalone use (no prior load) still loads here. (REQ-GITHUB-007)
    if (!githubStore.statusLoaded) void githubStore.loadStatus();
  });

  return (
    <Show when={githubStore.enabled}>
      <div class="dashboard-browser-heading" data-testid="github-panel-header">
        <h2 class="github-panel-title" data-tour="repos" data-testid="github-panel-title">GitHub Browser</h2>
        <Show when={props.onFlip}>
          <IconButton
            icon={mdiFlipVertical}
            label="Show storage"
            onClick={() => { dismissDialogs(); props.onFlip!(); }}
            class="github-flip-btn"
            testId="github-flip-btn"
          />
        </Show>
      </div>
      <section class="github-panel" data-testid="github-panel" aria-label="GitHub Browser">
        {props.guide}
        <Show when={props.connectReturnError === undefined ? returnError() : props.connectReturnError}>{message => (
          <div class="github-return-error" data-testid="github-return-error" role="status" aria-live="polite">
            {message()}
          </div>
        )}</Show>

        <Show
          when={githubStore.connected}
          fallback={<ConnectCard compact dialogEpoch={dialogEpoch()} />}
        >
          <ConnectedHeader
            dialogEpoch={dialogEpoch()}
            onToggleSearch={toggleSearch}
            searchOpen={searchOpen()}
          />
          <Show when={searchOpen()}>
            <RepoSearch inputRef={(el) => (searchInput = el)} />
          </Show>
          <RepoList dialogEpoch={dialogEpoch()} />
        </Show>
      </section>
    </Show>
  );
};

export default GitHubPanel;
