import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';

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

  it('REQ-GITHUB-002 AC6: keeps the full repository link identity separate from cloning', () => {
    const name = 'codeflare-workspace-documentation-tools-with-a-distinctive-suffix';
    const full_name = `octocat/${name}`;
    const repo = { ...REPO, name, full_name, visibility: 'internal', private: true };
    const { container } = render(() => <RepoRow repo={repo} />);
    const link = screen.getByRole('link', { name: full_name });
    expect(link).toHaveAttribute('title', full_name);
    expect(link).toHaveAttribute('href', `https://github.com/${full_name}`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.textContent).toBe(name);
    expect(container.textContent?.replace(/\s/g, '')).toBe(`${name}internal`);
    const trigger = screen.getByRole('button', { name: `Clone ${full_name}` });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute('title', 'Clone into a session');
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it.each([
    [0, '0 B'], [1, '1 KB'], [1023, '1023 KB'], [1024, '1 MB'], [1287, '1.26 MB'],
    [1536, '1.5 MB'], [1024 ** 2, '1 GB'], [1024 ** 3, '1 TB'],
  ] as const)('REQ-GITHUB-329 AC2: shows visibility and %i KB as %s in the clone control', (size, label) => {
    render(() => <RepoRow repo={{ ...REPO, size }} />);
    const trigger = screen.getByRole('button', { name: 'Clone octocat/hello' });
    expect(trigger.textContent?.replace(/\s/g, '')).toBe(`public|${label.replace(/\s/g, '')}`);
    expect(trigger).toHaveAccessibleDescription(`public ${label}`);
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText(label)).toHaveAttribute('title', 'Repository size reported by GitHub');
    expect(screen.getByText('|')).toHaveAttribute('aria-hidden', 'true');
  });

  it('REQ-GITHUB-329 AC1: omits the update age and keeps visibility actionable without a size or separator', () => {
    const updated_at = new Date().toISOString();
    render(() => <RepoRow repo={{ ...REPO, updated_at, visibility: '', private: true }} />);
    expect(screen.getByTestId('github-repo-row')).toHaveTextContent(/^hello\s*private$/);
    expect(screen.queryByTitle(updated_at)).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: 'Clone octocat/hello' });
    expect(trigger).toHaveAccessibleDescription('private');
    fireEvent.click(screen.getByText('private'));
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('trunk');
  });

  it.each(['public', '|', '0 B'])('REQ-GITHUB-004: clicking %s opens the same clone picker', part => {
    render(() => <RepoRow repo={{ ...REPO, size: 0 }} />);
    fireEvent.click(screen.getByText(part));
    expect(screen.getByRole('dialog', { name: 'Clone repository' })).toHaveTextContent('trunk');
    expect(screen.getByTestId('clone-picker-agent-pi')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close clone picker' }));
    expect(screen.getByTestId('github-repo-clone-btn')).toHaveFocus();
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
