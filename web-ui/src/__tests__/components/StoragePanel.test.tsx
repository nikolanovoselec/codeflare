import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import StoragePanel from '../../components/StoragePanel';

// Keep a focusable descendant here; StorageBrowser.test exercises the real toolbar and rows.
vi.mock('../../components/StorageBrowser', () => ({
  default: () => <button type="button">Refresh</button>,
}));

function renderStorage() {
  const [open, setOpen] = createSignal(false);
  let anchor!: HTMLButtonElement;
  let workspace!: HTMLElement;
  render(() => (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen(true)}>Storage</button>
      <div class="layout-workspace"><main ref={workspace} tabIndex={-1} /></div>
      <StoragePanel anchorRef={anchor} workspaceRef={workspace} isOpen={open()} onClose={() => setOpen(false)} />
    </>
  ));
  return { anchor, workspace, backdrop: screen.getByTestId('storage-panel-backdrop'), panel: screen.getByTestId('storage-panel') };
}

describe('StoragePanel Component', () => {
  afterEach(cleanup);

  it('REQ-STOR-016: the closed dialog is inert and ignores Escape without disturbing workspace focus', () => {
    const { workspace, backdrop, panel } = renderStorage();
    expect(panel).toHaveAttribute('aria-hidden', 'true');
    expect(panel).toHaveAttribute('inert');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(backdrop).not.toHaveClass('open');
    workspace.focus();
    fireEvent.keyDown(workspace, { key: 'Escape' });
    expect(workspace).toHaveFocus();
  });

  it.each(['Escape inside Storage', 'Escape on the backdrop', 'Backdrop click', 'Close button'])(
    'REQ-STOR-016: %s dismisses Storage, restores trigger focus and leaves the dialog inert until reopened',
    async dismissal => {
      const { anchor, backdrop, panel } = renderStorage();
      anchor.focus();
      fireEvent.click(anchor);
      expect(screen.getByRole('dialog', { name: 'Storage' })).toBe(panel);
      expect(panel).toHaveAttribute('aria-hidden', 'false');
      expect(panel).not.toHaveAttribute('inert');
      expect(backdrop).toHaveClass('open');

      const refresh = within(panel).getByRole('button', { name: 'Refresh' });
      refresh.focus();
      fireEvent.click(refresh);
      expect(refresh).toHaveFocus();
      expect(screen.getByRole('dialog')).toBe(panel);

      if (dismissal === 'Escape inside Storage') fireEvent.keyDown(refresh, { key: 'Escape' });
      else if (dismissal === 'Escape on the backdrop') fireEvent.keyDown(backdrop, { key: 'Escape' });
      else if (dismissal === 'Backdrop click') fireEvent.click(backdrop);
      else fireEvent.click(within(panel).getByRole('button', { name: /close storage/i }));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(panel).toHaveAttribute('aria-hidden', 'true');
      expect(panel).toHaveAttribute('inert');
      expect(backdrop).not.toHaveClass('open');
      await waitFor(() => expect(anchor).toHaveFocus());

      fireEvent.click(anchor);
      expect(screen.getByRole('dialog', { name: 'Storage' })).not.toHaveAttribute('inert');
    },
  );
});

describe('Storage placement', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('keeps a lower Classic split above an overlay keyboard without resizing the viewport', async () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 900);
    const { anchor, workspace, panel } = renderStorage();
    const tile = document.createElement('div');
    tile.className = 'tiled-terminal-slot';
    tile.dataset.active = 'true';
    tile.getBoundingClientRect = () => new DOMRect(200, 400, 360, 400);
    workspace.append(tile);
    fireEvent.click(anchor);
    expect(panel.style.maxHeight).toBe('384px');
    const layout = workspace.parentElement!;
    layout.style.setProperty('--workspace-keyboard-inset', '300px');
    await waitFor(() => expect(panel.style.maxHeight).toBe('184px'));
    layout.style.setProperty('--workspace-keyboard-inset', '380px');
    await waitFor(() => expect(panel.style.maxHeight).toBe('104px'));
    layout.style.removeProperty('--workspace-keyboard-inset');
    await waitFor(() => expect(panel.style.maxHeight).toBe('384px'));
  });

  it('REQ-STOR-016: bounds the popover by the visible pane as focus and viewport change', () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 900);
    const { anchor, workspace, panel } = renderStorage();
    anchor.getBoundingClientRect = () => new DOMRect(904, 40, 44, 44);
    workspace.getBoundingClientRect = () => new DOMRect(200, 88, 800, 600);
    fireEvent.click(anchor);
    expect(panel.style.top).toBe('96px');
    expect(panel.style.right).toBe('252px');
    expect(panel.style.maxHeight).toBe('584px');

    const tile = document.createElement('div');
    tile.className = 'tiled-terminal-slot';
    tile.dataset.active = 'true';
    tile.getBoundingClientRect = () => new DOMRect(200, 388, 360, 300);
    workspace.append(tile);
    fireEvent.resize(window);
    expect(panel.style.maxWidth).toBe('344px');
    expect(panel.style.right).toBe('648px');
    expect(panel.style.maxHeight).toBe('284px');
    tile.dataset.active = 'false';
    const frame = document.createElement('section');
    frame.className = 'pi-web-chat--active';
    const chat = document.createElement('div');
    chat.className = 'pi-web-chat__frame';
    chat.getBoundingClientRect = () => new DOMRect(200, 88, 800, 360);
    frame.append(chat);
    workspace.append(frame);
    fireEvent.resize(window);
    expect(panel.style.maxHeight).toBe('344px');
    frame.setAttribute('inert', '');
    const classic = document.createElement('div');
    classic.className = 'layout-terminal-container';
    classic.getBoundingClientRect = () => new DOMRect(200, 120, 800, 568);
    workspace.append(classic);
    vi.stubGlobal('innerHeight', 408);
    fireEvent.resize(window);
    expect(panel.style.maxHeight).toBe('272px');
  });
});
