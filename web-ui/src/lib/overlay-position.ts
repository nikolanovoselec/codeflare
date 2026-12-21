import { createEffect, createSignal, onCleanup, type JSX } from 'solid-js';

// Header menus belong to the visible workspace, not a parked chat/terminal.
// A Dashboard launcher instead supplies its scrolling panel as the boundary.
function visiblePane(root: HTMLElement) {
  for (const selector of ['.tiled-terminal-slot[data-active="true"]', '.pi-web-chat--active .pi-web-chat__frame', '.layout-terminal-container']) {
    const pane = root.querySelector<HTMLElement>(selector);
    if (pane && !pane.closest('[inert], .layout-hidden-handoff-pane') && pane.getBoundingClientRect().width) return pane;
  }
  return root;
}

type Overlay = {
  anchor: HTMLElement;
  panel: HTMLElement;
  bounds?: HTMLElement | null;
  placement: 'launcher' | 'storage' | 'switcher';
};

export function createOverlayPosition(open: () => Overlay | undefined) {
  const [position, setPosition] = createSignal<JSX.CSSProperties>({});
  createEffect(() => {
    const overlay = open();
    if (!overlay) {
      setPosition({});
      return;
    }
    const { anchor, panel, bounds, placement } = overlay;
    const viewport = window.visualViewport;
    // CSS can cross the breakpoint while innerWidth still rounds to 640.
    const storageSheet = placement === 'storage' ? window.matchMedia?.('(max-width: 640px)') : undefined;
    const workspace = placement !== 'launcher' ? bounds?.closest<HTMLElement>('.layout-workspace') : null;
    let observed: HTMLElement | undefined;
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => update());
    function update() {
      const sheet = storageSheet?.matches ?? (window.innerWidth <= 640);
      // Empty Vibe centers a short iframe. Bound Storage by the workspace, but let the listing determine its height.
      const storageHeader = sheet && placement === 'storage' && workspace?.hasAttribute('data-chat-compact')
        ? anchor.closest('header') : null;
      const pane = storageHeader ? workspace : bounds && (placement === 'launcher' ? bounds : visiblePane(bounds));
      if (pane && pane !== observed) {
        if (observed && observed !== bounds) resize?.unobserve(observed);
        resize?.observe(pane);
        observed = pane;
      }
      // Desktop Storage follows the header button, not a split or centered Chat frame.
      const area = placement === 'storage' && !sheet ? undefined : pane?.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? window.innerWidth);
      // Classic can overlay the keyboard without resizing the viewport or tile.
      // Intersect absolute edges so an already resized pane never pays twice.
      const inset = workspace && !workspace.classList.contains('layout-workspace--framed')
        ? parseFloat(workspace.style.getPropertyValue('--workspace-keyboard-inset')) || 0 : 0;
      const bottom = Math.min(top + (viewport?.height ?? window.innerHeight), window.innerHeight - inset);
      const gap = sheet ? 0 : 8;
      const x = Math.max(left, area?.width ? area.left : left) + gap;
      const y = Math.max(top, area?.height ? area.top : top, storageHeader?.getBoundingClientRect().bottom ?? top) + gap;
      const end = Math.min(right, area?.width ? area.right : right) - gap;
      const floor = Math.min(bottom, area?.height ? area.bottom : bottom) - gap;
      const width = Math.max(0, end - x);
      const below = Math.max(y, rect.bottom + gap);
      const above = Math.min(floor, rect.top - gap);
      const list = placement === 'launcher' ? panel.querySelector<HTMLElement>('.csd-agents') : null;
      const height = placement === 'launcher' ? Math.max(panel.scrollHeight, list?.scrollHeight ?? 0) : 0;
      const flip = placement === 'launcher' && floor - below < height && above - y > floor - below;
      const align = placement === 'switcher' ? rect.left + panel.offsetWidth : rect.right;
      const edge = Math.min(end, Math.max(x + panel.offsetWidth, align));
      const available = sheet ? floor - y : flip ? above - y : floor - below;
      const maxHeight = `${Math.max(0, available)}px`;
      setPosition({
        right: `${window.innerWidth - (sheet ? end : edge)}px`,
        'max-width': `${width}px`,
        'max-height': maxHeight,
        ...(placement === 'storage' ? { '--storage-available': maxHeight } : {}),
        ...(sheet || flip ? { bottom: `${window.innerHeight - (sheet ? floor : above)}px` } : { top: `${below}px` }),
      });
    }
    function onScroll(event: Event) {
      if (!(event.target instanceof Node) || event.target.contains(anchor)) update();
    }
    update();
    resize?.observe(panel);
    resize?.observe(anchor);
    if (bounds) resize?.observe(bounds);
    const panes = bounds && placement !== 'launcher' ? new MutationObserver(update) : undefined;
    if (bounds) panes?.observe(bounds, { subtree: true, attributes: true, attributeFilter: ['data-active', 'inert'] });
    if (workspace) panes?.observe(workspace, { attributes: true, attributeFilter: ['style', 'class', 'data-chat-compact'] });
    storageSheet?.addEventListener('change', update);
    window.addEventListener('resize', update);
    document.addEventListener('scroll', onScroll, true);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    onCleanup(() => {
      resize?.disconnect();
      panes?.disconnect();
      storageSheet?.removeEventListener('change', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('scroll', onScroll, true);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    });
  });
  return position;
}
