import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import { mdiSourcePull } from '@mdi/js';

// RepoRow opens ClonePicker, which pulls in the api + session store. Mock both
// so the row renders in isolation and the picker mounts on click.
vi.mock('../../api/github', () => ({
  cloneIntoSession: vi.fn(),
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get sessions() {
      return [];
    },
    get enterpriseMode() {
      return false;
    },
    get allowedAgents() {
      return ['pi', 'bash'];
    },
    get preferences() {
      return { lastAgentType: undefined };
    },
    createSessionWithClone: vi.fn(),
  },
}));

import RepoRow from '../../components/github/RepoRow';

const REPO = {
  full_name: 'octocat/hello',
  name: 'hello',
  owner: 'octocat',
  private: false,
  visibility: 'public',
  default_branch: 'trunk',
  updated_at: '2026-01-01T00:00:00Z',
};

// REQ-GITHUB-004: Clone a repository into a session

describe('RepoRow Clone button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('REQ-GITHUB-002: shows one short name with owner-qualified link identity and a separate source-pull action', () => {
    const updated_at = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const repo = { ...REPO, updated_at, pushed_at: new Date().toISOString(), visibility: 'internal', private: true };
    const { container } = render(() => <RepoRow repo={repo} />);
    const link = screen.getByRole('link', { name: 'octocat/hello' });
    expect(link).toHaveAttribute('title', 'octocat/hello');
    expect(link).toHaveTextContent(/^hello$/);
    expect(container.textContent?.match(/hello/g)).toHaveLength(1);
    expect(container).toHaveTextContent(/internal\s*·\s*3d ago/);
    expect(container).not.toHaveTextContent(/\||\d+\s*(?:B|KB|MB|GB|TB)\b/);
    const trigger = screen.getByRole('button', { name: /clone.*hello/i });
    expect(trigger).toBeEnabled();
    expect(trigger).not.toHaveTextContent(/clone/i);
    expect(trigger.querySelector('path')).toHaveAttribute('d', mdiSourcePull);
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([
    [0, '0 B'], [1, '1 KB'], [1023, '1023 KB'], [1024, '1 MB'], [1287, '1.26 MB'],
    [1536, '1.5 MB'], [1024 ** 2, '1 GB'], [1024 ** 3, '1 TB'],
  ] as const)('REQ-GITHUB-002: formats %i KB reported by GitHub as %s before the clone action', (size, label) => {
    const repo = { ...REPO, size };
    const { container } = render(() => <RepoRow repo={repo} />);
    const value = screen.getByText(label);
    expect(value).toBeVisible();
    expect(value).toHaveAttribute('title', expect.stringMatching(/GitHub/i));
    const separator = screen.getByText('|');
    expect(separator).toHaveAttribute('aria-hidden', 'true');
    const clone = screen.getByRole('button', { name: /clone.*hello/i });
    expect(value.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(separator.compareDocumentPosition(clone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container).not.toHaveTextContent(/\bfiles?\b/i);
  });

  it('keeps a recent update labeled today in the repository browser', () => {
    const updated_at = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
    render(() => <RepoRow repo={{ ...REPO, updated_at }} />);
    expect(screen.getByText('today', { exact: true })).toBeVisible();
  });

  it('keeps keyboard focus in the clone dialog and returns it on Escape', () => {
    render(() => <RepoRow repo={REPO} />);
    const trigger = screen.getByRole('button', { name: /clone/i });
    trigger.focus();
    fireEvent.click(trigger, { detail: 0 });
    const dialog = screen.getByRole('dialog');
    const options = Array.from(dialog.querySelectorAll('button:not([disabled])'));
    const close = screen.getByRole('button', { name: 'Close clone picker' });
    const firstChoice = options.find(option => option !== close)!;
    const last = options[options.length - 1]!;
    expect(firstChoice).toHaveFocus();
    close.focus();
    expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(last).toHaveFocus();
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false);
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Close clone picker' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('REQ-GITHUB-004: opens the default branch without a branch picker', () => {
    render(() => <RepoRow repo={REPO} />);
    const trigger = screen.getByRole('button', { name: /clone.*hello/i });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('trunk');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('toggles the picker closed on a second click', () => {
    render(() => <RepoRow repo={REPO} />);

    const btn = screen.getByTestId('github-repo-clone-btn');
    fireEvent.click(btn);
    expect(screen.getByTestId('clone-picker')).toBeInTheDocument();

    fireEvent.click(btn);
    expect(screen.queryByTestId('clone-picker')).not.toBeInTheDocument();
  });
});
