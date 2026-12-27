import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { mdiConnection, mdiGithub, mdiMagnify } from '@mdi/js';

// API mocks (hoisted so the vi.mock factory can reference them).
const mockGetGithubStatus = vi.hoisted(() => vi.fn());
const mockGetGithubRepos = vi.hoisted(() => vi.fn());
const mockDisconnectGithub = vi.hoisted(() => vi.fn());
// Touch-device gate (REQ-GITHUB-011): defaults to desktop (false). Search is now
// disclosed behind a magnify toggle on every breakpoint; touch only adds the
// keyboard scroll-into-view. The touch-specific tests flip this to true.
const mockIsTouchDevice = vi.hoisted(() => vi.fn(() => false));

vi.mock('../../api/github', () => ({
  getGithubStatus: (...args: unknown[]) => mockGetGithubStatus(...args),
  getGithubRepos: (...args: unknown[]) => mockGetGithubRepos(...args),
  disconnectGithub: (...args: unknown[]) => mockDisconnectGithub(...args),
  githubConnectUrl: () => '/api/github/connect',
}));

vi.mock('../../lib/mobile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/mobile')>();
  return { ...actual, isTouchDevice: () => mockIsTouchDevice() };
});

import { ApiError } from '../../api/fetch-helper';
import GitHubPanel from '../../components/github/GitHubPanel';
import { _resetForTests, githubStore } from '../../stores/github';
import { sessionStore } from '../../stores/session';

function makeRepo(overrides: Record<string, unknown> = {}) {
  return {
    full_name: 'octocat/hello',
    name: 'hello',
    owner: 'octocat',
    private: false,
    visibility: 'public',
    default_branch: 'main',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const connectLabel = 'NOT CONNECTED CONNECT GITHUB';

// REQ-GITHUB-007: Broaden the panel gate beyond enterprise

describe('GitHubPanel Component', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    _resetForTests();
    // Default every test to desktop; REQ-GITHUB-011 mobile tests opt in explicitly.
    mockIsTouchDevice.mockReturnValue(false);
    mockGetGithubRepos.mockResolvedValue({ repos: [], page: 1, hasMore: false });
    mockDisconnectGithub.mockResolvedValue({ success: true });
    // Default to non-enterprise so the scope picker is exercised; the enterprise
    // case sets this true explicitly.
    sessionStore.setEnterpriseMode(false);
    // Reset URL query so onSettled's ?github= handling is inert by default.
    window.history.replaceState({}, '', '/app/');
  });

  afterEach(() => {
    cleanup();
  });

  it('REQ-GITHUB-009: rejected credentials offer reconnect instead of retry', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockRejectedValueOnce(Object.assign(new ApiError('GitHub repo list failed', 502, 'Bad Gateway'),
      { code: 'GITHUB_CREDENTIAL_REJECTED' }));
    render(() => <GitHubPanel />);
    const reconnect = await screen.findByRole('button', { name: 'Reconnect GitHub' });
    expect(screen.getByText('GitHub rejected your connection. Reconnect to load your repositories.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry loading repositories' })).not.toBeInTheDocument();
    fireEvent.click(reconnect);
    expect(await screen.findByTestId('github-tier-dialog')).toBeVisible();
  });

  it('REQ-GITHUB-009: a missing list credential offers Connect GitHub', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockRejectedValueOnce(Object.assign(new ApiError('Connect GitHub', 409, 'Conflict'),
      { code: 'NOT_CONNECTED' }));
    render(() => <GitHubPanel />);
    const connect = await screen.findByRole('button', { name: connectLabel });
    expect(screen.queryByRole('button', { name: 'Retry loading repositories' })).not.toBeInTheDocument();
    fireEvent.click(connect);
    expect(await screen.findByTestId('github-tier-dialog')).toBeVisible();
  });

  it('REQ-GITHUB-009: initial loading and timeout never imply an empty or disconnected account', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'OctoCat' });
    let reject!: (error: Error) => void;
    mockGetGithubRepos.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    render(() => <GitHubPanel />);
    expect(await screen.findByText(/Loading repositories/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh repositories' })).toBeDisabled();
    expect(screen.queryByTestId('github-empty')).not.toBeInTheDocument();
    reject(new DOMException('Request timed out', 'TimeoutError'));
    expect(await screen.findByRole('button', { name: 'Retry loading repositories' })).toBeEnabled();
    expect(screen.queryByTestId('github-empty')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(?:re)?connect github$|not connected/i })).not.toBeInTheDocument();
    const profile = screen.getByRole('link', { name: 'OctoCat' });
    expect(profile).toBeVisible();
    expect(profile).toHaveAttribute('href', 'https://github.com/OctoCat');
    expect(profile).toHaveAttribute('target', '_blank');
  });

  it('REQ-GITHUB-009: a temporary list failure can be retried', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockRejectedValueOnce(Object.assign(new ApiError('GitHub repo list failed', 502, 'Bad Gateway'),
      { code: 'UPSTREAM_ERROR' })).mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });
    render(() => <GitHubPanel />);
    const retry = await screen.findByRole('button', { name: 'Retry loading repositories' });
    expect(screen.getByText('Couldn’t load repositories. Try again in a moment.')).toBeVisible();
    fireEvent.click(retry);
    expect(await screen.findByTestId('github-repo-row')).toBeVisible();
  });

  it('renders nothing when status.enabled is false', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: false, connected: false });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(githubStore.statusLoaded).toBe(true));
    expect(screen.queryByTestId('github-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect github/i })).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-002: disconnected GitHub Browser offers one compact two-strip Connect action with tier selection', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });

    render(() => <GitHubPanel />);

    const btn = await screen.findByRole('button', { name: connectLabel });
    expect(screen.getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(screen.getAllByRole('button')).toEqual([btn]);
    expect(within(btn).getByText('NOT CONNECTED')).toBeVisible();
    expect(within(btn).getByText('CONNECT GITHUB')).toBeVisible();
    expect(screen.queryByText(/Connect your GitHub account to browse/)).not.toBeInTheDocument();
    // The button carries the bare connect URL; the tier is chosen in the dialog it opens
    // (the "+ New Session" chooser pattern — popover on desktop, bottom sheet on mobile).
    expect(btn.getAttribute('data-href')).toBe('/api/github/connect');
    // Dialog is closed until the button is clicked.
    expect(screen.queryByTestId('github-tier-dialog')).not.toBeInTheDocument();
    fireEvent.click(btn);
    // Opening it offers all three tiers.
    expect(screen.getByTestId('github-tier-dialog')).toBeInTheDocument();
    for (const t of ['minimal', 'recommended', 'advanced']) {
      expect(screen.getByTestId(`github-tier-${t}`)).toBeInTheDocument();
    }
    // No repo rows in the not-connected state.
    expect(screen.queryByTestId('github-repo-row')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(btn).toHaveFocus();
  });

  it('picking a tier in the dialog navigates to the connect URL carrying that tier', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });
    // Mirror the LoginPage test pattern: replace window.location with a
    // writable stub carrying the fields onSettled reads (search/pathname) so
    // the navigation assignment is observable on .href.
    const originalLocation = window.location;
    const mockLocation = { href: '', search: '', pathname: '/app/' };
    Object.defineProperty(window, 'location', { value: mockLocation, writable: true });

    try {
      render(() => <GitHubPanel />);
      fireEvent.click(await screen.findByRole('button', { name: connectLabel }));
      fireEvent.click(screen.getByTestId('github-tier-advanced'));
      expect(mockLocation.href).toBe('/api/github/connect?tier=advanced');
    } finally { Object.defineProperty(window, 'location', { value: originalLocation, writable: true }); }
  });

  it('REQ-SETUP-030: connects directly from the GitHub panel when custom scopes are enabled', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false, customScopesEnabled: true });
    const originalLocation = window.location;
    const mockLocation = { href: '', search: '', pathname: '/app/' };
    Object.defineProperty(window, 'location', { value: mockLocation, writable: true });
    try {
      render(() => <GitHubPanel />);
      fireEvent.click(await screen.findByRole('button', { name: connectLabel }));
      expect(screen.queryByTestId('github-tier-dialog')).not.toBeInTheDocument();
      expect(mockLocation.href).toBe('/api/github/connect');
    } finally { Object.defineProperty(window, 'location', { value: originalLocation, writable: true }); }
  });

  it('connects directly with a bare URL and never opens the tier dialog in enterprise mode', async () => {
    sessionStore.setEnterpriseMode(true);
    const originalLocation = window.location;
    try {
      mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });
      const mockLocation = { href: '', search: '', pathname: '/app/' };
      Object.defineProperty(window, 'location', { value: mockLocation, writable: true });

      render(() => <GitHubPanel />);
      const btn = await screen.findByRole('button', { name: connectLabel });
      // Enterprise GitHub App permissions are fixed → bare URL, no tier param.
      expect(btn.getAttribute('data-href')).toBe('/api/github/connect');
      fireEvent.click(btn);
      // Connect fires immediately; the tier chooser is never mounted.
      expect(screen.queryByTestId('github-tier-dialog')).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Corporate GitHub sign-in' })).not.toBeInTheDocument();
      expect(mockLocation.href).toBe('/api/github/connect');
    } finally {
      Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
      sessionStore.setEnterpriseMode(false);
    }
  });

  it.each(['sign-in link', 'already signed in', 'sign-in link with tier chooser', 'continue with tier chooser', 'sign-in link with custom scopes', 'continue with custom scopes', 'escape', 'connected resume', 'connected cancel', 'connected disconnect'])('handles the configured corporate sign-in flow (%s)', async (action) => {
    const url = 'https://github.com/example-org';
    const usesTierChooser = action.endsWith('with tier chooser');
    const customScopesEnabled = action.endsWith('with custom scopes');
    sessionStore.setEnterpriseMode(!usesTierChooser && !customScopesEnabled);
    const connected = action.startsWith('connected ');
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected, login: connected ? 'octocat' : undefined, signInUrl: url, customScopesEnabled });
    const originalLocation = window.location;
    const mockLocation = { href: '', search: '', pathname: '/app/' };
    const prototype = HTMLDialogElement.prototype;
    const originals = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(prototype, name)]));
    Object.defineProperties(prototype, {
      showModal: { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } },
    });
    Object.defineProperty(window, 'location', { value: mockLocation, writable: true });
    try {
      render(() => <GitHubPanel />);
      const connect = await screen.findByRole('button', { name: connected ? 'Manage GitHub connection' : connectLabel });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      fireEvent.click(connect);
      const modal = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Corporate GitHub sign-in' });
      const dialog = within(modal);
      expect(mockLocation.href).toBe('');
      const link = dialog.getByRole('link', { name: /Open corporate sign-in/ });
      expect(link).toHaveAttribute('href', url);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      if (action === 'escape') {
        // The DOM fixture does not implement Escape's native dialog default action.
        expect(fireEvent.keyDown(dialog.getByRole('button', { name: 'Cancel' }), { key: 'Escape' })).toBe(true);
        modal.close();
        expect(screen.queryByRole('dialog', { name: 'Corporate GitHub sign-in' })).not.toBeInTheDocument();
        expect(connect).toBeVisible();
        expect(mockLocation.href).toBe('');
        return;
      }
      if (action === 'connected cancel' || action === 'connected disconnect') {
        expect(mockDisconnectGithub).not.toHaveBeenCalled();
        expect(screen.getByText('octocat')).toBeVisible();
        fireEvent.click(dialog.getByRole('button', { name: action === 'connected cancel' ? 'Cancel' : 'Disconnect GitHub' }));
        expect(screen.queryByRole('dialog', { name: 'Corporate GitHub sign-in' })).not.toBeInTheDocument();
        expect(mockLocation.href).toBe('');
        if (action === 'connected cancel') {
          expect(mockDisconnectGithub).not.toHaveBeenCalled();
          expect(connect).toBeVisible();
        } else {
          expect(await screen.findByRole('button', { name: connectLabel })).toBeVisible();
          expect(mockDisconnectGithub).toHaveBeenCalled();
        }
        return;
      }
      if (action.startsWith('sign-in link') || action === 'connected resume') {
        link.addEventListener('click', (event) => event.preventDefault(), { once: true });
        fireEvent.click(link);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mockLocation.href).toBe('');
        fireEvent.click(connect);
      } else {
        fireEvent.click(dialog.getByRole('button', { name: 'Already signed in? Continue' }));
      }
      if (usesTierChooser) {
        expect(screen.queryByRole('dialog', { name: 'Corporate GitHub sign-in' })).not.toBeInTheDocument();
        expect(mockLocation.href).toBe('');
        fireEvent.click(screen.getByTestId('github-tier-advanced'));
        expect(mockLocation.href).toBe('/api/github/connect?tier=advanced');
      } else {
        expect(screen.queryByTestId('github-tier-dialog')).not.toBeInTheDocument();
        expect(mockLocation.href).toBe('/api/github/connect');
      }
      expect(mockDisconnectGithub).not.toHaveBeenCalled();
    } finally {
      for (const [name, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(prototype, name, descriptor);
        else Reflect.deleteProperty(prototype, name);
      }
      Object.defineProperty(window, 'location', { value: originalLocation, writable: true });
      sessionStore.setEnterpriseMode(false);
    }
  });

  it('REQ-GITHUB-002: renders exactly N RepoRow elements for N repos when connected', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [
        makeRepo({ full_name: 'octocat/a', name: 'a' }),
        makeRepo({ full_name: 'octocat/b', name: 'b' }),
        makeRepo({ full_name: 'octocat/c', name: 'c' }),
      ],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(3));
  });

  it('REQ-GITHUB-329: private rows show the repository name and clone metadata without an age', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [makeRepo({ full_name: 'octocat/secret', name: 'secret', private: true, visibility: 'private',
        updated_at: new Date().toISOString() })],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    const row = await screen.findByTestId('github-repo-row');
    expect(row).toHaveTextContent(/^secret\s*private$/);
    const trigger = within(row).getByRole('button', { name: 'Clone octocat/secret' });
    expect(trigger).toHaveTextContent(/^private$/);
    fireEvent.click(within(trigger).getByText('private'));
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('main');
  });

  it('REQ-GITHUB-002: closes the browser clone picker when the connected account changes', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [makeRepo({ full_name: 'octocat/hello', default_branch: 'trunk' })],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    const clone = await screen.findByRole('button', { name: /clone.*hello/i });
    expect(clone).toBeEnabled();
    fireEvent.click(clone);
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('trunk');
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'other' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });
    await githubStore.loadStatus();
    expect(screen.getByRole('link', { name: 'other' })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /clone.*hello/i }));
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('main');
  });

  it('REQ-GITHUB-002: search input filters the rendered row count', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [
        makeRepo({ full_name: 'octocat/alpha', name: 'alpha' }),
        makeRepo({ full_name: 'octocat/beta', name: 'beta' }),
        makeRepo({ full_name: 'octocat/alphabet', name: 'alphabet' }),
      ],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(3));

    // Search is disclosed on demand on every breakpoint now — open it before filtering.
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    const input = await waitFor(() => screen.getByTestId('github-search-input') as HTMLInputElement);
    fireEvent.input(input, { target: { value: 'alpha' } });

    // 'alpha' matches octocat/alpha and octocat/alphabet, not octocat/beta.
    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(2));
  });

  it('clicking Disconnect calls the API and flips to the not-connected state', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getByTestId('github-disconnect-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('github-disconnect-btn'));

    await waitFor(() => expect(mockDisconnectGithub).toHaveBeenCalled());
    // After disconnect the connected header is gone and the connect card returns.
    await waitFor(() => {
      expect(screen.queryByTestId('github-connected-header')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: connectLabel })).toBeVisible();
    });
  });

  it('shows a non-blocking error and strips the param on ?github=denied', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });
    window.history.replaceState({}, '', '/app/?github=denied');

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getByTestId('github-return-error')).toBeInTheDocument());
    // The query param is stripped (history.replaceState to pathname).
    expect(window.location.search).toBe('');
  });

  it('refresh control reloads the repo list', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [makeRepo({ size: 1024 })], page: 1, hasMore: false })
      .mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });
    render(() => <GitHubPanel />);
    expect(await screen.findByText('1 MB')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh repositories' }));
    const refreshed = await screen.findByTestId('github-repo-row');
    expect(within(refreshed).getByRole('link', { name: 'octocat/hello' })).toBeVisible();
    expect(refreshed).not.toHaveTextContent(/1 MB|0 B|\|/);
  });

  it('disconnect control is an icon button using the connection icon', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });

    render(() => <GitHubPanel />);

    const btn = await waitFor(() => screen.getByTestId('github-disconnect-btn'));
    expect(btn.querySelector('path')?.getAttribute('d')).toBe(mdiConnection);
  });

  it('connected login links out to the GitHub profile in a new tab', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });

    render(() => <GitHubPanel />);

    const link = await screen.findByRole('link', { name: 'octocat' });
    expect(screen.getByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Search repositories' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Refresh repositories' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Disconnect GitHub' })).toBeEnabled();
    // The profile mark matches GitHub Latest and must not change the accessible link name.
    expect(link.querySelector(`svg[aria-hidden="true"] path[d="${mdiGithub}"]`)).toBeInTheDocument();
    expect(link.getAttribute('href')).toBe('https://github.com/octocat');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('repo name links to the repo on GitHub in a new tab', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [makeRepo({ full_name: 'octocat/hello' })],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    const link = (await waitFor(() => screen.getByTestId('github-repo-link'))) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://github.com/octocat/hello');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('REQ-GITHUB-009: renders every repo inside the scroll container (the row cap is a CSS viewport, not truncation)', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    const repos = Array.from({ length: 15 }, (_, i) => makeRepo({ full_name: `octocat/r${i}`, name: `r${i}` }));
    mockGetGithubRepos.mockResolvedValueOnce({ repos, page: 1, hasMore: false });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getByTestId('github-repo-rows')).toBeInTheDocument());
    const panel = screen.getByTestId('github-panel');
    const scroll = within(panel).getByTestId('github-repo-rows');
    const rows = within(scroll).getAllByTestId('github-repo-row');
    expect(rows).toHaveLength(15);
    expect(rows).toEqual(screen.getAllByTestId('github-repo-row'));
    for (const [index, row] of rows.entries()) {
      expect(scroll.contains(row)).toBe(true);
      expect(within(row).getByTestId('github-repo-link')).toHaveAttribute('href', `https://github.com/octocat/r${index}`);
    }
  });

  it('REQ-GITHUB-009: shows the no-repositories empty state only when the account has no repos', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [], page: 1, hasMore: false });

    render(() => <GitHubPanel />);

    const empty = await waitFor(() => screen.getByTestId('github-empty'));
    expect(empty).toHaveAttribute('data-empty-state', 'no-repositories');
    expect(screen.queryByTestId('github-repo-rows')).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-009: keeps search-empty results distinct from the no-repositories empty state', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({
      repos: [makeRepo({ full_name: 'octocat/alpha', name: 'alpha' })],
      page: 1,
      hasMore: false,
    });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getByTestId('github-repo-row')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    const search = await waitFor(() => screen.getByTestId('github-search-input'));
    fireEvent.input(search, { target: { value: 'zzz' } });

    const empty = await waitFor(() => screen.getByTestId('github-empty'));
    expect(empty).toHaveAttribute('data-empty-state', 'no-search-results');
  });

  it.each(['clone', 'connect'])('REQ-GITHUB-010: flipping away dismisses the browser %s portal', async action => {
    const connected = action === 'clone';
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected, login: connected ? 'octocat' : undefined });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });
    const [active, setActive] = createSignal(true);
    render(() => <div hidden={!active()}><GitHubPanel onFlip={() => setActive(false)} /></div>);
    fireEvent.click(await screen.findByRole('button', { name: connected ? /clone.*hello/i : connectLabel }));
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show storage' }), { detail: 0 });
    expect(screen.queryByRole('heading', { name: 'GitHub Browser' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    setActive(true);
    expect(await screen.findByRole('heading', { name: 'GitHub Browser' })).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-010: renders the mobile flip control only when onFlip is provided, and fires it', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });
    const onFlip = vi.fn();

    render(() => <GitHubPanel onFlip={onFlip} />);

    await waitFor(() => expect(screen.getByTestId('github-flip-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('github-flip-btn'));
    expect(onFlip).toHaveBeenCalledTimes(1);
  });

  it('REQ-GITHUB-010: omits the flip control when onFlip is not provided', async () => {
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: false });

    render(() => <GitHubPanel />);

    await waitFor(() => expect(screen.getByTestId('github-panel')).toBeInTheDocument());
    expect(screen.queryByTestId('github-flip-btn')).not.toBeInTheDocument();
  });

  // REQ-GITHUB-011: the search bar is disclosed on demand behind a magnify toggle on
  // EVERY breakpoint (so the repo list keeps its whole-row viewport), and revealing it
  // focuses the input. On touch, revealing also scrolls the field above the keyboard.
  async function renderConnectedTouch(repos: Record<string, unknown>[] = [makeRepo()]) {
    mockIsTouchDevice.mockReturnValue(true);
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos, page: 1, hasMore: false });
    render(() => <GitHubPanel />);
    await waitFor(() => expect(screen.getByTestId('github-connected-header')).toBeInTheDocument());
  }

  it('REQ-GITHUB-011 AC1: on touch, hides the search input behind a magnify toggle placed left of refresh', async () => {
    await renderConnectedTouch();

    // The search input is not rendered until disclosed.
    expect(screen.queryByTestId('github-search-input')).not.toBeInTheDocument();

    const toggle = screen.getByTestId('github-search-toggle-btn');
    expect(toggle.querySelector('path')?.getAttribute('d')).toBe(mdiMagnify);

    // "Left of refresh": the toggle precedes the refresh control in document order.
    const refresh = screen.getByTestId('github-refresh-btn');
    expect(toggle.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('REQ-GITHUB-011 AC2: tapping the toggle reveals the search input, focuses it, and reflects the open state', async () => {
    await renderConnectedTouch();

    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));

    const input = await waitFor(() => screen.getByTestId('github-search-input') as HTMLInputElement);
    // Focus is what opens the on-screen keyboard; assert it landed on the input.
    expect(document.activeElement).toBe(input);
    // The toggle reflects the open state (active → aria-pressed).
    expect(screen.getByTestId('github-search-toggle-btn')).toHaveAttribute('aria-pressed', 'true');
  });

  it('REQ-GITHUB-011 AC3: tapping the toggle again hides the search and clears the active filter', async () => {
    await renderConnectedTouch([
      makeRepo({ full_name: 'octocat/alpha', name: 'alpha' }),
      makeRepo({ full_name: 'octocat/beta', name: 'beta' }),
    ]);
    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(2));

    // Open + filter down to one row.
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    const input = await waitFor(() => screen.getByTestId('github-search-input'));
    fireEvent.input(input, { target: { value: 'alpha' } });
    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(1));

    // Close: the input disappears and the filter is cleared (all rows return).
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    await waitFor(() => expect(screen.queryByTestId('github-search-input')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId('github-repo-row')).toHaveLength(2));
  });

  it('REQ-GITHUB-011 AC4: on desktop the search is ALSO disclosed behind the magnify toggle (consistent with touch)', async () => {
    // mockIsTouchDevice stays false (desktop) from beforeEach.
    mockGetGithubStatus.mockResolvedValueOnce({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [makeRepo()], page: 1, hasMore: false });

    render(() => <GitHubPanel />);

    // The magnify toggle renders on desktop too, and the search input stays hidden
    // until the toggle is clicked — no always-on desktop search bar anymore.
    const toggle = await waitFor(() => screen.getByTestId('github-search-toggle-btn'));
    expect(screen.queryByTestId('github-search-input')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByTestId('github-search-input')).toBeInTheDocument());
  });
});

describe('GitHub Browser continuation', () => {
  const first = makeRepo({ full_name: 'team/first', name: 'first', owner: 'team', size: 0 });
  const last = makeRepo({ full_name: 'team/last', name: 'last', owner: 'team', size: 1536 });
  const observers = new Map<Element, IntersectionObserverCallback>();

  beforeEach(() => {
    vi.resetAllMocks();
    _resetForTests();
    sessionStore.setEnterpriseMode(false);
    window.history.replaceState({}, '', '/app/');
    mockGetGithubStatus.mockResolvedValue({ enabled: true, connected: true, login: 'octocat' });
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [first], page: 1, hasMore: true });
    vi.stubGlobal('IntersectionObserver', class {
      private target?: Element;
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        // jsdom does not lay out the panel. Simulate whether it currently has a box.
        vi.spyOn(target, 'getClientRects').mockImplementation(() => {
          for (let ancestor: Element | null = target; ancestor; ancestor = ancestor.parentElement) {
            if (getComputedStyle(ancestor).display === 'none') return [] as unknown as DOMRectList;
          }
          return [new DOMRect(0, 0, 100, 1)] as unknown as DOMRectList;
        });
        observers.set(target, this.callback);
        this.target = target;
      }
      disconnect() { if (this.target) observers.delete(this.target); }
    });
  });
  afterEach(() => { cleanup(); _resetForTests(); vi.unstubAllGlobals(); observers.clear(); });

  // Simulate the browser reporting intersection through the scroller and viewport clips.
  function deliverIntersection(list: HTMLElement, visible: boolean) {
    for (const [target, deliver] of observers) {
      if (list.contains(target)) deliver([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 } as IntersectionObserverEntry], {} as IntersectionObserver);
    }
  }

  it('REQ-GITHUB-009 AC7: appends at the visible list end without Load more', async () => {
    let deliver!: (value: { repos: (typeof last)[]; page: number; hasMore: boolean }) => void;
    mockGetGithubRepos.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    render(() => <GitHubPanel />);
    const list = await screen.findByTestId('github-repo-rows');
    deliverIntersection(list, false);
    expect(screen.queryByText('Loading more repositories…')).not.toBeInTheDocument();
    list.scrollTop = 380;
    deliverIntersection(list, true);
    deliverIntersection(list, true);
    expect(screen.getByText('Loading more repositories…')).toBeVisible();
    expect(within(list).getByRole('link', { name: /first/ })).toBeVisible();
    deliver({ repos: [last], page: 2, hasMore: false });
    await within(list).findByRole('link', { name: /last/ });
    expect(within(list).getAllByTestId('github-repo-link').map(link => link.getAttribute('href')))
      .toEqual(['https://github.com/team/first', 'https://github.com/team/last']);
    expect(list.scrollTop).toBe(380);
    expect(within(list).getByText('0 B')).toBeVisible();
    expect(within(list).getByText('1.5 MB')).toBeVisible();
    deliverIntersection(list, true);
    expect(mockGetGithubRepos.mock.calls.map(([page]) => page)).toEqual([1, 2]);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('REQ-GITHUB-009 AC7: a queued intersection cannot page after flipping to Storage', async () => {
    mockGetGithubRepos.mockResolvedValueOnce({ repos: [last], page: 2, hasMore: false });
    const [showGithub, setShowGithub] = createSignal(true);
    render(() => <>
      <div style={{ display: showGithub() ? 'flex' : 'none' }}>
        <GitHubPanel onFlip={() => setShowGithub(false)} />
      </div>
      <div style={{ display: showGithub() ? 'none' : 'flex' }}>
        <button type="button" onClick={() => setShowGithub(true)}>Show GitHub</button>
      </div>
    </>);
    const list = await screen.findByTestId('github-repo-rows');
    fireEvent.click(screen.getByRole('button', { name: 'Show storage' }));
    expect(list).not.toBeVisible();
    deliverIntersection(list, true); // Delivery of a positive record sampled before the flip.
    expect(mockGetGithubRepos.mock.calls.map(([page]) => page)).toEqual([1]);
    fireEvent.click(screen.getByRole('button', { name: 'Show GitHub' }));
    expect(list).toBeVisible();
    expect(list.scrollTop).toBe(0);
    deliverIntersection(list, true);
    await within(list).findByRole('link', { name: /last/ });
  });

  it('REQ-GITHUB-011: narrowing to a short match never pages until the filter is cleared', async () => {
    mockGetGithubRepos.mockReset().mockResolvedValueOnce({
      repos: [first, makeRepo()], page: 1, hasMore: true,
    }).mockResolvedValueOnce({ repos: [last], page: 2, hasMore: false });
    render(() => <GitHubPanel />);
    const list = await screen.findByTestId('github-repo-rows');
    const otherRow = () => within(list).queryByRole('link', { name: /last/ });
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    const search = screen.getByTestId('github-search-input');
    list.scrollTop = 380;
    fireEvent.input(search, { target: { value: 'first' } });
    expect(within(list).getByRole('link', { name: /first/ })).toBeVisible();
    expect(within(list).queryByRole('link', { name: /hello/ })).not.toBeInTheDocument();
    deliverIntersection(list, true);
    expect(otherRow()).not.toBeInTheDocument();
    expect(mockGetGithubRepos.mock.calls.map(([page]) => page)).toEqual([1]);
    fireEvent.input(search, { target: { value: '' } });
    deliverIntersection(list, true);
    await within(list).findByRole('link', { name: /last/ });
  });

  it('REQ-GITHUB-009: a failed append retains rows and permits same-page retry only after clearing search', async () => {
    mockGetGithubRepos.mockRejectedValueOnce(new Error('Temporary outage'))
      .mockResolvedValueOnce({ repos: [last], page: 2, hasMore: false });
    render(() => <GitHubPanel />);
    const list = await screen.findByTestId('github-repo-rows');
    deliverIntersection(list, true);
    const retry = () => screen.queryByRole('button', { name: 'Retry loading more repositories' });
    await waitFor(() => expect(retry()).toBeVisible());
    expect(within(list).getByText('0 B')).toBeVisible();
    fireEvent.click(screen.getByTestId('github-search-toggle-btn'));
    const search = screen.getByTestId('github-search-input');
    fireEvent.input(search, { target: { value: 'first' } });
    expect(within(list).getByRole('link', { name: /first/ })).toBeVisible();
    expect(retry()).not.toBeInTheDocument();
    deliverIntersection(list, true);
    fireEvent.input(search, { target: { value: '' } });
    deliverIntersection(list, true);
    expect(mockGetGithubRepos.mock.calls.map(([page]) => page)).toEqual([1, 2]);
    fireEvent.click(retry()!);
    await within(list).findByRole('link', { name: /last/ });
    expect(mockGetGithubRepos.mock.calls.map(([page]) => page)).toEqual([1, 2, 2]);
  });

  it('REQ-GITHUB-009: a rejected continuation asks for reconnection instead of paging again', async () => {
    mockGetGithubRepos.mockRejectedValueOnce(Object.assign(new ApiError('GitHub repo list failed', 502, 'Bad Gateway'),
      { code: 'GITHUB_CREDENTIAL_REJECTED' }));
    render(() => <GitHubPanel />);
    const list = await screen.findByTestId('github-repo-rows');
    deliverIntersection(list, true);
    expect(await screen.findByRole('button', { name: 'Reconnect GitHub' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry loading more repositories' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /first/ })).not.toBeInTheDocument();
  });
});
