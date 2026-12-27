import { Component, onMount, onCleanup, createSignal, Show, For, type JSX } from 'solid-js';
import { markOnboardingComplete, getPreferences, getUser, updatePreferences } from '../api/client';
import { DEFAULT_IDLE_TIMEOUT, IDLE_TIMEOUT_PRESETS } from '../lib/sleep-timer';
import OAuthConnectCard from './connect/OAuthConnectCard';
import { createConnections } from '../lib/oauth-connections';
import { cloudflareRetryMessage, parseCloudflareReturn } from '../lib/cloudflare-oauth-return';
import { consumeGithubConnectReturn } from '../lib/github-connect-return';
import type { AgentType, SleepAfterOption, UserInfo } from '../types';
import { disconnectGithub, getGithubStatus, githubConnectUrl, type GithubStatus } from '../api/github';
import { cloudflareConnectUrl } from '../api/cloudflare';
import Button from './ui/Button';
import Icon from './Icon';
import PageFooter from './PageFooter';
import ScrambleText from './ScrambleText';
import { mdiArrowRight, mdiGithub, mdiCloud, mdiPi, mdiRocketLaunchOutline } from '@mdi/js';
import { GITHUB_TIERS, CLOUDFLARE_TIERS, type ScopeTier } from '../lib/token-scopes';
import '../styles/login-page.css';
import '../styles/onboarding-page.css';

interface CodingAgent {
  type: Exclude<AgentType, 'bash'>;
  name: string;
  description: string;
  url: string;
  brandColor: string;
  subscriptionProviders: string[];
  icon: () => JSX.Element;
}

// Provider-family labels cover subscription/OAuth sign-in, not every API-key
// backend each multi-provider agent can reach.
const CODING_AGENTS: CodingAgent[] = [
  {
    type: 'claude-code',
    name: 'Claude Code',
    description: 'Anthropic’s coding agent',
    url: 'https://claude.ai/upgrade',
    brandColor: 'var(--color-brand-anthropic)',
    subscriptionProviders: ['Anthropic'],
    icon: () => (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
        <path d="M4.709 15.955l4.397-11.91h1.853l-4.476 11.91H4.709zm8.984 0l4.397-11.91h1.853l-4.476 11.91h-1.774z" />
      </svg>
    ),
  },
  {
    type: 'codex',
    name: 'Codex',
    description: 'OpenAI’s coding agent',
    url: 'https://chatgpt.com/pricing/',
    brandColor: 'var(--color-brand-openai)',
    subscriptionProviders: ['OpenAI'],
    icon: () => (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
        <path d="M22.28 9.37a5.98 5.98 0 00-.52-4.93 6.07 6.07 0 00-6.55-2.89A5.98 5.98 0 0010.69.02a6.07 6.07 0 00-5.8 4.22 5.99 5.99 0 00-4 2.9 6.07 6.07 0 00.75 7.12 5.98 5.98 0 00.52 4.93 6.07 6.07 0 006.55 2.89 5.98 5.98 0 004.52 1.53 6.07 6.07 0 005.8-4.22 5.99 5.99 0 004-2.9 6.07 6.07 0 00-.75-7.12zM13.21 21.45c-1.24 0-2.44-.42-3.41-1.2l.17-.1 5.66-3.27a.92.92 0 00.46-.8V10.1l2.39 1.38c.03.01.04.04.05.07v6.61a4.55 4.55 0 01-5.32 4.49v.8zm-9.52-4.2a4.5 4.5 0 01-.54-3.05l.17.1 5.66 3.27a.93.93 0 00.92 0l6.91-3.99v2.76c0 .04-.01.07-.04.09l-5.72 3.3a4.56 4.56 0 01-7.36-2.48zM2.54 7.86a4.52 4.52 0 012.37-1.98v6.74c0 .33.18.64.46.8l6.91 3.99-2.39 1.38a.09.09 0 01-.09 0L4.08 15.5A4.56 4.56 0 012.54 7.86zm16.34 3.8l-6.91-3.99 2.39-1.38a.09.09 0 01.09 0l5.72 3.3a4.55 4.55 0 01-.7 8.22v-6.74a.93.93 0 00-.46-.8l-.13-.61zm2.38-3.1l-.17-.1-5.66-3.27a.93.93 0 00-.92 0L7.6 9.18V6.42c0-.04.01-.07.04-.09l5.72-3.3a4.56 4.56 0 017.1 4.72l-.2-.19zM6.72 13.9L4.33 12.52a.09.09 0 01-.05-.07V5.84A4.55 4.55 0 0111.73 3l-.17.1-5.66 3.27a.92.92 0 00-.46.8l-.72 6.73zm1.3-2.8L12 8.65l3.98 2.3v4.59L12 17.84l-3.98-2.3V11.1z" />
      </svg>
    ),
  },
  {
    type: 'antigravity',
    name: 'Antigravity',
    description: 'Google’s terminal coding agent',
    url: 'https://antigravity.google/',
    brandColor: 'var(--color-brand-google)',
    subscriptionProviders: ['Google'],
    icon: () => <Icon path={mdiRocketLaunchOutline} size={20} />,
  },
  {
    type: 'copilot',
    name: 'GitHub Copilot',
    description: 'AI coding agent by GitHub',
    url: 'https://github.com/features/copilot',
    brandColor: 'var(--color-brand-copilot)',
    subscriptionProviders: ['Microsoft / GitHub'],
    icon: () => (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.58 2 12.24c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.58 2.35 1.12 2.92.86.09-.67.35-1.12.63-1.38-2.22-.26-4.55-1.14-4.55-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.73 0 0 .84-.27 2.75 1.05A9.25 9.25 0 0112 6.4a9.2 9.2 0 012.5.35c1.9-1.32 2.74-1.05 2.74-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.64 1.03 2.76 0 3.95-2.33 4.82-4.56 5.07.36.31.68.92.68 1.86 0 1.34-.01 2.42-.01 2.75 0 .27.18.59.69.49A10.26 10.26 0 0022 12.24C22 6.58 17.52 2 12 2z" />
      </svg>
    ),
  },
  {
    type: 'opencode',
    name: 'OpenCode',
    description: 'Open-source, multi-provider coding agent',
    url: 'https://opencode.ai/docs/providers/',
    brandColor: 'var(--color-brand-opencode)',
    subscriptionProviders: ['OpenAI', 'Microsoft / GitHub', 'GitLab', 'OpenCode'],
    icon: () => (
      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
        <path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" />
      </svg>
    ),
  },
  {
    type: 'pi',
    name: 'Pi',
    description: 'Extensible, multi-provider coding agent',
    url: 'https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/providers.md',
    brandColor: 'var(--color-accent)',
    subscriptionProviders: ['Anthropic', 'OpenAI', 'Microsoft / GitHub', 'xAI', 'OpenRouter', 'Radius'],
    icon: () => <Icon path={mdiPi} size={20} />,
  },
];

const OnboardingPage: Component = () => {
  const [loading, setLoading] = createSignal(true);
  const [profile, setProfile] = createSignal<UserInfo>();
  const [saving, setSaving] = createSignal(false);
  const [failedAction, setFailedAction] = createSignal<'skip' | 'continue'>();
  const [savingTimeout, setSavingTimeout] = createSignal(false);
  const [timeoutError, setTimeoutError] = createSignal(false);
  const [timeoutAvailable, setTimeoutAvailable] = createSignal(false);
  const agents = () => CODING_AGENTS.filter(agent => profile()?.allowedAgents?.includes(agent.type));
  const githubFailure = consumeGithubConnectReturn();
  const cloudflareReturn = parseCloudflareReturn(new URLSearchParams(window.location.search).get('cloudflare'));
  const cloudflareFailure = cloudflareRetryMessage(cloudflareReturn);
  const [cloudflareFailureDismissed, setCloudflareFailureDismissed] = createSignal(false);

  // The shared hook exposes Cloudflare availability but drops GitHub's
  // configured flag. Keep that flag so an unavailable client cannot connect.
  const [github, setGithub] = createSignal<GithubStatus>();
  const githubAvailable = () => github()?.enabled && github()?.configured;
  const loadGithub = async () => setGithub(await getGithubStatus().catch(() => undefined));
  const [connectionError, setConnectionError] = createSignal(false);
  const changeConnection = async (change: () => Promise<unknown>) => {
    setConnectionError(false);
    try { await change(); } catch { setConnectionError(true); }
  };
  const conn = createConnections();
  const [githubTier, setGithubTier] = createSignal<ScopeTier>('recommended');
  const [cfTier, setCfTier] = createSignal<ScopeTier>('recommended');

  // Idle timeout state
  const [sleepAfter, setSleepAfter] = createSignal<string>(DEFAULT_IDLE_TIMEOUT);

  onMount(async () => {
    // Override global overflow:hidden on html/body so this standalone page can scroll.
    // Capture previous values so cleanup restores exact prior state (not blank).
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'auto';
    document.body.style.overflow = 'auto';

    onCleanup(() => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    });

    await load();
  });

  async function load() {
    setLoading(true);
    try {
      const user = await getUser();
      const tier = user.subscriptionTier ?? user.accessTier;
      if (!user.authenticated || (!user.enterpriseMode && (tier === 'pending' || tier === 'blocked'))) return;
      const [prefs] = await Promise.all([
        getPreferences().catch(() => null), loadGithub(), conn.refreshCloudflare(),
      ]);
      setTimeoutAvailable(prefs !== null);
      if (prefs?.sleepAfter) setSleepAfter(prefs.sleepAfter);
      setProfile(user);
    } catch {
      setProfile(undefined);
    } finally {
      setLoading(false);
    }
  }

  const handleSleepAfterChange = async (value: string) => {
    if (value === sleepAfter() || savingTimeout()) return;
    const previous = sleepAfter();
    setTimeoutError(false);
    setSavingTimeout(true);
    setSleepAfter(value);
    try {
      await updatePreferences({ sleepAfter: value as SleepAfterOption });
    } catch {
      setSleepAfter(previous);
      setTimeoutError(true);
    } finally {
      setSavingTimeout(false);
    }
  };

  const finish = async (action: 'skip' | 'continue') => {
    const user = profile();
    if (!user || saving() || savingTimeout()) return;
    setFailedAction(undefined);
    setSaving(true);
    try {
      if ((await markOnboardingComplete()).success !== true) throw new Error('Completion not confirmed');
    } catch {
      setSaving(false);
      setFailedAction(action);
      return;
    }
    try {
      sessionStorage.setItem(`guided-setup:${user.bucketName}`, String(Date.now()));
    } catch { /* The server has already saved completion. */ }
    window.location.href = '/app/';
  };

  const SaveError: Component<{ action: 'skip' | 'continue' }> = props => (
    <Show when={failedAction() === props.action}>
      <div class="onboarding-error" role="alert">
        Could not save Guided Setup. Please try again.
        <Button variant="secondary" onClick={() => void finish(props.action)}>Retry</Button>
      </div>
    </Show>
  );

  return (
    <main class="onboarding-page">
      <div class="login-particles login-particles--1" aria-hidden="true" />
      <div class="login-particles login-particles--2" aria-hidden="true" />
      <div class="onboarding-content">
        <header class="onboarding-header">
          <div class="login-logo">
            <img src="/logo-original-transparent.png" alt="Codeflare" class="login-logo-img" />
          </div>
          <div class="login-title" aria-hidden="true">
            <ScrambleText text="Codeflare" class="login-title-scramble" />
          </div>
          <h1>Guided Setup</h1>
          <Show when={profile()}>{user => (
            <>
              <p class="login-subtitle">
                {user().enterpriseMode
                  ? 'Your organization manages AI access. Set your idle timeout and connect your tools.'
                  : 'Connect your accounts and set your idle timeout. You can change these in Settings.'}
              </p>
              <Button variant="ghost" icon={mdiArrowRight} iconPosition="right"
                disabled={saving() || savingTimeout()} onClick={() => void finish('skip')}>
                Skip for now
              </Button>
            </>
          )}</Show>
        </header>
        <SaveError action="skip" />
        <Show when={!loading()} fallback={<p role="status">Loading your settings…</p>}>
          <Show when={profile()} fallback={
            <div class="onboarding-error" role="alert">
              Could not load your account. Check your access and try again.
              <Button variant="secondary" onClick={() => void load()}>Retry</Button>
            </div>
          }>{user => (
            <>
              <Show when={user().onboardingActive && !user().enterpriseMode && !user().saasMode}>
                <div class="onboarding-demo">
                  <h2>Start coding in the public demo</h2>
                  <p>Open Vibe or Code and run <code>/login</code> to use your own AI subscription or API key.
                    GitHub and Cloudflare connections are optional and do not sign you in to your AI account.</p>
                  <p>Operators are not available in the public demo.</p>
                </div>
              </Show>
              <Show when={timeoutAvailable()} fallback={<p role="status">Session idle timeout could not be loaded.</p>}>
                <div class="onboarding-section" data-testid="onboarding-timeout-section">
                  <h2 class="onboarding-section-title">
                    <span class="onboarding-step-number" aria-hidden="true" />
                    Session idle timeout
                  </h2>
                  <p class="onboarding-section-description">
                    Sessions use compute time while running. Choose when they pause after your last input.
                  </p>
                  <div class="onboarding-timeout-row">
                    <label for="onboarding-sleep-after">Pause after</label>
                    <select
                      id="onboarding-sleep-after"
                      class="onboarding-timeout-select"
                      disabled={savingTimeout() || saving()}
                      value={sleepAfter()}
                      onChange={(e) => handleSleepAfterChange(e.currentTarget.value)}
                      data-testid="onboarding-timeout-select"
                    >
                      <Show when={['5m', '15m', '30m'].includes(sleepAfter())}>
                        <option value={sleepAfter()} disabled>Current {sleepAfter().replace('m', ' minutes')}</option>
                      </Show>
                      <For each={IDLE_TIMEOUT_PRESETS}>{value => (
                        <option value={value}>{value === '1h' ? '1 hour' : `${value.slice(0, -1)} hours`}</option>
                      )}</For>
                    </select>
                  </div>
                  <Show when={timeoutError()}>
                    <p role="alert">Could not save the timeout. Your previous setting is still selected. Try again.</p>
                  </Show>
                </div>
              </Show>

              <Show when={githubAvailable() || githubFailure}>
                <div class="onboarding-section" data-testid="onboarding-github-section">
                  <h2 class="onboarding-section-title">
                    <span class="onboarding-step-number" aria-hidden="true" />
                    Connect GitHub
                  </h2>
                  <p class="onboarding-section-description">
                    Work with repositories and pull requests from your session.
                  </p>
                  <Show when={githubFailure}>
                    <div class="github-return-error" role="status">{githubFailure}</div>
                  </Show>
                  <Show when={githubAvailable()}>
                    <OAuthConnectCard
                      provider="github"
                      icon={mdiGithub}
                      name="GitHub"
                      status={github()?.connected ? 'connected' : 'disconnected'}
                      identity={github()?.login}
                      connectUrl={`${githubConnectUrl()}?from=onboarding`}
                      onDisconnect={() => { void changeConnection(async () => { await disconnectGithub(); await loadGithub(); }); }}
                      customScopesEnabled={github()?.customScopesEnabled}
                      tierOptions={{ tiers: GITHUB_TIERS, selected: githubTier(), onSelect: (v) => setGithubTier(v) }}
                    />
                  </Show>
                </div>
              </Show>

              <Show when={conn.cloudflare().availability === 'available' || cloudflareFailure}>
                <div class="onboarding-section" data-testid="onboarding-cloudflare-section">
                  <h2 class="onboarding-section-title">
                    <span class="onboarding-step-number" aria-hidden="true" />
                    Connect Cloudflare
                  </h2>
                  <p class="onboarding-section-description">
                    Deploy from your session to a Cloudflare account you choose.
                  </p>
                  <Show when={!cloudflareFailureDismissed() && cloudflareFailure}>
                    {message => (
                      <div class="layout-auth-banner layout-cloudflare-return">
                        <div role="alert">{message()}</div>
                        <button type="button" aria-label="Dismiss Cloudflare connection failure"
                          onClick={() => setCloudflareFailureDismissed(true)}>Dismiss</button>
                      </div>
                    )}
                  </Show>
                  <Show when={conn.cloudflare().availability === 'available'}>
                    <OAuthConnectCard
                      provider="cloudflare"
                      icon={mdiCloud}
                      name="Cloudflare"
                      status={conn.cloudflare().status}
                      identity={conn.cloudflare().identity}
                      connectUrl={`${cloudflareConnectUrl()}?from=onboarding`}
                      onDisconnect={() => { void changeConnection(conn.disconnectCloudflare); }}
                      accounts={conn.cloudflare().accounts}
                      selectedAccountId={conn.cloudflare().accountId}
                      onSelectAccount={(id) => { void changeConnection(() => conn.selectCloudflareAccount(id)); }}
                      customScopesEnabled={conn.cloudflare().customScopesEnabled}
                      tierOptions={{ tiers: CLOUDFLARE_TIERS, selected: cfTier(), onSelect: (v) => setCfTier(v) }}
                      retryAuthorization={cloudflareFailure !== undefined}
                      onRetryAccounts={cloudflareReturn === 'select-account'
                        ? () => conn.refreshCloudflare({ retryAccounts: true }) : undefined}
                    />
                  </Show>
                </div>
              </Show>
              <Show when={connectionError() || !github() || conn.cloudflare().availability === 'error'}>
                <p role="alert">Could not update connections. Reload to check their status.</p>
              </Show>

              <Show when={!user().enterpriseMode && user().saasMode && agents().length > 0}>
                <div class="onboarding-section" data-testid="onboarding-agents-section">
                  <h2 class="onboarding-section-title">
                    <span class="onboarding-step-number" aria-hidden="true" />
                    Coding agent subscriptions
                  </h2>
                  <p class="onboarding-section-description">
                    Check which subscriptions work with your coding agent before starting a session.
                  </p>
                  <div class="onboarding-agents-grid">
                    <For each={agents()}>
                      {(agent) => (
                        <a
                          href={agent.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="onboarding-agent-card"
                          data-testid={`onboarding-agent-${agent.name.toLowerCase().replace(/\s+/g, '-')}`}
                          style={{ '--agent-color': agent.brandColor }}
                        >
                          <span class="onboarding-agent-icon">{agent.icon()}</span>
                          <span class="onboarding-agent-info">
                            <span class="onboarding-agent-name">{agent.name}</span>
                            <span class="onboarding-agent-description">{agent.description}</span>
                            <span
                              class="onboarding-agent-providers"
                              data-testid={`onboarding-agent-${agent.name.toLowerCase().replace(/\s+/g, '-')}-providers`}
                              aria-label={`Supported subscriptions: ${agent.subscriptionProviders.join(', ')}`}
                            >
                              <For each={agent.subscriptionProviders}>
                                {(provider) => <span class="onboarding-agent-provider" data-provider>{provider}</span>}
                              </For>
                            </span>
                          </span>
                        </a>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
              <SaveError action="continue" />
              <div class="onboarding-continue-btn">
                <Button icon={mdiArrowRight} iconPosition="right" loading={saving()} disabled={savingTimeout()}
                  onClick={() => void finish('continue')}>
                  Continue to Codeflare
                </Button>
              </div>
            </>
          )}</Show>
        </Show>
        <PageFooter />
      </div>
    </main>
  );
};

export default OnboardingPage;
