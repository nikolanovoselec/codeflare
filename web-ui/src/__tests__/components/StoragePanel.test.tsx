import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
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
      <div class="layout-workspace">
        <header><button ref={anchor} type="button" onClick={() => setOpen(true)}>Storage</button></header>
        <main ref={workspace} tabindex={-1} />
      </div>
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

  it('REQ-STOR-266: opens a named, focused dialog without a header close control', () => {
    const { anchor, panel } = renderStorage();
    anchor.focus();
    fireEvent.click(anchor);
    expect(screen.getByRole('dialog', { name: 'Storage Browser' })).toBe(panel);
    expect(within(panel).queryByRole('button', { name: /close|dismiss|^[×x]$/i })).not.toBeInTheDocument();
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBeVisible();
  });

  it.each(['Escape inside Storage', 'Escape on the backdrop', 'Backdrop click'])(
    'REQ-STOR-266: %s dismisses Storage, restores trigger focus and leaves the dialog inert until reopened',
    async dismissal => {
      const { anchor, backdrop, panel } = renderStorage();
      anchor.focus();
      fireEvent.click(anchor);
      expect(screen.getByRole('dialog', { name: 'Storage Browser' })).toBe(panel);
      expect(panel).toHaveAttribute('aria-hidden', 'false');
      expect(panel).not.toHaveAttribute('inert');
      expect(backdrop).toHaveClass('open');

      const refresh = within(panel).getByRole('button', { name: 'Refresh' });
      refresh.focus();
      fireEvent.click(refresh);
      expect(refresh).toHaveFocus();
      expect(screen.getByRole('dialog')).toBe(panel);

      if (dismissal === 'Escape inside Storage') {
        const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        handled.preventDefault();
        fireEvent(refresh, handled);
        expect(screen.getByRole('dialog')).toBe(panel);
        fireEvent.keyDown(refresh, { key: 'Escape' });
      } else if (dismissal === 'Escape on the backdrop') fireEvent.keyDown(backdrop, { key: 'Escape' });
      else fireEvent.click(backdrop);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(panel).toHaveAttribute('aria-hidden', 'true');
      expect(panel).toHaveAttribute('inert');
      expect(backdrop).not.toHaveClass('open');
      await waitFor(() => expect(anchor).toHaveFocus());

      fireEvent.click(anchor);
      expect(screen.getByRole('dialog', { name: 'Storage Browser' })).not.toHaveAttribute('inert');
      expect(panel.contains(document.activeElement)).toBe(true);
    },
  );
});

describe('Storage placement', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('REQ-STOR-016/REQ-STOR-265: anchors Storage at the visible phone bottom without stretching short lists in empty Vibe', async () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
    // jsdom's media queries don't follow stubbed viewport dimensions.
    vi.stubGlobal('matchMedia', (query: string) => {
      const media = new EventTarget();
      return Object.defineProperty(media, 'matches', {
        get: () => query === '(max-width: 640px)' && window.innerWidth <= 640,
      });
    });
    const viewport = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, offsetLeft: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const { anchor, workspace, panel, backdrop } = renderStorage();
    const layout = workspace.parentElement!;
    layout.classList.add('layout-workspace--framed', 'layout-workspace--chat');
    layout.dataset.chatCompact = '';
    layout.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
    anchor.closest('header')!.getBoundingClientRect = () => new DOMRect(0, 0, 390, 48);
    const chat = document.createElement('section');
    chat.className = 'pi-web-chat--active';
    const frame = chat.appendChild(document.createElement('iframe'));
    frame.className = 'pi-web-chat__frame';
    frame.getBoundingClientRect = () => new DOMRect(0, 346, 390, 200);
    workspace.append(chat);
    fireEvent.click(anchor);
    expect(panel.style.bottom).toBe('0px');
    expect(panel.style.height).toBe('');
    expect(panel.style.maxHeight).toBe('796px');

    viewport.height = 504;
    viewport.dispatchEvent(new Event('resize'));
    flush();
    expect(panel.style.bottom).toBe('340px');
    expect(panel.style.height).toBe('');
    expect(panel.style.maxHeight).toBe('456px');
    fireEvent.click(backdrop);
    viewport.height = 844;
    fireEvent.click(anchor);
    expect(panel.style.bottom).toBe('0px');
    expect(panel.style.height).toBe('');

    frame.getBoundingClientRect = () => new DOMRect(0, 48, 390, 700);
    delete layout.dataset.chatCompact;
    await waitFor(() => expect(panel.style.bottom).toBe('96px'));
    expect(panel.style.maxHeight).toBe('700px');
    expect(panel.style.height).toBe('');

    layout.dataset.chatCompact = '';
    frame.getBoundingClientRect = () => new DOMRect(0, 346, 390, 200);
    await waitFor(() => expect(panel.style.bottom).toBe('0px'));
    expect(panel.style.height).toBe('');
    expect(panel.style.maxHeight).toBe('796px');
    anchor.getBoundingClientRect = () => new DOMRect(521, 4, 40, 40);
    vi.stubGlobal('innerWidth', 641);
    viewport.width = 641;
    fireEvent.resize(window);
    expect(panel.style.height).toBe('');
    expect(panel.style.bottom).toBe('');
    expect(panel.style.top).toBe('52px');
    expect(panel.style.right).toBe('80px');
    expect(panel.style.maxHeight).toBe('784px');
    vi.stubGlobal('innerWidth', 640);
    viewport.width = 640;
    fireEvent.resize(window);
    expect(panel.style.top).toBe('');
    expect(panel.style.bottom).toBe('0px');
    expect(panel.style.height).toBe('');
  });

  it('REQ-STOR-016: follows the desktop media query when a fractional width rounds to 640', () => {
    vi.stubGlobal('innerWidth', 640);
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => media);
    const { anchor, workspace, panel } = renderStorage();
    anchor.getBoundingClientRect = () => new DOMRect(521, 4, 40, 40);
    workspace.getBoundingClientRect = () => new DOMRect(20, 200, 320, 400);
    fireEvent.click(anchor);
    expect(panel.style.top).toBe('52px');
    expect(panel.style.right).toBe('79px');
    expect(panel.style.bottom).toBe('');
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    flush();
    expect(panel.style.top).toBe('');
    expect(panel.style.bottom).toBe(`${window.innerHeight - 600}px`);
  });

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
    const available = () => parseFloat(panel.style.top) + parseFloat(panel.style.maxHeight);
    expect(available()).toBe(892);
    const layout = workspace.parentElement!;
    layout.style.setProperty('--workspace-keyboard-inset', '300px');
    await waitFor(() => expect(available()).toBe(592));
    layout.style.setProperty('--workspace-keyboard-inset', '380px');
    await waitFor(() => expect(available()).toBe(512));
    layout.style.removeProperty('--workspace-keyboard-inset');
    await waitFor(() => expect(available()).toBe(892));
  });

  it('REQ-STOR-016: keeps Storage aligned to its trigger across splits and viewport changes', () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 900);
    const { anchor, workspace, panel } = renderStorage();
    anchor.getBoundingClientRect = () => new DOMRect(904, 40, 44, 44);
    workspace.getBoundingClientRect = () => new DOMRect(200, 88, 800, 600);
    fireEvent.click(anchor);
    expect(panel.style.top).toBe('92px');
    expect(panel.style.right).toBe('252px');
    expect(panel.style.maxHeight).toBe('800px');

    const tile = document.createElement('div');
    tile.className = 'tiled-terminal-slot';
    tile.dataset.active = 'true';
    tile.getBoundingClientRect = () => new DOMRect(200, 388, 360, 300);
    workspace.append(tile);
    fireEvent.resize(window);
    expect(panel.style.top).toBe('92px');
    expect(panel.style.right).toBe('252px');
    expect(panel.style.maxHeight).toBe('800px');
    tile.dataset.active = 'false';
    const frame = document.createElement('section');
    frame.className = 'pi-web-chat--active';
    const chat = document.createElement('div');
    chat.className = 'pi-web-chat__frame';
    chat.getBoundingClientRect = () => new DOMRect(200, 88, 800, 360);
    frame.append(chat);
    workspace.append(frame);
    fireEvent.resize(window);
    expect(panel.style.top).toBe('92px');
    expect(panel.style.right).toBe('252px');
    frame.setAttribute('inert', '');
    const classic = document.createElement('div');
    classic.className = 'layout-terminal-container';
    classic.getBoundingClientRect = () => new DOMRect(200, 120, 800, 568);
    workspace.append(classic);
    vi.stubGlobal('innerHeight', 408);
    fireEvent.resize(window);
    expect(panel.style.maxHeight).toBe('308px');
    anchor.getBoundingClientRect = () => new DOMRect(1156, 40, 44, 44);
    fireEvent.resize(window);
    expect(panel.style.right).toBe('8px');
  });
});
