import { type Component, For, Show, createMemo, createSignal, onCleanup, createEffect } from 'solid-js';
import { mdiPlus, mdiClose, mdiDragVertical } from '@mdi/js';
import Icon from './Icon';
import { sessionStore } from '../stores/session';
import { TERMINAL_TAB_CONFIG, getTabIcon, getTabDisplayName } from '../lib/terminal-config';
import { MAX_TERMINALS_PER_SESSION } from '../lib/constants';
import { isMobile } from '../lib/mobile';
import { LAYOUT_MIN_TABS } from '../stores/tiling';
import '../styles/terminal-tabs.css';

interface TerminalTabsProps {
  sessionId: string;
  inert?: boolean;
}

// Resolve tab label: live processName > session tabConfig > TERMINAL_TAB_CONFIG fallback
function resolveTabLabel(sessionId: string, tabId: string): string {
  // 1. Live processName from store
  const terminals = sessionStore.getTerminalsForSession(sessionId);
  const tab = terminals?.tabs.find(t => t.id === tabId);
  if (tab?.processName) return getTabDisplayName(tab.processName);

  // 2. Session's tabConfig label
  const session = sessionStore.sessions.find(s => s.id === sessionId);
  const tabCfg = session?.tabConfig?.find(tc => tc.id === tabId);
  if (tabCfg?.label) return tabCfg.label;

  // 3. Fallback to static config
  return TERMINAL_TAB_CONFIG[tabId]?.name || `Terminal ${tabId}`;
}

// Resolve tab icon: live processName > static config
function resolveTabIcon(sessionId: string, tabId: string): string {
  const terminals = sessionStore.getTerminalsForSession(sessionId);
  const tab = terminals?.tabs.find(t => t.id === tabId);
  if (tab?.processName) return getTabIcon(tab.processName);
  return TERMINAL_TAB_CONFIG[tabId]?.icon || TERMINAL_TAB_CONFIG['4'].icon;
}

const TerminalTabs: Component<TerminalTabsProps> = (props) => {
  const terminals = createMemo(() => sessionStore.getTerminalsForSession(props.sessionId));
  const canAddTab = createMemo(() => (terminals()?.tabs.length || 0) < MAX_TERMINALS_PER_SESSION);
  const canCloseTab = createMemo(() => (terminals()?.tabs.length || 0) > 1);

  // Mobile close popup state
  const [closePopupTabId, setClosePopupTabId] = createSignal<string | null>(null);
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;

  createEffect(closePopupTabId, tabId => {
    if (!tabId) return;
    const dismiss = () => setClosePopupTabId(null);
    // Do not catch the tap that opened the popup.
    const frame = requestAnimationFrame(() => {
      document.addEventListener('click', dismiss, { once: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('click', dismiss);
    };
  });

  const clearLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  const handlePointerDown = (tabId: string) => {
    if (cancelDrag || !isMobile() || tabId === '1') return;
    clearLongPress();
    longPressTimer = setTimeout(() => {
      // A synthesized click after release must not select the tab or dismiss its popup.
      suppressClickFor = tabId;
      setClosePopupTabId(tabId);
      longPressTimer = null;
    }, 500);
  };

  const handleContextMenu = (e: Event) => {
    if (isMobile()) e.preventDefault();
  };

  const orderedIds = createMemo(() => {
    const data = terminals();
    if (!data) return [];
    const ids = new Set(data.tabs.map(tab => tab.id));
    const order = data.tabOrder ?? [...ids];
    return [...(ids.has('1') ? ['1'] : []), ...order.filter(id => id !== '1' && ids.has(id))];
  });

  const handleAddTab = () => {
    sessionStore.addTerminalTab(props.sessionId);
  };

  const handleSelectTab = (terminalId: string) => {
    // On mobile, tapping the already-active tab shows the close popup (except tab 1)
    if (isMobile() && terminalId !== '1' && terminalId === terminals()?.activeTabId) {
      setClosePopupTabId(terminalId);
      return;
    }

    // Auto-disable tiling when clicking a tab outside the visible tiled set
    const tiling = sessionStore.getTilingForSession(props.sessionId);
    if (tiling?.enabled && tiling.layout !== 'tabbed') {
      const slotCount = LAYOUT_MIN_TABS[tiling.layout];
      const tabOrder = terminals()?.tabOrder || orderedIds();
      const visibleTabs = new Set(tabOrder.slice(0, slotCount));
      if (!visibleTabs.has(terminalId)) {
        sessionStore.setTilingLayout(props.sessionId, 'tabbed');
      }
    }

    sessionStore.setActiveTerminalTab(props.sessionId, terminalId);
  };

  const handleTabKeyDown = (event: KeyboardEvent, terminalId: string) => {
    if (event.currentTarget !== event.target) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleSelectTab(terminalId);
      return;
    }

    const tabs = orderedIds();
    const currentIndex = tabs.indexOf(terminalId);
    if (currentIndex < 0) return;
    let targetIndex: number | undefined;
    if (event.key === 'ArrowRight') targetIndex = (currentIndex + 1) % tabs.length;
    if (event.key === 'ArrowLeft') targetIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') targetIndex = 0;
    if (event.key === 'End') targetIndex = tabs.length - 1;
    if (targetIndex === undefined) return;

    event.preventDefault();
    const targetId = tabs[targetIndex];
    handleSelectTab(targetId);
    requestAnimationFrame(() => {
      strip.querySelector<HTMLElement>(`[data-tab-id="${targetId}"]`)?.focus();
    });
  };

  const handleCloseTab = (e: MouseEvent, terminalId: string) => {
    e.stopPropagation();
    setClosePopupTabId(null);
    if (terminalId === '1') return;
    if (canCloseTab()) {
      sessionStore.removeTerminalTab(props.sessionId, terminalId);
    }
  };

  let strip!: HTMLDivElement;
  const [drag, setDrag] = createSignal<{ id: string; offset: number } | null>(null);
  let cancelDrag: ((disposing?: boolean) => void) | undefined;
  let suppressClickFor: string | undefined;

  // A gesture belongs to the strip and order it started in, not a replacement session.
  createEffect(
    () => [props.sessionId, props.inert, orderedIds().join(',')] as const,
    (next, prev) => {
      if (!prev || next.every((value, i) => value === prev[i])) return;
      cancelDrag?.();
      clearLongPress();
      setClosePopupTabId(null);
    },
  );
  onCleanup(() => {
    cancelDrag?.(true);
    clearLongPress();
  });

  const startDrag = (event: PointerEvent, id: string) => {
    event.stopPropagation();
    if (props.inert || cancelDrag || event.button !== 0 || !event.isPrimary) return;
    const handle = event.currentTarget as HTMLElement;
    const order = orderedIds();
    const from = order.indexOf(id);
    if (from < 1 || order[0] !== '1') return;

    clearLongPress();
    suppressClickFor = undefined;
    let moved = false;
    const { pointerId, clientX, clientY } = event;
    const sessionId = props.sessionId;
    // Measure before translating the source, so its original slot stays a no-op.
    const slots = Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'), tab => tab.getBoundingClientRect());
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    handle.setPointerCapture(pointerId);

    const cancel = (disposing = false) => {
      listeners.abort();
      cancelDrag = undefined;
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      if (!disposing) setDrag(null);
    };
    cancelDrag = cancel;
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) cancel();
    };
    window.addEventListener('blur', () => cancel(), options);
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') cancel();
    }, options);
    window.addEventListener('pointercancel', onCancel, options);
    handle.addEventListener('lostpointercapture', onCancel, options);
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return;
      const offset = e.clientX - clientX;
      if (!moved && Math.hypot(offset, e.clientY - clientY) < 5) return;
      moved = true;
      suppressClickFor = id;
      setDrag({ id, offset });
    }, options);
    window.addEventListener('pointerup', e => {
      if (e.pointerId !== pointerId) return;
      cancel();
      if (!moved || props.inert || props.sessionId !== sessionId) return;
      const to = slots.findIndex(rect => e.clientX >= rect.left && e.clientX < rect.right
        && e.clientY >= rect.top && e.clientY < rect.bottom);
      if (to < 1 || to === from) return;
      const next = [...order];
      next.splice(from, 1);
      next.splice(to, 0, id);
      sessionStore.reorderTerminalTabs(sessionId, next);
    }, options);
  };

  return (
    <div ref={strip} class="terminal-tabs" data-tour="terminals" data-testid="terminal-tabs"
      role="tablist" aria-label="Terminals" inert={!!props.inert}>
      <For each={orderedIds()}>
        {id => {
          const active = () => id === terminals()?.activeTabId;
          const dragging = () => drag()?.id === id;
          const label = () => resolveTabLabel(props.sessionId, id);
          return (
            <div style={{ position: 'relative' }}>
              <div
                class={{
                  'terminal-tab': true,
                  'terminal-tab--active': active(),
                  'terminal-tab--dragging': dragging(),
                  'sortable-ghost': dragging(),
                }}
                style={dragging() ? { transform: `translateX(${drag()?.offset}px)`, transition: 'none' } : undefined}
                data-testid={`terminal-tab-${id}`}
                data-tab-id={id}
                data-type={label()}
                data-active={active() ? 'true' : 'false'}
                role="tab"
                tabindex={active() ? 0 : -1}
                aria-selected={active() ? 'true' : 'false'}
                onClick={e => {
                  if (suppressClickFor === id) {
                    suppressClickFor = undefined;
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  handleSelectTab(id);
                }}
                onKeyDown={e => handleTabKeyDown(e, id)}
                onPointerDown={() => {
                  suppressClickFor = undefined;
                  handlePointerDown(id);
                }}
                onPointerUp={clearLongPress}
                onPointerLeave={clearLongPress}
                onPointerCancel={clearLongPress}
                onContextMenu={handleContextMenu}
              >
                <Show when={id !== '1'}>
                  <div
                    class="terminal-tab-drag-handle"
                    data-testid={`terminal-tab-${id}-drag-handle`}
                    aria-hidden="true"
                    style={{ 'touch-action': 'none', 'user-select': 'none' }}
                    onPointerDown={e => startDrag(e, id)}
                  >
                    <Icon path={mdiDragVertical} size={14} />
                  </div>
                </Show>
                <Icon path={resolveTabIcon(props.sessionId, id)} size={14} class="terminal-tab-icon"
                  data-testid={`terminal-tab-${id}-icon`} />
                <span class="terminal-tab-label">{label()}</span>
                <Show when={id !== '1' && canCloseTab()}>
                  <button type="button" class="terminal-tab-close" data-testid={`terminal-tab-${id}-close`}
                    onClick={e => handleCloseTab(e, id)} title="Close terminal">
                    <Icon path={mdiClose} size={14} />
                  </button>
                </Show>
              </div>
              <Show when={closePopupTabId() === id}>
                <div class="terminal-tab-close-popup" data-testid={`close-popup-${id}`} onClick={e => e.stopPropagation()}>
                  <button type="button" class="terminal-tab-close-popup-btn" data-testid={`close-popup-btn-${id}`}
                    onClick={e => handleCloseTab(e, id)}>
                    <Icon path={mdiClose} size={14} />
                    Close
                  </button>
                </div>
              </Show>
            </div>
          );
        }}
      </For>

      <Show when={canAddTab()}>
        <button
          type="button"
          class="terminal-tab-add"
          data-tour="new-terminal" data-testid="terminal-tab-add"
          onClick={handleAddTab}
          title="New terminal (max 6)"
        >
          <Icon path={mdiPlus} size={16} />
        </button>
      </Show>
    </div>
  );
};

export default TerminalTabs;
