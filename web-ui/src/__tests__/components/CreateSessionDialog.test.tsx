import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createSignal } from 'solid-js';
import { render, screen, fireEvent, cleanup, within } from '@solidjs/testing-library';
import { mdiArrowRight, mdiRobotOutline, mdiRobotIndustrial, mdiGithub } from '@mdi/js';
import CreateSessionDialog from '../../components/CreateSessionDialog';

const sessionStoreState = vi.hoisted(() => ({
  preferences: { lastAgentType: undefined as string | undefined },
  enterpriseMode: false as boolean,
  allowedAgents: null as string[] | null,
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get preferences() {
      return sessionStoreState.preferences;
    },
    get enterpriseMode() {
      return sessionStoreState.enterpriseMode;
    },
    get allowedAgents() {
      return sessionStoreState.allowedAgents;
    },
  },
}));

vi.mock('../../components/Icon', () => ({
  default: (props: { path: string; size?: number; class?: string }) => (
    <span data-testid="mock-icon" data-path={props.path} data-size={props.size} class={props.class} />
  ),
}));

describe('CreateSessionDialog', () => {
  beforeEach(() => {
    sessionStoreState.preferences = { lastAgentType: undefined };
    sessionStoreState.enterpriseMode = false;
    sessionStoreState.allowedAgents = ['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash'];
  });

  afterEach(() => {
    cleanup();
  });

  it('uses robot icon for Claude Code option', () => {
    render(() => (
      <CreateSessionDialog
        isOpen={true}
        onClose={() => {}}
        onSelect={() => {}}
      />
    ));

    const claudeCode = screen.getByTestId('csd-agent-claude-code');
    const icon = claudeCode.querySelector('[data-testid="mock-icon"]');

    expect(icon).toBeInTheDocument();
    expect(icon).toHaveAttribute('data-path', mdiRobotOutline);
  });

  describe('Dialog open/close', () => {
    it('renders dialog when isOpen is true', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      expect(screen.getByTestId('create-session-dialog')).toBeInTheDocument();
    });

    it('does not render dialog when isOpen is false', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={false}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      expect(screen.queryByTestId('create-session-dialog')).not.toBeInTheDocument();
    });

    it('has role="dialog" and aria-label', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const dialog = screen.getByTestId('create-session-dialog');
      expect(dialog).toHaveAttribute('role', 'dialog');
      expect(dialog).toHaveAttribute('aria-label', 'Create new session');
    });
  });

  describe('Agent type selection', () => {
    it('renders all 7 agent options', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      expect(screen.getByTestId('csd-agent-claude-code')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-codex')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-antigravity')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-copilot')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-opencode')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-pi')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-bash')).toBeInTheDocument();
    });

    // REQ-AGENT-002 AC6: a `beta` badge renders only on preview-status agents.
    // querySelector('.csd-agent-badge') searches the agent button's descendants,
    // so this holds regardless of the exact badge-span nesting.
    it('renders a beta badge only on preview-status agents (antigravity, opencode)', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      for (const type of ['antigravity', 'opencode']) {
        const card = screen.getByTestId(`csd-agent-${type}`);
        const badge = card.querySelector('.csd-agent-badge');
        expect(badge, `${type} should carry a beta badge`).not.toBeNull();
        expect(badge?.textContent).toBe('beta');
      }
      for (const type of ['claude-code', 'codex', 'copilot', 'pi', 'bash']) {
        const card = screen.getByTestId(`csd-agent-${type}`);
        expect(
          card.querySelector('.csd-agent-badge'),
          `${type} should not carry a beta badge`,
        ).toBeNull();
      }
    });

    it('does not render claude-unleashed option', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      expect(screen.queryByTestId('csd-agent-claude-unleashed')).not.toBeInTheDocument();
    });

    it('renders exactly 7 agent option buttons', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      expect(buttons).toHaveLength(7);
    });

    it('renders opencode option with correct label and icon', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const opencode = screen.getByTestId('csd-agent-opencode');
      expect(opencode).toBeInTheDocument();
      expect(opencode.textContent).toContain('OpenCode');

      const icon = opencode.querySelector('[data-testid="mock-icon"]');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute('data-path', mdiRobotIndustrial);
    });

    it('renders opencode option with correct description', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const opencode = screen.getByTestId('csd-agent-opencode');
      expect(opencode.textContent).toContain('Multi-model agent');
    });

    it('highlights opencode as last used agent type', () => {
      sessionStoreState.preferences = { lastAgentType: 'opencode' };

      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const opencodeBtn = screen.getByTestId('csd-agent-opencode');
      expect(opencodeBtn).toHaveClass('csd-agent-btn--last-used');

      // Other buttons should not have the last-used class
      const claudeCodeBtn = screen.getByTestId('csd-agent-claude-code');
      expect(claudeCodeBtn).not.toHaveClass('csd-agent-btn--last-used');
    });

    it('calls onSelect with opencode agent type', () => {
      const onSelect = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={onSelect}
        />
      ));

      fireEvent.click(screen.getByTestId('csd-agent-opencode'));
      expect(onSelect).toHaveBeenCalledWith('opencode');
    });

    it('renders copilot option with correct label and icon', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const copilot = screen.getByTestId('csd-agent-copilot');
      expect(copilot).toBeInTheDocument();
      expect(copilot.textContent).toContain('GitHub Copilot');

      const icon = copilot.querySelector('[data-testid="mock-icon"]');
      expect(icon).toBeInTheDocument();
      expect(icon).toHaveAttribute('data-path', mdiGithub);
    });

    it('calls onSelect with copilot agent type', () => {
      const onSelect = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={onSelect}
        />
      ));

      fireEvent.click(screen.getByTestId('csd-agent-copilot'));
      expect(onSelect).toHaveBeenCalledWith('copilot');
    });

    it('lists coding agents alphabetically by label with Bash last', () => {
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      const order = Array.from(buttons).map((btn) => btn.getAttribute('data-testid'));
      // Coding agents sorted A->Z by display label; Bash (non-agent fallback) pinned last.
      expect(order).toEqual([
        'csd-agent-antigravity',
        'csd-agent-claude-code',
        'csd-agent-codex',
        'csd-agent-copilot',
        'csd-agent-opencode',
        'csd-agent-pi',
        'csd-agent-bash',
      ]);
      // Regression guard: Antigravity must precede Claude Code.
      expect(order.indexOf('csd-agent-antigravity')).toBeLessThan(order.indexOf('csd-agent-claude-code'));
    });

    it('calls onSelect with correct agent type when clicked', () => {
      const onSelect = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={onSelect}
        />
      ));

      fireEvent.click(screen.getByTestId('csd-agent-claude-code'));
      expect(onSelect).toHaveBeenCalledWith('claude-code');
    });

    it('calls onSelect with bash agent type', () => {
      const onSelect = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={onSelect}
        />
      ));

      fireEvent.click(screen.getByTestId('csd-agent-bash'));
      expect(onSelect).toHaveBeenCalledWith('bash');
    });

    it('highlights last used agent type', () => {
      sessionStoreState.preferences = { lastAgentType: 'codex' };

      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={() => {}}
        />
      ));

      const codexBtn = screen.getByTestId('csd-agent-codex');
      expect(codexBtn).toHaveClass('csd-agent-btn--last-used');
      expect(codexBtn).toContainElement(screen.getByText('Last used'));
    });
  });

  describe('Keyboard interaction', () => {
    it('calls onClose when Escape is pressed', () => {
      const onClose = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={onClose}
          onSelect={() => {}}
        />
      ));

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });

    it('does not call onClose on Escape when dialog is closed', () => {
      const onClose = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={false}
          onClose={onClose}
          onSelect={() => {}}
        />
      ));

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('Backdrop', () => {
    it('calls onClose when backdrop is clicked', () => {
      const onClose = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={onClose}
          onSelect={() => {}}
        />
      ));

      const backdrop = document.querySelector('.csd-backdrop') as HTMLElement;
      expect(backdrop).toBeInTheDocument();
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('Code agent picker', () => {
    let style: HTMLStyleElement;
    let anchor: HTMLButtonElement;
    let rect: DOMRect;

    beforeEach(() => {
      // Vitest strips CSS imports. Apply the actual picker styles; browser smoke
      // covers line wrapping, media queries and compositing.
      style = document.createElement('style');
      style.textContent = readFileSync('src/styles/workspace-overlay.css', 'utf8') + readFileSync('src/styles/create-session-dialog.css', 'utf8');
      document.head.append(style);
      vi.stubGlobal('innerWidth', 1024);
      vi.stubGlobal('innerHeight', 768);
      rect = new DOMRect(800, 100, 160, 44);
      anchor = document.createElement('button');
      anchor.getBoundingClientRect = () => rect;
      document.body.append(anchor);
      anchor.focus();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      style.remove();
      anchor.remove();
    });

    function openPicker() {
      const selections: string[] = [];
      const [open, setOpen] = createSignal(true);
      render(() => <CreateSessionDialog isOpen={open()} anchorRef={anchor} onClose={() => setOpen(false)}
        onSelect={agent => selections.push(agent)} />);
      return { dialog: screen.getByRole('dialog'), selections };
    }

    it('closes the phone sheet at 640px without launching an agent', () => {
      vi.stubGlobal('innerWidth', 640);
      rect = new DOMRect(16, 100, 608, 50);
      const { dialog, selections } = openPicker();
      // jsdom does not apply the phone media query; Chromium checks visibility.
      const close = within(dialog).getByLabelText('Close new session');
      fireEvent.click(close);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(selections).toEqual([]);
    });

    it('shows launch arrows on Pi and Bash without relabeling a filtered last choice', () => {
      sessionStoreState.allowedAgents = ['pi', 'bash'];
      sessionStoreState.preferences = { lastAgentType: 'codex' };
      const { dialog, selections } = openPicker();
      expect(within(dialog).queryByText('Last used')).not.toBeInTheDocument();
      for (const name of [/^Pi\b/, /^Bash\b/]) {
        const row = within(dialog).getByRole('button', { name });
        expect(within(row).getAllByTestId('mock-icon').map(icon => icon.dataset.path)).toContain(mdiArrowRight);
      }
      expect(selections).toEqual([]);
    });

    it('opens wider than the compact launcher and tracks its lower right edge without losing focus or selecting', () => {
      const { dialog, selections } = openPicker();
      const width = parseFloat(getComputedStyle(dialog).width);
      expect(width).toBeGreaterThan(rect.width);
      expect(dialog.style.top).toBe('152px');
      expect(dialog.style.right).toBe('64px');
      expect(anchor).toHaveFocus();

      const pi = screen.getByTestId('csd-agent-pi');
      pi.focus();
      vi.stubGlobal('innerWidth', 768);
      rect = new DOMRect(560, 72, 176, 52);
      window.dispatchEvent(new Event('resize'));
      expect(parseFloat(getComputedStyle(dialog).width)).toBe(width);
      expect(dialog.style.top).toBe('132px');
      expect(dialog.style.right).toBe('32px');
      expect(pi).toHaveFocus();
      expect(selections).toEqual([]);
      fireEvent.click(pi);
      expect(selections).toEqual(['pi']);
    });

    it('keeps the picker inside either viewport edge as its anchor moves', () => {
      const { dialog } = openPicker();
      // jsdom does not lay out the dialog. Supply its styled border-box width.
      const width = parseFloat(getComputedStyle(dialog).width);
      Object.defineProperty(dialog, 'offsetWidth', { value: width });
      rect = new DOMRect(16, 100, 180, 44);
      fireEvent.scroll(anchor);
      const right = window.innerWidth - parseFloat(dialog.style.right);
      expect(right - width).toBe(8);
      rect = new DOMRect(900, 100, 180, 44);
      window.dispatchEvent(new Event('resize'));
      expect(dialog.style.right).toBe('8px');
    });

    it('uses the available height for a tall catalog and flips above a low button on resize', () => {
      const { dialog } = openPicker();
      Object.defineProperty(dialog, 'scrollHeight', { value: 500 });
      window.dispatchEvent(new Event('resize'));
      expect(parseFloat(dialog.style.maxHeight)).toBeGreaterThanOrEqual(dialog.scrollHeight);

      vi.stubGlobal('innerHeight', 500);
      rect = new DOMRect(800, 450, 160, 40);
      window.dispatchEvent(new Event('resize'));
      expect(dialog.style.bottom).toBe('58px');
      expect(dialog.style.top).toBe('');
      expect(dialog.style.maxHeight).toBe('434px');

      rect = new DOMRect(800, 160, 160, 40);
      window.dispatchEvent(new Event('resize'));
      expect(dialog.style.top).toBe('208px');
      expect(dialog.style.bottom).toBe('');
      expect(dialog.style.maxHeight).toBe('284px');
    });

    it('returns keyboard focus to New Session on Escape without choosing an agent', () => {
      const { selections } = openPicker();
      const pi = screen.getByTestId('csd-agent-pi');
      pi.focus();
      fireEvent.keyDown(pi, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(anchor).toHaveFocus();
      expect(selections).toEqual([]);
    });

    it('uses a 90% backing without blur or faded foreground', () => {
      const { dialog } = openPicker();
      expect(getComputedStyle(dialog).backgroundColor).toBe('rgba(25, 31, 35, 0.9)');
      const pi = screen.getByTestId('csd-agent-pi');
      for (const element of [dialog, pi, ...pi.querySelectorAll('*')]) {
        const rendered = getComputedStyle(element);
        expect(Number(rendered.opacity || '1')).toBe(1);
        expect(rendered.getPropertyValue('backdrop-filter') || 'none').toBe('none');
      }
    });
  });

  describe('Agent selection (REQ-AGENT-002)', () => {
    it('renders one testid-keyed card per agent and reports the exact AgentType on click', () => {
      const onSelect = vi.fn();
      render(() => (
        <CreateSessionDialog
          isOpen={true}
          onClose={() => {}}
          onSelect={onSelect}
        />
      ));

      // Each agent renders a card keyed by its AgentType (structural map),
      // not by its marketing description.
      const dialog = screen.getByTestId('create-session-dialog');
      const cards = dialog.querySelectorAll('[data-testid^="csd-agent-"]');
      expect(cards.length).toBeGreaterThanOrEqual(2);

      // Selecting a card is load-bearing: onSelect must receive that card's
      // AgentType verbatim (this is what create-session actually submits).
      fireEvent.click(screen.getByTestId('csd-agent-codex'));
      expect(onSelect).toHaveBeenCalledWith('codex');
      fireEvent.click(screen.getByTestId('csd-agent-bash'));
      expect(onSelect).toHaveBeenLastCalledWith('bash');
    });
  });

  // REQ-ENTERPRISE-003 / REQ-AGENT-123: GET /api/user carries the resolved
  // deployment allowlist. Choices stay withheld until that response hydrates.
  describe('Deployment agent allowlist', () => {
    it('renders all 7 agents when the hydrated deployment allows the full set', () => {
      sessionStoreState.enterpriseMode = false;
      render(() => (
        <CreateSessionDialog isOpen={true} onClose={() => {}} onSelect={() => {}} />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      expect(buttons).toHaveLength(7);
    });

    it('renders only the wizard-activated agents delivered by /api/user', () => {
      sessionStoreState.enterpriseMode = true;
      sessionStoreState.allowedAgents = ['pi', 'bash'];
      render(() => (
        <CreateSessionDialog isOpen={true} onClose={() => {}} onSelect={() => {}} />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      expect(buttons).toHaveLength(2);
      expect(screen.getByTestId('csd-agent-pi')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-bash')).toBeInTheDocument();
      expect(screen.queryByTestId('csd-agent-copilot')).not.toBeInTheDocument();
    });

    it('renders only build-installed agents outside enterprise mode', () => {
      sessionStoreState.enterpriseMode = false;
      sessionStoreState.allowedAgents = ['claude-code', 'codex', 'pi', 'bash'];
      render(() => (
        <CreateSessionDialog isOpen={true} onClose={() => {}} onSelect={() => {}} />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      expect(buttons).toHaveLength(4);
      expect(screen.getByTestId('csd-agent-claude-code')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-codex')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-pi')).toBeInTheDocument();
      expect(screen.getByTestId('csd-agent-bash')).toBeInTheDocument();
      expect(screen.queryByTestId('csd-agent-copilot')).not.toBeInTheDocument();
    });

    it('withholds every agent choice until /api/user hydrates', () => {
      sessionStoreState.allowedAgents = null;
      render(() => (
        <CreateSessionDialog isOpen={true} onClose={() => {}} onSelect={() => {}} />
      ));

      const buttons = screen.getByTestId('create-session-dialog').querySelectorAll('.csd-agent-btn');
      expect(buttons).toHaveLength(0);
    });
  });
});
