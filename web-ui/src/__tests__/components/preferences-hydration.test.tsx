import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { applyBranding, branding } from '../../lib/brand';
import Layout from '../../components/Layout';
import { sessionStore } from '../../stores/session';
import type { UserPreferences } from '../../types';

// Keep the HTTP client, response schemas, preference/session stores, Layout,
// Header and Settings real. Only unrelated rendering/terminal transport is stubbed.
vi.mock('../../components/TerminalArea', () => ({ default: () => <main>Terminal workspace</main> }));
vi.mock('../../components/StoragePanel', () => ({ default: () => null }));
vi.mock('../../components/SplashCursor', () => ({ default: () => null }));
vi.mock('../../stores/storage', () => ({
  storageStore: { fetchStats: vi.fn(), refresh: vi.fn() },
  updateStatsFromBatch: vi.fn(),
}));
vi.mock('../../stores/terminal', () => ({
  terminalStore: { authUrl: null, triggerLayoutResize: vi.fn(), dispose: vi.fn(),
    disposeSession: vi.fn(), registerSessionStoppedCallback: vi.fn() },
  registerProcessNameCallback: vi.fn(), reconnectDisconnectedTerminals: vi.fn(),
  reconnectOnVisibilityReturn: vi.fn(), scheduleDisconnect: vi.fn(), cancelScheduledDisconnect: vi.fn(),
}));

const sessionId = 'abcdef0123456789';
let saved: UserPreferences;
let invalidReply: unknown;
let lastInputAt: string;
let user: Record<string, unknown>;
const writes: Array<Record<string, unknown>> = [];

async function http(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(input instanceof Request ? input.url : String(input), window.location.origin).pathname;
  if (path === '/api/preferences') {
    if (init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body)) as Partial<UserPreferences>;
      writes.push(patch);
      if (patch.appearance !== undefined) {
        saved.appearance = patch.appearance === null ? {} : { ...saved.appearance, ...patch.appearance };
        return Response.json({ appearance: saved.appearance });
      }
      saved = { ...saved, ...patch };
      if (patch.showTips !== undefined) saved.tipsRevision = 0;
    }
    return Response.json(invalidReply === undefined ? saved : invalidReply);
  }
  if (path === '/api/user') return Response.json(user);
  if (path === '/api/sessions') return Response.json({ sessions: [{ id: sessionId, name: 'Owned terminal',
    createdAt: lastInputAt, lastAccessedAt: lastInputAt, lastStartedAt: lastInputAt,
    lastActiveAt: lastInputAt, status: 'running', lifecycle: 'running', generation: 1, revision: 1,
    workspace: 'terminal', agentType: 'bash' }] });
  if (path === '/api/sessions/batch-status') return Response.json({ statuses: {
    [sessionId]: { status: 'running', generation: 1, revision: 1, lastActiveAt: lastInputAt, lastStartedAt: lastInputAt },
  } });
  if (path === '/api/sessions/ancillary-status') return Response.json({ maxSessions: 3 });
  if (path === `/api/vault/${sessionId}/status`) return Response.json({ vaultReady: true });
  if (path === '/api/mcp-portals') return Response.json({ portals: [] });
  if (path === '/api/github/status' || path === '/api/cloudflare/status') return Response.json({ connected: false });
  return new Response('Not part of this fixture', { status: 404 });
}

async function openSettings() {
  fireEvent.click(await screen.findByTestId('header-settings-button'));
  fireEvent.click(screen.getByTestId('accordion-header-session'));
  const select = screen.getByLabelText('Sleep after inactivity') as HTMLSelectElement;
  await waitFor(() => expect(select).not.toBeDisabled());
  return select;
}

function mount() {
  window.history.replaceState({}, '', `/app/session/${sessionId}`);
  return render(() => <Layout userName="owner@example.com" userRole="user" />);
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(http));
  writes.length = 0;
  invalidReply = undefined;
  localStorage.clear();
  saved = { sleepAfter: '1h', sessionMode: 'default', fastStartEnabled: true };
  lastInputAt = new Date().toISOString();
  user = { email: 'owner@example.com', authenticated: true, bucketName: 'owned-bucket',
    subscriptionTier: 'advanced', hasSubscribed: true, subscribedMode: 'default', allowedModes: ['default', 'advanced'] };
  sessionStore.setSaasMode(true);
  sessionStore.setEnterpriseMode(false);
  // Reset the real store through the same validated read used by the application.
  await sessionStore.loadPreferences();
});

afterEach(() => {
  cleanup();
  sessionStore.stopSessionListPolling();
  sessionStore.stopAllPolling();
  sessionStore.stopR2Polling();
  sessionStore.setActiveSession(null);
  vi.unstubAllGlobals();
});

describe('REQ-SESSION-014 / REQ-VAULT-033 / REQ-IDE-003: HTTP preference hydration', () => {
  it('REQ-SETUP-034: applies only the active account’s choices and follows new defaults after reset', async () => {
    const original = branding();
    const defaults = { ...original, allowPersonalOverrides: true, fontFamily: 'georgia', uiScale: 110, accentColor: '#00ff00' } as const;
    const root = document.documentElement;
    try {
      applyBranding(defaults);
      saved = { appearance: { fontFamily: '', accentColor: '#ff0000' } };
      await sessionStore.loadPreferences('alice');
      expect(root.dataset.brandFont).toBeUndefined();
      expect(root.dataset.brandScale).toBe('110');
      expect(root.style.getPropertyValue('--accent-hue')).toBe('0');
      applyBranding({ ...defaults, allowPersonalOverrides: false });
      expect(root.dataset.brandFont).toBe('georgia');
      expect(root.style.getPropertyValue('--accent-hue')).toBe('120');
      applyBranding(defaults);
      expect(root.dataset.brandFont).toBeUndefined();
      await sessionStore.updatePreferences({ appearance: { uiScale: 80 } });
      expect(root.dataset.brandScale).toBe('80');
      expect(root.style.getPropertyValue('--accent-hue')).toBe('0');
      await sessionStore.updatePreferences({ appearance: null });
      applyBranding({ ...defaults, fontFamily: 'inter', uiScale: 100 });
      expect(root.dataset.brandFont).toBe('inter');
      expect(root.dataset.brandScale).toBe('100');
      expect(root.style.getPropertyValue('--accent-hue')).toBe('120');
      saved = { appearance: { uiScale: 120 } };
      await sessionStore.loadPreferences('alice');
      expect(root.dataset.brandScale).toBe('120');
      saved = {};
      await sessionStore.loadPreferences('bob');
      expect(root.dataset.brandScale).toBe('100');
    } finally { applyBranding(original); }
  });

  it('REQ-AGENT-019 AC4: strict graph persists across remounts without following the next owner', async () => {
    const view = mount();
    await openSettings();
    const toggle = () => screen.getByRole('switch', { name: 'Strict Graph & Validation' });
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    expect(toggle()).toHaveAccessibleDescription(/next session start.*Validator.*tasks.*dependencies/i);
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-checked', 'true'));
    expect(saved.strictGraphValidation).toBe(true);
    view.unmount();
    mount();
    await openSettings();
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
    saved = {};
    await sessionStore.loadPreferences('other-owner');
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
  });

  it('saves individual appearance edits and resets all three to current admin defaults', async () => {
    const original = branding();
    try {
      applyBranding({ ...original, allowPersonalOverrides: true, fontFamily: 'inter', uiScale: 110, accentColor: '#112233' });
      saved = { appearance: {}, showTips: true, tipsRevision: 0 };
      mount();
      fireEvent.click(await screen.findByTestId('header-settings-button'));
      const color = screen.getByLabelText('Accent color');
      const reset = screen.getByRole('button', { name: 'Reset to admin defaults' });
      expect(reset).toBeDisabled();
      fireEvent.input(color, { target: { value: '#12' } });
      expect(color).toHaveAttribute('aria-invalid', 'true');
      expect(writes).toEqual([]);
      fireEvent.input(color, { target: { value: '#33CCFF' } });
      await waitFor(() => expect(reset).toBeEnabled());
      const font = screen.getByRole('combobox', { name: 'Font' });
      await waitFor(() => expect(font).toBeEnabled());
      fireEvent.change(font, { target: { value: 'geist-mono' } });
      await waitFor(() => expect(document.documentElement.dataset.brandFont).toBe('geist-mono'));
      const scale = screen.getByRole('combobox', { name: 'UI scale' });
      await waitFor(() => expect(scale).toBeEnabled());
      fireEvent.change(scale, { target: { value: '120' } });
      await waitFor(() => expect(document.documentElement.dataset.brandScale).toBe('120'));
      await waitFor(() => expect(reset).toBeEnabled());
      fireEvent.click(reset);
      await waitFor(() => expect(color).toHaveValue('#112233'));
      expect(font).toHaveValue('inter');
      expect(scale).toHaveValue('110');
      expect(reset).toBeDisabled();
      expect(saved.showTips).toBe(true);
      expect(writes).toEqual([{ appearance: { accentColor: '#33CCFF' } }, { appearance: { fontFamily: 'geist-mono' } },
        { appearance: { uiScale: 120 } }, { appearance: null }]);
      expect(localStorage.getItem('codeflare-settings') ?? '').not.toContain('#33CCFF');
    } finally { applyBranding(original); }
  });

  it('REQ-AGENT-338: saves only the manual toggle and forgets it on a fresh read without an override', async () => {
    localStorage.setItem('codeflare-settings', JSON.stringify({ showTips: true }));
    mount();
    fireEvent.click(await screen.findByTestId('header-settings-button'));
    const toggle = screen.getByRole('switch', { name: 'Show tips on dashboard' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(sessionStore.preferences.showTips).toBe(true));
    expect(writes).toContainEqual({ showTips: true });
    await sessionStore.loadPreferences();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    saved = {};
    await sessionStore.loadPreferences();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('REQ-AGENT-338: rolls back a failed save and ignores late replies from a previous account', async () => {
    saved = { showTips: true, tipsRevision: 0 };
    mount();
    fireEvent.click(await screen.findByTestId('header-settings-button'));
    const toggle = screen.getByRole('switch', { name: 'Show tips on dashboard' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/preferences') && init?.method === 'PATCH') return delayed;
      return http(input, init);
    });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeDisabled();
    release(new Response('Unavailable', { status: 503 }));
    expect(await screen.findByText(/could not save dashboard tips/i)).toBeVisible();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    const oldRead = new Promise<Response>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', () => oldRead);
    const prior = sessionStore.loadPreferences('owner@example.com');
    saved = {};
    vi.stubGlobal('fetch', http);
    await sessionStore.loadPreferences('next@example.com');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    release(Response.json({ showTips: true, tipsRevision: 0 }));
    await prior;
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });

  it('REQ-AGENT-338: refreshes the inherited default on hydration after a remote reset', async () => {
    saved = { showTips: false, tipsDefault: false, tipsRevision: 0 };
    mount();
    fireEvent.click(await screen.findByTestId('header-settings-button'));
    const toggle = screen.getByRole('switch', { name: 'Show tips on dashboard' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    saved = { tipsDefault: true, tipsRevision: 1 };
    await sessionStore.loadPreferences();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(sessionStore.preferences.showTips).toBeUndefined();
    saved = { tipsDefault: false, tipsRevision: 1 };
    await sessionStore.loadPreferences();
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(writes).toEqual([]);
  });

  it('REQ-AGENT-338: a delayed tips reply cannot roll back a newer unrelated save', async () => {
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(http).mockReturnValueOnce(delayed));
    const tips = sessionStore.updatePreferences({ showTips: true });
    await sessionStore.updatePreferences({ fastStartEnabled: false });
    release(Response.json({ showTips: true, tipsRevision: 0, fastStartEnabled: true }));
    await tips;
    expect(sessionStore.preferences).toMatchObject({ showTips: true, fastStartEnabled: false });
  });

  it.each(['8h', '12h'] as const)('hydrates saved %s through real Layout/Header/Settings, including the already-started countdown', async sleepAfter => {
    saved = { ...saved, sessionMode: 'advanced', sleepAfter };
    // This owned run already started under this long policy; saving a new policy
    // on a 1h run is deliberately NOT used as evidence of hot timeout mutation.
    const hours = sleepAfter === '8h' ? 8 : 12;
    lastInputAt = new Date(Date.now() - (hours * 60 - 8) * 60_000).toISOString();
    mount();
    expect(await screen.findByTestId('header-vscode-button')).toBeInTheDocument();
    expect(await screen.findByTestId('header-vault-button')).toBeInTheDocument();
    expect(document.querySelector('iframe')).not.toBeInTheDocument();
    // Initial session parsing does not carry telemetry; hydrate the real batch-status wire.
    await sessionStore.refreshSessionStatuses();
    fireEvent.click(await screen.findByTestId('header-timer-button'));
    expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent('< 10 min');
    expect(await openSettings()).toHaveValue(sleepAfter);
    expect(screen.getByTestId('session-mode-advanced')).toBeChecked();
    await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).not.toBeDisabled());
  });

  it.each(['8h', '12h'] as const)('saves %s, retains it through an unrelated update and a real remount/read', async sleepAfter => {
    const view = mount();
    const select = await openSettings();
    fireEvent.change(select, { target: { value: sleepAfter } });
    await waitFor(() => expect(sessionStore.preferences.sleepAfter).toBe(sleepAfter));
    expect(saved.sleepAfter).toBe(sleepAfter);
    fireEvent.click(screen.getByTestId('settings-fast-start-toggle'));
    await waitFor(() => expect(sessionStore.preferences.fastStartEnabled).toBe(false));
    expect(select).toHaveValue(sleepAfter);
    expect(saved).toMatchObject({ sleepAfter, fastStartEnabled: false });
    expect(writes).toEqual([{ sleepAfter }, { fastStartEnabled: false }]);
    view.unmount();
    mount();
    expect(await openSettings()).toHaveValue(sleepAfter);
    expect(sessionStore.preferences.fastStartEnabled).toBe(false);
  });

  it('rejects invalid GET and PATCH response values without replacing accepted Advanced state', async () => {
    saved = { ...saved, sessionMode: 'advanced', sleepAfter: '8h' };
    mount();
    expect(await screen.findByTestId('header-vscode-button')).toBeInTheDocument();
    const select = await openSettings();
    await waitFor(() => expect(select).toHaveValue('8h'));
    invalidReply = { sleepAfter: '45m', sessionMode: 'default', fastStartEnabled: false };
    await sessionStore.loadPreferences();
    expect(select).toHaveValue('8h');
    expect(screen.getByTestId('header-vault-button')).toBeInTheDocument();
    invalidReply = { sleepAfter: '24h', sessionMode: 'default', fastStartEnabled: false };
    await sessionStore.updatePreferences({ fastStartEnabled: false });
    expect(sessionStore.preferences).toMatchObject({ sleepAfter: '8h', sessionMode: 'advanced', fastStartEnabled: true });
    expect(screen.getByTestId('header-vscode-button')).toBeInTheDocument();
    expect(select).toHaveValue('8h');
  });

  it.each(['15m', '30m'] as const)('reads legacy %s as a disabled current option, not a new preset', async sleepAfter => {
    saved = { ...saved, sleepAfter };
    mount();
    const select = await openSettings();
    await waitFor(() => expect(select).toHaveValue(sleepAfter));
    const options = within(select).getAllByRole('option') as HTMLOptionElement[];
    expect(options.filter(option => !option.disabled).map(option => option.value)).toEqual(['1h', '2h', '4h', '8h', '12h']);
    expect(options.find(option => option.value === sleepAfter)).toBeDisabled();
    expect(saved.sleepAfter).toBe(sleepAfter);
    expect(writes).toEqual([]);
  });

  it('REQ-SUB-014: real user parsing enables entitled default metadata, then denies revoked stale Advanced on reopen', async () => {
    mount();
    await openSettings();
    await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).not.toBeDisabled());
    fireEvent.click(screen.getByTestId('session-mode-advanced'));
    await waitFor(() => expect(saved.sessionMode).toBe('advanced'));
    expect(await screen.findByTestId('header-vscode-button')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('settings-close-button'));
    user = { ...user, subscribedMode: 'advanced', allowedModes: ['default'] };
    await openSettings();
    await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).toBeDisabled());
    expect(saved.sessionMode).toBe('advanced'); // presentation cannot rewrite stored/run policy
  });
});
