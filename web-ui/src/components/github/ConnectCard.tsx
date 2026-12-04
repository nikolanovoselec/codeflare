import { Component, Show, createSignal } from 'solid-js';
import { Portal } from 'solid-js/web';
import { mdiConnection, mdiGithub } from '@mdi/js';
import Icon from '../Icon';
import TierChooserDialog from '../connect/TierChooserDialog';
import { githubConnectUrl } from '../../api/github';
import { GITHUB_TIERS, type ScopeTier } from '../../lib/token-scopes';
import { sessionStore } from '../../stores/session';
import { githubStore } from '../../stores/github';

// The "Connect GitHub" affordance in the dashboard repo panel. Connect is a
// top-level browser navigation (the Worker 302s to GitHub and returns to
// /app/?github=connected). In non-enterprise modes the button opens a tier
// chooser (a popover on desktop, a bottom sheet on mobile — the "+ New Session"
// pattern); picking a level connects with ?tier=. Enterprise uses an admin-
// configured provider and receives the existing bare URL. An optional corporate
// sign-in step comes before either flow; no OAuth state is minted until Connect.
const ConnectCard: Component<{ compact?: boolean; connected?: boolean; reconnect?: boolean }> = props => {
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [tier, setTier] = createSignal<ScopeTier>('recommended');
  const [btnRef, setBtnRef] = createSignal<HTMLButtonElement>();

  const directConnect = () => sessionStore.enterpriseMode || githubStore.status?.customScopesEnabled;
  const connect = (t?: ScopeTier) => {
    const base = githubConnectUrl();
    if (directConnect() || !t) {
      window.location.href = base;
      return;
    }
    const sep = base.includes('?') ? '&' : '?';
    window.location.href = `${base}${sep}tier=${encodeURIComponent(t)}`;
  };

  let signInDialog: HTMLDialogElement | undefined;
  let openedSignInUrl: string | undefined;
  const continueConnect = () => {
    if (directConnect()) {
      connect();
      return;
    }
    setDialogOpen(true);
  };

  const onButtonClick = () => {
    const url = githubStore.status?.signInUrl;
    if (url && url !== openedSignInUrl) {
      signInDialog?.showModal();
      return;
    }
    openedSignInUrl = undefined;
    continueConnect();
  };

  const onPick = (t: ScopeTier) => {
    setTier(t);
    setDialogOpen(false);
    connect(t);
  };

  return (
    <div class={props.connected ? 'github-connected-sign-in' : props.compact ? undefined : 'github-connect-card'}
      data-testid={props.connected || props.compact ? undefined : 'github-connect-card'}>
      <Show when={!props.compact && !props.connected && !props.reconnect}>
        <Icon path={mdiGithub} size={32} class="github-connect-icon" />
        <p class="github-connect-text">Connect your GitHub account to browse your repositories.</p>
      </Show>
      <button
        type="button"
        ref={setBtnRef}
        class={props.connected ? 'icon-button' : props.compact ? 'dashboard-github-card__empty dashboard-github-card__connect' : 'github-connect-btn'}
        aria-label={props.connected ? 'Manage GitHub connection' : props.compact && props.reconnect ? 'CLICK HERE TO RECONNECT GITHUB' : props.compact ? 'NOT CONNECTED. CONNECT GITHUB.' : undefined}
        title={props.connected ? 'Manage GitHub connection' : undefined}
        data-testid={props.connected || props.compact ? undefined : 'github-connect-btn'}
        data-href={githubConnectUrl()}
        onClick={onButtonClick}
      >
        <Show when={props.compact && !props.connected} fallback={
          <>
            <Icon path={props.connected ? mdiConnection : mdiGithub} size={16} />
            <Show when={!props.connected}><span>{props.reconnect ? 'Reconnect GitHub' : 'Connect GitHub'}</span></Show>
          </>
        }>
          <span>{props.reconnect ? 'CLICK HERE TO' : 'NOT CONNECTED.'}</span>
          <span>{props.reconnect ? 'RECONNECT GITHUB' : 'CONNECT GITHUB.'}</span>
        </Show>
      </button>
      <Show when={githubStore.status?.signInUrl}>
        {(url) => (
          <dialog ref={signInDialog} class="github-sign-in-dialog" aria-label="Corporate GitHub sign-in"
            on:keydown={event => {
              // Leave native Escape dismissal intact without closing the Vibe drawer.
              if (event.key === 'Escape') event.stopPropagation();
            }}
          >
            <h2>Corporate GitHub sign-in</h2>
            <p>Open your organization’s GitHub sign-in page in a new tab. When you’re done, return to Codeflare and use {props.connected ? 'the plug button' : props.reconnect ? 'Reconnect GitHub' : 'Connect GitHub'} again.</p>
            <div class="github-sign-in-actions">
              <a class="github-connect-btn github-sign-in-primary" href={url()} target="_blank" rel="noopener noreferrer" onClick={() => {
                openedSignInUrl = url();
                signInDialog?.close();
              }}>Open corporate sign-in <span aria-hidden="true">↗</span></a>
              <button type="button" class="github-connect-btn" onClick={() => { signInDialog?.close(); continueConnect(); }}>Already signed in? Continue</button>
              <button type="button" class="github-connect-btn" onClick={() => signInDialog?.close()}>Cancel</button>
              <Show when={props.connected}>
                <button type="button" class="github-sign-in-disconnect" onClick={() => {
                  signInDialog?.close();
                  openedSignInUrl = undefined;
                  void githubStore.disconnect();
                }}>Disconnect GitHub</button>
              </Show>
            </div>
          </dialog>
        )}
      </Show>
      {/* Portal escapes .dashboard-panel's backdrop-filter, which otherwise
          becomes the containing block for the dialog's position:fixed (mirrors
          how Dashboard.tsx mounts CreateSessionDialog — the "+ New Session"
          picker). Without it the popover/bottom-sheet positions against the
          panel box instead of the viewport. */}
      <Show when={!directConnect()}>
        <Portal>
          <TierChooserDialog
            open={dialogOpen()}
            onClose={() => setDialogOpen(false)}
            anchorRef={btnRef()}
            provider="github"
            tiers={GITHUB_TIERS}
            selected={tier()}
            onPick={onPick}
          />
        </Portal>
      </Show>
    </div>
  );
};

export default ConnectCard;
