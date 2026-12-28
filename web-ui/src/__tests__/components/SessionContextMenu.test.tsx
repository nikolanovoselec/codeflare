import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { createSignal, flush } from 'solid-js';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import SessionContextMenu from '../../components/SessionContextMenu';

describe('SessionContextMenu', () => {
  const defaultProps = {
    isOpen: true,
    position: { x: 100, y: 200 },
    canStop: true,
    sessionName: 'Test Session',
    onStop: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onClose: vi.fn(),
  };

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => cleanup());

  describe('Rendering', () => {
    it('renders when isOpen is true', () => {
      render(() => <SessionContextMenu {...defaultProps} />);
      expect(screen.getByTestId('session-context-menu')).toBeInTheDocument();
    });

    it('does not render when isOpen is false', () => {
      render(() => <SessionContextMenu {...defaultProps} isOpen={false} />);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    });
  });

  describe('Stop action', () => {
    it('shows Stop option when canStop is true', () => {
      render(() => <SessionContextMenu {...defaultProps} />);
      expect(screen.getByTestId('context-menu-stop')).toBeInTheDocument();
    });

    it('hides Stop option when canStop is false', () => {
      render(() => <SessionContextMenu {...defaultProps} canStop={false} />);
      expect(screen.queryByTestId('context-menu-stop')).not.toBeInTheDocument();
    });

    it('calls onStop and onClose when Stop is clicked', () => {
      const onStop = vi.fn();
      const onClose = vi.fn();
      render(() => <SessionContextMenu {...defaultProps} onStop={onStop} onClose={onClose} />);
      fireEvent.click(screen.getByTestId('context-menu-stop'));
      expect(onStop).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('REQ-SESSION-027 AC1: Rename action', () => {
    it('offers Rename for a session whatever its state', () => {
      render(() => <SessionContextMenu {...defaultProps} canStop={false} />);
      expect(screen.getByTestId('context-menu-rename')).toBeInTheDocument();
    });

    it('submits the edited name and closes', () => {
      const onRename = vi.fn();
      const onClose = vi.fn();
      render(() => <SessionContextMenu {...defaultProps} onRename={onRename} onClose={onClose} />);

      fireEvent.click(screen.getByTestId('context-menu-rename'));
      const input = screen.getByTestId('context-menu-rename-input') as HTMLInputElement;
      expect(input.value).toBe('Test Session');
      fireEvent.input(input, { target: { value: 'Renamed session' } });
      fireEvent.submit(screen.getByTestId('context-menu-rename-form'));

      expect(onRename).toHaveBeenCalledWith('Renamed session');
      expect(onClose).toHaveBeenCalled();
    });

    it('does not rename when the field is blank', () => {
      const onRename = vi.fn();
      render(() => <SessionContextMenu {...defaultProps} onRename={onRename} />);

      fireEvent.click(screen.getByTestId('context-menu-rename'));
      fireEvent.input(screen.getByTestId('context-menu-rename-input'), { target: { value: '   ' } });
      fireEvent.submit(screen.getByTestId('context-menu-rename-form'));

      expect(onRename).not.toHaveBeenCalled();
    });

    it('cancels editing on Escape without calling onRename', () => {
      const onRename = vi.fn();
      render(() => <SessionContextMenu {...defaultProps} onRename={onRename} />);

      fireEvent.click(screen.getByTestId('context-menu-rename'));
      const input = screen.getByTestId('context-menu-rename-input') as HTMLInputElement;
      expect(input).toHaveFocus();
      fireEvent.input(input, { target: { value: 'Discarded edit' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(screen.queryByTestId('context-menu-rename-input')).not.toBeInTheDocument();
      expect(screen.getByTestId('context-menu-rename')).toBeInTheDocument();
      expect(onRename).not.toHaveBeenCalled();
    });

    it('does not carry a stale draft into the next session this menu is opened for', () => {
      // Regression: Dashboard renders one SessionContextMenu instance shared
      // across every session (only isOpen/position/sessionName change), so a
      // rename draft left open when Stop closes the menu must not reappear
      // pre-filled when the same instance reopens for a different session.
      const onStop = vi.fn();
      const [sessionName, setSessionName] = createSignal('First Session');
      render(() => (
        <SessionContextMenu {...defaultProps} sessionName={sessionName()} onStop={onStop} />
      ));

      fireEvent.click(screen.getByTestId('context-menu-rename'));
      fireEvent.input(screen.getByTestId('context-menu-rename-input'), { target: { value: 'Half-typed' } });
      fireEvent.click(screen.getByTestId('context-menu-stop'));
      expect(onStop).toHaveBeenCalled();

      setSessionName('Second Session');
      flush();
      fireEvent.click(screen.getByTestId('context-menu-rename'));
      const input = screen.getByTestId('context-menu-rename-input') as HTMLInputElement;

      expect(input.value).toBe('Second Session');
    });
  });

  describe('Delete action', () => {
    it('shows Delete option always', () => {
      render(() => <SessionContextMenu {...defaultProps} />);
      expect(screen.getByTestId('context-menu-delete')).toBeInTheDocument();
    });

    it('shows confirmation step on first click', () => {
      render(() => <SessionContextMenu {...defaultProps} />);
      fireEvent.click(screen.getByTestId('context-menu-delete'));
      expect(screen.getByTestId('context-menu-delete-confirm')).toBeInTheDocument();
      expect(screen.getByText('Are you sure?')).toBeInTheDocument();
    });

    it('calls onDelete on confirm click', () => {
      const onDelete = vi.fn();
      const onClose = vi.fn();
      render(() => <SessionContextMenu {...defaultProps} onDelete={onDelete} onClose={onClose} />);
      fireEvent.click(screen.getByTestId('context-menu-delete'));
      fireEvent.click(screen.getByTestId('context-menu-delete-confirm'));
      expect(onDelete).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('REQ-SESSION-038: optional KILL action', () => {
    it('AC3 and inherited menu-dismissal constraint: offers one KILL, invokes only that action and closes immediately', () => {
      const actions: string[] = [];
      const [open, setOpen] = createSignal(true);
      const killProps = { canKill: true, onKill: () => { actions.push('kill'); } };
      render(() => <SessionContextMenu {...defaultProps} {...killProps} isOpen={open()}
        onStop={() => { actions.push('stop'); }}
        onDelete={() => { actions.push('delete'); }}
        onRename={() => { actions.push('rename'); }}
        onClose={() => setOpen(false)} />);

      // The established action labels and order remain the navigation contract.
      expect(screen.getAllByRole('button').map(button => button.textContent?.trim())).toEqual([
        'Rename', 'Stop', 'Kill', 'Delete',
      ]);
      // Exact Kill user copy distinguishes force termination from ordinary Stop.
      fireEvent.click(screen.getByRole('button', { name: 'Kill' }));
      expect(actions).toEqual(['kill']);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    });

    it('AC1 and inherited-behavior constraint: does not offer KILL when canKill is false', () => {
      const killProps = { canKill: false, onKill: () => { throw Error('Stopped sessions cannot be killed'); } };
      render(() => <SessionContextMenu {...defaultProps} {...killProps} />);
      expect(screen.queryByRole('button', { name: 'Kill' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Rename' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    });

    it('Inherited-behavior constraint: leaves existing callers without KILL callbacks unchanged', () => {
      render(() => <SessionContextMenu {...defaultProps} />);
      expect(screen.queryByRole('button', { name: 'Kill' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Rename' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByRole('button', { name: 'Are you sure?' })).toBeEnabled();
    });

    it.each(['Stop', 'Rename', 'Delete'] as const)(
      'Inherited-behavior constraint: preserves the ordinary %s flow when KILL is available', action => {
        const actions: string[] = [];
        const [open, setOpen] = createSignal(true);
        const killProps = { canKill: true, onKill: () => { actions.push('kill'); } };
        render(() => <SessionContextMenu {...defaultProps} {...killProps} isOpen={open()}
          onStop={() => { actions.push('stop'); }}
          onDelete={() => { actions.push('delete'); }}
          onRename={name => { actions.push(`rename:${name}`); }}
          onClose={() => setOpen(false)} />);
        expect(screen.getByRole('button', { name: 'Kill' })).toBeEnabled();
        fireEvent.click(screen.getByRole('button', { name: action }));
        if (action === 'Rename') {
          fireEvent.input(screen.getByRole('textbox', { name: 'Session name' }), { target: { value: 'New name' } });
          fireEvent.submit(screen.getByTestId('context-menu-rename-form'));
        } else if (action === 'Delete') {
          expect(actions).toEqual([]);
          fireEvent.click(screen.getByRole('button', { name: 'Are you sure?' }));
        }
        expect(actions).toEqual([action === 'Rename' ? 'rename:New name' : action.toLowerCase()]);
        expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
      },
    );
  });

  describe('Viewport clamping', () => {
    it('clamps position to stay within viewport on right edge', () => {
      Object.defineProperty(window, 'innerWidth', { value: 400, writable: true, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 600, writable: true, configurable: true });

      render(() => <SessionContextMenu {...defaultProps} position={{ x: 380, y: 200 }} />);
      const menu = screen.getByTestId('session-context-menu');
      const left = parseInt(menu.style.left);
      // Should be clamped: 380 would overflow with 160px menu width
      expect(left).toBeLessThan(380);
    });

    it('clamps position to stay within viewport on bottom edge', () => {
      Object.defineProperty(window, 'innerWidth', { value: 800, writable: true, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 300, writable: true, configurable: true });

      render(() => <SessionContextMenu {...defaultProps} position={{ x: 100, y: 280 }} />);
      const menu = screen.getByTestId('session-context-menu');
      const top = parseInt(menu.style.top);
      expect(top).toBeLessThan(280);
    });
  });
});
