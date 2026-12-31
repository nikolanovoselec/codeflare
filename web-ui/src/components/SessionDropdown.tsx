import { Component, Show, For, createSignal, createMemo, createEffect, flush } from 'solid-js';
import { mdiChevronDown, mdiChevronUp, mdiLayersTripleOutline, mdiPlus } from '@mdi/js';
import Icon from './Icon';
import SelectableSessionCard from './SelectableSessionCard';
import MultiViewActionRow from './MultiViewActionRow';
import SessionContextMenu from './SessionContextMenu';
import { createOverlayPosition } from '../lib/overlay-position';
import { SessionAgentChoices } from './CreateSessionDialog';
import type { MultiViewWorkspace, SessionWithStatus, AgentType, TabConfig } from '../types';
import { sessionStore } from '../stores/session';
import { fitRecentSessions, orderedSessionCards, isShutdownInProgress, recoveryDeleteFence, seedBlocksResume, sessionCardStatus } from '../lib/session-presentation';
import { generateSessionName } from '../lib/session-utils';
import '../styles/session-dropdown.css';

const canSelectForMultiView = (session: SessionWithStatus) => session.workspace !== 'vscode' && !isShutdownInProgress(session.shutdownPhase)
  && ['running', 'initializing'].includes(sessionCardStatus(session));

export interface VibeSessionLaunch {
  disabled: boolean;
  create: (name: string) => void;
}

interface SessionDropdownProps {
  anchorRef?: HTMLElement;
  isOpen: boolean;
  sessions: SessionWithStatus[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onStopSession: (id: string) => void;
  onKillSession?: (id: string) => void;
  onDeleteSession: (id: string, discardMemory?: string) => void;
  onCreateSession: (name: string, agentType?: AgentType, tabConfig?: TabConfig[]) => void;
  vibeLaunch?: VibeSessionLaunch;
  onClose: () => void;
  isMobileView: boolean;
  multiView?: {
    capacity: number;
    existing: MultiViewWorkspace | null;
    current?: boolean;
    onLaunch: (sessionIds: string[]) => void;
    onOpen: () => void;
    onClose: () => void;
  };
}

const SessionDropdown: Component<SessionDropdownProps> = (props) => {
  const [menuState, setMenuState] = createSignal<{ isOpen: boolean; position: { x: number; y: number }; session: SessionWithStatus | null }>({
    isOpen: false,
    position: { x: 0, y: 0 },
    session: null,
  });
  const visibleSessions = createMemo(() => orderedSessionCards(props.sessions));
  const [selectingMultiView, setSelectingMultiView] = createSignal(false);
  const [optionsOpen, setOptionsOpen] = createSignal(false);
  const menuSession = createMemo(() => visibleSessions().find(session =>
    session.id === menuState().session?.id));
  const recoveryDeleteToken = () => {
    const session = menuSession();
    const fence = recoveryDeleteFence(session);
    return fence && session && !sessionStore.isMemoryRetryPending(session.id) ? fence : undefined;
  };
  const menuStatus = () => { const session = menuSession(); return session && sessionCardStatus(session); };
  const [expanded, setExpanded] = createSignal(false);
  let createButton!: HTMLButtonElement;
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const position = createOverlayPosition(() => {
    const anchor = props.anchorRef;
    const menu = panel();
    if (!props.isOpen || !anchor || !menu || (props.vibeLaunch && props.isMobileView)) return;
    // Vibe's header moves with centered Chat. Fit the popover below the trigger,
    // not inside a potentially compact conversation. Phones keep the CSS sheet.
    const bounds = props.vibeLaunch ? undefined : anchor.closest('.layout-workspace')?.querySelector<HTMLElement>('.layout-middle');
    return { anchor, panel: menu, bounds, placement: 'switcher' };
  });
  const launchDisabled = () => props.vibeLaunch?.disabled || sessionStore.preseedUpgrading
    || sessionStore.preseedUpgradeFailed || sessionStore.managedReleaseStatus === 'upgrading'
    || sessionStore.managedReleaseStatus === 'update_pending';
  const codeMenuOpen = () => props.isOpen && !props.vibeLaunch;
  createEffect(() => codeMenuOpen() && !launchDisabled(), available => {
    if (!available) setExpanded(false);
  });
  createEffect(() => props.isOpen, open => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || menuState().isOpen) return;
      if (optionsOpen()) {
        setOptionsOpen(false);
        panel()?.querySelector<HTMLButtonElement>('.multiview-current button')?.focus();
      } else if (expanded()) {
        setExpanded(false);
        createButton.focus();
      } else if (selectingMultiView()) {
        cancelSelection();
      } else {
        props.onClose();
        props.anchorRef?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  });
  const [selectedMultiViewIds, setSelectedMultiViewIds] = createSignal<string[]>([]);
  const [limitHit, setLimitHit] = createSignal(false);

  const liveSessions = createMemo(() =>
    visibleSessions().filter(canSelectForMultiView)
  );

  const capacity = () => props.multiView?.capacity ?? 0;
  const multiViewDisabled = createMemo(() => capacity() < 2);
  const showMultiViewRow = createMemo(() => !multiViewDisabled() && (selectingMultiView() || !!props.multiView?.existing || liveSessions().length >= 2));
  const liveSelection = createMemo(() => selectedMultiViewIds()
    .filter(id => liveSessions().some(s => s.id === id)).slice(0, capacity()));
  const pair = createMemo(() => {
    const eligible = liveSessions();
    if (eligible.length !== 2) return [];
    return eligible[1]?.id === props.activeSessionId ? [...eligible].reverse() : eligible;
  });
  const memberNames = createMemo(() => {
    const saved = props.multiView?.existing;
    if (!saved && !pair().length) return capacity() === 2 ? 'Choose 2 sessions' : `Choose 2–${capacity()} sessions`;
    const members = saved ? saved.memberSessionIds.map(id => props.sessions.find(s => s.id === id)) : pair();
    return members.map(session => session?.name || 'Unnamed session').join(' + ');
  });
  const resetSelection = () => {
    setSelectingMultiView(false);
    setSelectedMultiViewIds([]);
    setLimitHit(false);
  };
  const cancelSelection = () => {
    resetSelection();
    flush();
    (panel()?.querySelector<HTMLButtonElement>('.multiview-open') ?? createButton)?.focus();
  };
  createEffect(() => props.isOpen && props.multiView?.current, current => {
    if (!current) setOptionsOpen(false);
  });
  createEffect(() => ({
    reset: !props.isOpen || multiViewDisabled() || !!props.multiView?.existing,
    selection: liveSelection(),
    requested: selectedMultiViewIds().length,
  }), ({ reset, selection, requested }) => {
    if (reset) {
      if (selectingMultiView()) resetSelection();
      return;
    }
    if (selection.length < requested) {
      setSelectedMultiViewIds(selection);
      setLimitHit(false);
    }
  });

  createEffect(() => [props.isOpen && panel(), visibleSessions(), expanded(), selectingMultiView(), showMultiViewRow()] as const, ([menu]) => {
    if (!menu) return;
    const list = menu.querySelector<HTMLElement>('.session-dropdown__list');
    if (!list) return;
    const measure = () => fitRecentSessions(list, menu);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    for (const child of menu.children) observer.observe(child);
    for (const row of list.children) observer.observe(row);
    return () => observer.disconnect();
  });

  const handleMultiViewAction = () => {
    const config = props.multiView;
    if (!config || multiViewDisabled() || config.current) return;
    if (config.existing) {
      config.onOpen();
    } else if (selectingMultiView()) {
      if (liveSelection().length < 2) return;
      config.onLaunch(liveSelection());
      resetSelection();
    } else if (pair().length === 2) {
      config.onLaunch(pair().map(session => session.id));
    } else {
      if (liveSessions().length < 2) return;
      const active = liveSessions().find(session => session.id === props.activeSessionId);
      setExpanded(false);
      setSelectedMultiViewIds(active ? [active.id] : []);
      setSelectingMultiView(true);
      flush();
      panel()?.querySelector<HTMLButtonElement>('.multiview-picker button')?.focus();
      return;
    }
    props.onClose();
  };

  const toggleMultiViewSession = (session: SessionWithStatus) => {
    if (!canSelectForMultiView(session)) return;
    const current = liveSelection();
    if (current.includes(session.id)) {
      setSelectedMultiViewIds(current.filter((id) => id !== session.id));
      setLimitHit(false);
      return;
    }
    if (current.length >= capacity()) {
      setLimitHit(true);
      return;
    }
    setSelectedMultiViewIds([...current, session.id]);
    setLimitHit(false);
  };

  const handleCardSelect = (session: SessionWithStatus) => {
    if (isShutdownInProgress(session.shutdownPhase) || seedBlocksResume(session, sessionStore)) return;
    if (selectingMultiView()) {
      toggleMultiViewSession(session);
      return;
    }
    props.onSelectSession(session.id);
    props.onClose();
  };

  const handleMenuClick = (e: MouseEvent, session: SessionWithStatus) => {
    setMenuState({
      isOpen: true,
      position: { x: e.clientX, y: e.clientY },
      session,
    });
  };

  const handleMenuClose = () => {
    setMenuState({ isOpen: false, position: { x: 0, y: 0 }, session: null });
  };

  const submitSessionAction = (id: string, submit: () => void) => {
    if (id === props.activeSessionId) {
      handleMenuClose();
      props.onClose();
    }
    submit();
  };

  createEffect(() => menuState().isOpen && !menuSession(), stale => {
    if (stale) handleMenuClose();
  });

  const handleAgentSelect = (agentType: AgentType, tabConfig?: TabConfig[]) => {
    setExpanded(false);
    const name = generateSessionName(agentType, props.sessions);
    props.onCreateSession(name, agentType, tabConfig);
    props.onClose();
  };

  const handleNewSession = () => {
    const vibe = props.vibeLaunch;
    if (!vibe) {
      setExpanded(open => !open);
    } else if (!vibe.disabled) {
      setExpanded(false);
      props.onClose();
      vibe.create(generateSessionName('pi', props.sessions));
    }
  };

  return (
    <Show when={props.isOpen}>
      <div class="session-dropdown__backdrop" onClick={props.onClose} />
      <div
        class={['session-dropdown', {
          'session-dropdown--bottom-sheet': props.isMobileView,
          'session-dropdown--popover': !props.isMobileView,
          'session-dropdown--code': !props.vibeLaunch,
        }]}
        ref={setPanel}
        style={position()}
        data-testid="session-dropdown"
      >
        <h2 data-tour="switcher-title" class="session-dropdown__title"><Icon path={mdiLayersTripleOutline} size={19} aria-hidden="true" />Sessions</h2>
        <button
          type="button"
          ref={createButton}
          aria-expanded={props.vibeLaunch ? undefined : expanded() ? 'true' : 'false'}
          class="session-dropdown__new-session"
          data-tour="switcher-new" data-testid="session-dropdown-new"
          disabled={launchDisabled()}
          aria-label={sessionStore.managedReleaseStatus === 'update_pending' ? 'Session environment update pending until session stops' : sessionStore.preseedUpgrading || sessionStore.managedReleaseStatus === 'upgrading' ? 'Updating session environment' : 'New Session'}
          onClick={handleNewSession}
        >
          <Icon path={mdiPlus} size={16} />
          <span>{sessionStore.managedReleaseStatus === 'update_pending' ? 'Update pending' : sessionStore.preseedUpgrading || sessionStore.managedReleaseStatus === 'upgrading' ? 'Updating' : 'New Session'}</span>
          <Show when={!props.vibeLaunch}>
            <Icon path={expanded() ? mdiChevronUp : mdiChevronDown} size={20} aria-hidden="true" />
          </Show>
        </button>
        <Show when={expanded() && !launchDisabled() && !props.vibeLaunch}>
          <SessionAgentChoices onSelect={handleAgentSelect} />
        </Show>

        <Show when={showMultiViewRow()}>
          <MultiViewActionRow
            mode={props.multiView?.current ? 'current' : props.multiView?.existing ? 'return' : selectingMultiView() ? 'selecting' : 'start'}
            members={memberNames()}
            layoutName={props.multiView?.existing?.name}
            capacity={capacity()}
            count={liveSelection().length}
            optionsOpen={optionsOpen()}
            onToggleOptions={() => setOptionsOpen(open => !open)}
            onOpen={handleMultiViewAction}
            onCancel={cancelSelection}
            onRemove={() => {
              if (!props.multiView?.current) return;
              props.multiView.onClose();
              props.onClose();
            }}
          />
          <div
            role="status"
            data-testid="session-dropdown-multiview-limit"
            data-visible={limitHit() ? 'true' : 'false'}
            class="session-dropdown__multiview-limit"
          >
            MultiView selection limit reached.
          </div>
        </Show>

        <div class="session-dropdown__list">
          <For each={visibleSessions()}>
            {(session) => {
              const selected = createMemo(() => liveSelection().includes(session.id));
              const disabled = createMemo(() =>
                selectingMultiView() && !canSelectForMultiView(session)
              );
              return (
                <SelectableSessionCard
                  session={session}
                  isActive={session.id === props.activeSessionId}
                  selected={selected()}
                  selecting={selectingMultiView()}
                  disabled={disabled()}
                  onSelect={() => handleCardSelect(session)}
                  onStop={() => submitSessionAction(session.id, () => props.onStopSession(session.id))}
                  onDelete={() => submitSessionAction(session.id, () => props.onDeleteSession(session.id))}
                  onMenuClick={handleMenuClick}
                />
              );
            }}
          </For>
        </div>
      </div>

      <Show when={menuState().isOpen && menuSession()?.id} keyed>
        {id => (
          <SessionContextMenu
            isOpen
            position={menuState().position}
            canStop={!isShutdownInProgress(menuSession()?.shutdownPhase)
              && (['running', 'initializing', 'starting', 'unreachable', 'stopping'].includes(menuStatus() ?? '')
                || (menuSession()?.workspace === 'vscode' && menuStatus() === 'error'))}
            canKill={isShutdownInProgress(menuSession()?.shutdownPhase)
              || ['starting', 'running', 'unreachable', 'stopping'].includes(menuStatus() ?? '')}
            onKill={() => { if (menuSession()?.id === id) submitSessionAction(id, () => {
              if (props.onKillSession) props.onKillSession(id); else void sessionStore.killSession(id);
            }); }}
            stopLabel={menuStatus() === 'stopping' ? 'Retry Stop' : 'Stop'}
            sessionName={menuSession()?.name ?? ''}
            onStop={() => { if (menuSession()?.id === id) submitSessionAction(id, () => props.onStopSession(id)); }}
            canDelete={menuSession()?.shutdownPhase !== 'memory-not-merged' || !!recoveryDeleteToken()}
            discardMemory={recoveryDeleteToken()}
            onDelete={token => { if (menuSession()?.id === id) submitSessionAction(id, () => {
              if (token) props.onDeleteSession(id, token); else props.onDeleteSession(id);
            }); }}
            onRename={name => { if (menuSession()?.id === id) void sessionStore.renameSession(id, name); }}
            onClose={handleMenuClose}
          />
        )}
      </Show>
    </Show>
  );
};

export default SessionDropdown;
