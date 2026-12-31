import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import OnboardingPage from '../../components/OnboardingPage';
import { getPreferences, getUser, markOnboardingComplete, updatePreferences } from '../../api/client';

// api/client: only the non-connect endpoints OnboardingPage still uses.
vi.mock('../../api/client', () => ({
  markOnboardingComplete: vi.fn().mockResolvedValue({ success: true }),
  getUser: vi.fn(),
  getPreferences: vi.fn().mockResolvedValue(null),
  updatePreferences: vi.fn().mockResolvedValue(undefined),
}));

// Connect now flows through the OAuth status/disconnect APIs (via createConnections).
const mockGetGithubStatus = vi.fn();
const mockGetCloudflareStatus = vi.fn();
const mockDisconnectCloudflare = vi.fn().mockResolvedValue({ success: true });
vi.mock('../../api/github', () => ({
  getGithubStatus: () => mockGetGithubStatus(),
  disconnectGithub: vi.fn().mockResolvedValue({ success: true }),
  githubConnectUrl: () => '/api/github/connect',
}));
vi.mock('../../api/cloudflare', () => ({
  getCloudflareStatus: () => mockGetCloudflareStatus(),
  disconnectCloudflare: () => mockDisconnectCloudflare(),
  selectCloudflareAccount: vi.fn().mockResolvedValue({ success: true, accountId: 'a' }),
  cloudflareConnectUrl: () => '/api/cloudflare/connect',
}));

describe('OnboardingPage / REQ-AUTH-015 (onboarding-mode public landing page)', () => {
  let mockLocation: { href: string; search: string };
  let originalLocation: Location;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPreferences).mockResolvedValue({});
    vi.mocked(getUser).mockResolvedValue({
      authenticated: true, email: 'test@example.com', bucketName: 'test', saasMode: true,
      allowedAgents: ['claude-code', 'codex', 'antigravity', 'copilot', 'opencode', 'pi', 'bash'],
    });
    mockGetGithubStatus.mockResolvedValue({ enabled: true, configured: true, connected: false });
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: false });

    originalLocation = window.location;
    mockLocation = { href: '', search: '' };
    Object.defineProperty(window, 'location', { value: mockLocation, writable: true });
  });

  afterEach(() => {
    cleanup();
    sessionStorage.removeItem('guided-setup:test');
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
  });

  it('renders loading state then shows content', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-github-section')).toBeInTheDocument();
    });
  });

  // Caller-side oracle for the PageFooter extraction: deleting <PageFooter />
  // from this page must fail here, not just in PageFooter's own test.
  it('renders the shared page footer', async () => {
    const { container } = render(() => <OnboardingPage />);
    await waitFor(() => {
      expect(container.querySelectorAll('.page-footer').length).toBe(2);
    });
  });

  it('shows the GitHub card connected when the status reports a connection', async () => {
    mockGetGithubStatus.mockResolvedValue({ enabled: true, configured: true, connected: true, login: 'octocat' });
    render(() => <OnboardingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('github-connected-badge')).toBeInTheDocument();
    });
    expect(screen.getByTestId('github-identity')).toHaveTextContent('octocat');
  });

  it('REQ-AGENT-018 AC5: connected Guided Setup offers Cloudflare Disconnect but not Re-authorize', async () => {
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: true, accountId: 'acct-1' });
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    expect(await cloudflare.findByTestId('cloudflare-connected-badge')).toBeVisible();
    expect(cloudflare.getByRole('button', { name: 'Disconnect' })).toBeEnabled();
    expect(cloudflare.queryByRole('button', { name: 'Re-authorize' })).not.toBeInTheDocument();
    expect(cloudflare.queryByRole('button', { name: 'Retry authorization' })).not.toBeInTheDocument();
  });

  it.each([
    ['error', 'Cloudflare authorization could not be completed. Try again.'],
    ['invalid-scope', /ask your admin.*oauth client/i],
    ['no-accounts', 'No Cloudflare accounts were authorized. Choose a Cloudflare account you can access and try again.'],
    ['account-not-allowed', /none.*approved.*ask your admin.*Allowed account IDs/i],
    ['expired', /authorization.*expired.*try again/i],
    ['unavailable', /unavailable.*ask your admin/i],
    ['provider-unavailable', /Cloudflare is temporarily unavailable.*try again later/i],
    ['denied', /didn’t grant access/i],
  ])('offers retry beside Cloudflare Connect after an OAuth %s return', async (outcome, message) => {
    mockLocation.search = `?cloudflare=${outcome}`;
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    expect(cloudflare.getByRole('alert')).toHaveTextContent(message);
    expect(cloudflare.getByRole('button', { name: 'Connect Cloudflare' })).toBeEnabled();
    expect(cloudflare.queryByRole('button', { name: 'Re-authorize' })).not.toBeInTheDocument();
  });

  it.each(['error', 'no-accounts', 'invalid-scope', 'provider-unavailable'])('retries OAuth %s with a saved Guided Setup grant only after explicit tier selection', async (outcome) => {
    mockLocation.search = `?cloudflare=${outcome}`;
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: true, accountId: 'saved' });
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    const retry = () => cloudflare.getByRole('button', { name: 'Retry authorization' });
    expect(cloudflare.getByRole('alert')).toBeVisible();
    fireEvent.click(retry());
    const proceed = () => cloudflare.getByRole('button', { name: 'Continue to Cloudflare' });
    expect(proceed()).toBeDisabled();
    for (const name of ['Minimal', 'Recommended', 'Advanced']) {
      expect(cloudflare.getByRole('radio', { name })).not.toBeChecked();
    }
    expect(mockLocation.href).toBe('');
    fireEvent.click(cloudflare.getByRole('radio', { name: 'Advanced' }));
    fireEvent.click(cloudflare.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(retry()).toHaveFocus());
    expect(cloudflare.getByText('saved', { exact: true })).toBeVisible();
    expect(cloudflare.queryByRole('button', { name: 'Re-authorize' })).not.toBeInTheDocument();
    expect(mockLocation.href).toBe('');
    expect(mockDisconnectCloudflare).not.toHaveBeenCalled();

    fireEvent.click(retry());
    expect(proceed()).toBeDisabled();
    fireEvent.click(cloudflare.getByRole('radio', { name: 'Minimal' }));
    fireEvent.click(proceed());
    expect(mockLocation.href).toBe('/api/cloudflare/connect?from=onboarding&tier=minimal');
    expect(mockDisconnectCloudflare).not.toHaveBeenCalled();
  });

  it('REQ-AGENT-239: dismisses Guided Setup failure feedback without losing retry', async () => {
    mockLocation.search = '?cloudflare=account-not-allowed';
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: true, accountId: 'saved' });
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    expect(cloudflare.getByRole('alert')).toBeVisible();
    fireEvent.click(cloudflare.getByRole('button', { name: 'Dismiss Cloudflare connection failure' }));
    expect(cloudflare.queryByRole('alert')).not.toBeInTheDocument();
    expect(cloudflare.getByText('saved', { exact: true })).toBeVisible();
    expect(cloudflare.getByRole('button', { name: 'Retry authorization' })).toBeEnabled();
    expect(mockDisconnectCloudflare).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('');
  });

  it('REQ-AGENT-239: retries with custom scopes and preserves the saved Guided Setup grant', async () => {
    mockLocation.search = '?cloudflare=error';
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: true, accountId: 'saved', customScopesEnabled: true });
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    expect(cloudflare.getByText('saved', { exact: true })).toBeVisible();
    fireEvent.click(cloudflare.getByRole('button', { name: 'Retry authorization' }));
    expect(cloudflare.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(mockDisconnectCloudflare).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('/api/cloudflare/connect?from=onboarding');
  });

  it.each(['another control', 'the page body'])('reloads missing Cloudflare accounts without restarting OAuth or reclaiming focus from %s', async (destination) => {
    mockLocation.search = '?cloudflare=select-account';
    let finishRead!: (value: { configured: true; connected: true; accounts: { id: string; name: string }[] }) => void;
    mockGetCloudflareStatus.mockResolvedValueOnce({ configured: true, connected: true })
      .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    expect(cloudflare.queryByRole('combobox')).not.toBeInTheDocument();
    const retry = cloudflare.getByRole('button', { name: 'Retry loading accounts' });
    retry.focus();
    fireEvent.click(retry);
    const focusTarget = destination === 'another control'
      ? screen.getByRole('button', { name: 'Skip for now' }) : document.body;
    if (focusTarget === document.body) retry.blur();
    else focusTarget.focus();
    expect(document.activeElement).toBe(focusTarget);
    finishRead({ configured: true, connected: true, accounts: [{ id: 'a', name: 'Account A' }] });
    expect(within(await cloudflare.findByRole('combobox')).getByRole('option', { name: 'Account A' })).toHaveValue('a');
    await waitFor(() => expect(cloudflare.queryByRole('button', { name: 'Retry loading accounts' })).not.toBeInTheDocument());
    expect(document.activeElement).toBe(focusTarget);
    expect(mockLocation.href).toBe('');
    expect(mockDisconnectCloudflare).not.toHaveBeenCalled();
  });

  it('shows the existing Cloudflare account picker on a Guided Setup account-selection return', async () => {
    mockLocation.search = '?cloudflare=select-account';
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: true,
      accounts: [{ id: 'a', name: 'Account A' }, { id: 'b', name: 'Account B' }] });
    render(() => <OnboardingPage />);
    const cloudflare = within(await screen.findByTestId('onboarding-cloudflare-section'));
    const picker = within(cloudflare.getByRole('combobox'));
    expect(picker.getByRole('option', { name: 'Account A' })).toHaveValue('a');
    expect(picker.getByRole('option', { name: 'Account B' })).toHaveValue('b');
    expect(cloudflare.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('REQ-SETUP-030: opens OAuth directly without tier inputs when custom scopes are enabled', async () => {
    mockGetGithubStatus.mockResolvedValue({ enabled: true, configured: true, connected: false, customScopesEnabled: true });
    mockGetCloudflareStatus.mockResolvedValue({ configured: true, connected: false, customScopesEnabled: true });
    render(() => <OnboardingPage />);
    for (const provider of ['github', 'cloudflare']) {
      const button = await screen.findByTestId(`${provider}-connect-btn`);
      await waitFor(() => expect(screen.queryByTestId(`${provider}-tier`)).not.toBeInTheDocument());
      fireEvent.click(button);
      expect(mockLocation.href).toBe(`/api/${provider}/connect?from=onboarding`);
    }
  });

  // REQ-AGENT-028: both provider parents own the recommended default and selected-tier navigation.
  it('shows the connect affordance (with the connect URL) for both providers when disconnected', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('github-connect-btn')).toBeInTheDocument();
    });
    for (const provider of ['github', 'cloudflare']) {
      expect(screen.getByTestId(`${provider}-tier-recommended`)).toBeChecked();
      fireEvent.click(screen.getByTestId(`${provider}-connect-btn`));
      expect(mockLocation.href).toBe(`/api/${provider}/connect?from=onboarding&tier=recommended`);
      fireEvent.click(screen.getByTestId(`${provider}-tier-minimal`));
      expect(screen.getByTestId(`${provider}-tier-minimal`)).toBeChecked();
      expect(screen.getByTestId(`${provider}-tier-recommended`)).not.toBeChecked();
      fireEvent.click(screen.getByTestId(`${provider}-connect-btn`));
      expect(mockLocation.href).toBe(`/api/${provider}/connect?from=onboarding&tier=minimal`);
    }
  });

  it('REQ-AUTH-025: limits subscription links to the deployed coding agents', async () => {
    vi.mocked(getUser).mockResolvedValueOnce({ authenticated: true, email: 'test@example.com', bucketName: 'test', saasMode: true,
      allowedAgents: ['copilot', 'pi', 'bash'] });
    render(() => <OnboardingPage />);
    const agents = within(await screen.findByTestId('onboarding-agents-section'));
    expect(agents.getAllByRole('link')).toHaveLength(2);
    expect(agents.getByRole('link', { name: /GitHub Copilot/ })).toBeVisible();
    expect(agents.getByRole('link', { name: /Pi/ })).toBeVisible();
  });

  it.each(['bash only', 'unavailable'])('REQ-AUTH-025: omits agent promotion when %s', async condition => {
    if (condition === 'unavailable') vi.mocked(getUser).mockRejectedValueOnce(new Error('Unavailable'));
    else vi.mocked(getUser).mockResolvedValueOnce({ authenticated: true, email: 'test@example.com', bucketName: 'test', saasMode: true, allowedAgents: ['bash'] });
    render(() => <OnboardingPage />);
    if (condition === 'unavailable') {
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Connect GitHub' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    } else expect(await screen.findByTestId('onboarding-cloudflare-section')).toBeVisible();
    expect(screen.queryByTestId('onboarding-agents-section')).toBeNull();
  });

  it('renders the six installable coding agents and replaces Gemini with Antigravity', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => {
      const cards = document.querySelectorAll('.onboarding-agent-card');
      expect(cards).toHaveLength(6);
      for (const id of ['claude-code', 'codex', 'antigravity', 'github-copilot', 'opencode', 'pi']) {
        expect(screen.getByTestId(`onboarding-agent-${id}`)).toBeInTheDocument();
      }
      expect(screen.queryByTestId('onboarding-agent-gemini')).not.toBeInTheDocument();
    });
  });

  it('coding agent cards link to their current provider or subscription guidance', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('onboarding-agent-claude-code')).toHaveAttribute('href', 'https://claude.ai/upgrade');
      expect(screen.getByTestId('onboarding-agent-codex')).toHaveAttribute('href', 'https://chatgpt.com/pricing/');
      expect(screen.getByTestId('onboarding-agent-antigravity')).toHaveAttribute('href', 'https://antigravity.google/');
      expect(screen.getByTestId('onboarding-agent-github-copilot')).toHaveAttribute('href', 'https://github.com/features/copilot');
      expect(screen.getByTestId('onboarding-agent-opencode')).toHaveAttribute('href', 'https://opencode.ai/docs/providers/');
      expect(screen.getByTestId('onboarding-agent-pi')).toHaveAttribute('href', 'https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/providers.md');
    });
  });

  it('shows provider-family subscription support on every coding agent card', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => expect(screen.getByTestId('onboarding-agent-pi-providers')).toBeInTheDocument());

    const expected = {
      'claude-code': ['Anthropic'],
      codex: ['OpenAI'],
      antigravity: ['Google'],
      'github-copilot': ['Microsoft / GitHub'],
      opencode: ['OpenAI', 'Microsoft / GitHub', 'GitLab', 'OpenCode'],
      pi: ['Anthropic', 'OpenAI', 'Microsoft / GitHub', 'xAI', 'OpenRouter', 'Radius'],
    };
    for (const [agent, providers] of Object.entries(expected)) {
      const group = screen.getByTestId(`onboarding-agent-${agent}-providers`);
      expect(Array.from(group.querySelectorAll('[data-provider]')).map((badge) => badge.textContent)).toEqual(providers);
    }
  });

  it('explains public demo sign-in and separate Operator permissions without offering upgrades', async () => {
    vi.mocked(getUser).mockResolvedValueOnce({ authenticated: true, email: 'demo@example.com', bucketName: 'demo',
      onboardingActive: true, allowedAgents: ['pi'] });
    render(() => <OnboardingPage />);
    expect(await screen.findByRole('heading', { name: 'Guided Setup' })).toBeVisible();
    const main = screen.getByRole('main');
    await waitFor(() => expect(main).toHaveTextContent(/Vibe.*Code.*\/login.*subscription.*API key/i));
    expect(main).toHaveTextContent(/Operators require separate permission/i);
    expect(screen.queryByTestId('onboarding-agents-section')).toBeNull();
    expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Connect Cloudflare' })).toBeEnabled();
  });

  it('shows managed setup on Enterprise replay without subscription guidance', async () => {
    vi.mocked(getUser).mockResolvedValueOnce({ authenticated: true, email: 'managed@example.com', bucketName: 'managed',
      saasMode: true, enterpriseMode: true, onboardingComplete: true, allowedAgents: ['pi'] });
    render(() => <OnboardingPage />);
    expect(await screen.findByRole('combobox', { name: 'Pause after' })).toBeEnabled();
    expect(screen.getByRole('heading', { level: 1, name: 'Guided Setup' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Codeflare' })).toBeVisible();
    expect(screen.getByRole('main')).toHaveTextContent(/organization/i);
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Continue to Codeflare' })).toBeEnabled();
    expect(screen.getByRole('main')).not.toHaveTextContent(/subscription|API key|\/login|OpenAI|Anthropic/i);
    expect(screen.queryByTestId('onboarding-agents-section')).toBeNull();
  });

  it('keeps unavailable OAuth errors outside the numbered setup steps', async () => {
    mockLocation.search = '?github=unavailable&cloudflare=unavailable';
    mockGetGithubStatus.mockResolvedValue({ enabled: false, configured: false, connected: false });
    mockGetCloudflareStatus.mockResolvedValue({ configured: false, connected: false });
    const replace = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
    try {
      render(() => <OnboardingPage />);
      expect(await screen.findByText(/GitHub connect is temporarily unavailable/i)).toBeVisible();
      expect(screen.getByRole('alert')).toHaveTextContent(/Cloudflare Connect is unavailable/i);
      const steps = () => screen.getAllByRole('heading', { level: 2 }).map(heading => heading.textContent?.trim());
      expect(steps()).toEqual(['Session idle timeout', 'Coding agent subscriptions']);
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss Cloudflare connection failure' }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(steps()).toEqual(['Session idle timeout', 'Coding agent subscriptions']);
    } finally { replace.mockRestore(); }
  });

  it('does not offer unavailable connections', async () => {
    mockGetGithubStatus.mockResolvedValue({ enabled: true, configured: false, connected: false });
    mockGetCloudflareStatus.mockResolvedValue({ configured: false, connected: false });
    render(() => <OnboardingPage />);
    expect(await screen.findByRole('combobox', { name: 'Pause after' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Connect (GitHub|Cloudflare)/ })).toBeNull();
  });

  it.each(['Skip for now', 'Continue to Codeflare'])('saves %s before leaving and retries failure', async name => {
    vi.mocked(markOnboardingComplete).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: false });
    render(() => <OnboardingPage />);
    const action = await screen.findByRole('button', { name });
    fireEvent.click(action);
    expect(action).toBeDisabled();
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(mockLocation.href).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(mockLocation.href).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockLocation.href).toBe('/app/'));
    expect(Number(sessionStorage.getItem('guided-setup:test'))).toBeGreaterThan(0);
  });

  it('restores the saved timeout and explains a failed update', async () => {
    vi.mocked(updatePreferences).mockRejectedValueOnce(new Error('offline'));
    render(() => <OnboardingPage />);
    const select = await screen.findByRole('combobox', { name: 'Pause after' });
    fireEvent.change(select, { target: { value: '4h' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/timeout/i);
    expect(select).toHaveValue('1h');
  });

  it('renders the coding-agent subscription section', async () => {
    render(() => <OnboardingPage />);
    await waitFor(() => {
      const section = screen.getByTestId('onboarding-agents-section');
      expect(section).toBeInTheDocument();
      expect(section.textContent).toMatch(/subscription/i);
    });
  });

  it('REQ-AUTH-015 AC2: offers the shared idle presets and saves a new selection', async () => {
    render(() => <OnboardingPage />);
    const select = await screen.findByRole('combobox', { name: 'Pause after' }) as HTMLSelectElement;
    expect(select).toBeEnabled();
    expect(select).toHaveValue('1h');
    expect(Array.from(select.options).map(option => option.value)).toEqual(['1h', '2h', '4h', '8h', '12h']);
    fireEvent.change(select, { target: { value: '12h' } });
    expect(select).toHaveValue('12h');
    expect(updatePreferences).toHaveBeenCalledWith({ sleepAfter: '12h' });
  });

  it('REQ-AUTH-015 AC2: Guided Setup shows a saved legacy timeout without offering it for selection', async () => {
    vi.mocked(getPreferences).mockResolvedValue({ sleepAfter: '30m' });
    render(() => <OnboardingPage />);
    const select = await screen.findByTestId('onboarding-timeout-select');
    expect(select).toHaveValue('30m');
    expect(within(select).getByRole('option', { name: 'Current 30 minutes' })).toBeDisabled();
  });
});
