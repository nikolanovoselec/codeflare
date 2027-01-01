import { Component, Show, createSignal, createMemo, createEffect, createTrackedEffect, flush } from 'solid-js';
import { mdiChevronDown, mdiLayersTripleOutline, mdiViewSplitVertical } from '@mdi/js';
import Icon from './Icon';
import SessionDropdown, { type VibeSessionLaunch } from './SessionDropdown';
import type { MultiViewWorkspace, SessionWithStatus, SessionStatus, AgentType, TabConfig } from '../types';
import { createTerminalViewportClass, isMobile } from '../lib/mobile';
import { setSessionDropdownPolling } from '../stores/session-polling';
import { terminalWorkspaceStore } from '../stores/terminal-workspace';
import '../styles/session-switcher.css';

const statusDotVariant: Record<SessionStatus, 'success' | 'warning' | 'error' | 'default'> = {
  running: 'success',
  unreachable: 'warning',
  starting: 'warning',
  stopped: 'default',
  initializing: 'warning',
  stopping: 'warning',
  error: 'error',
};

interface SessionSwitcherProps {
  sessions: SessionWithStatus[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onStopSession: (id: string) => void;
  onKillSession?: (id: string) => void;
  onDeleteSession: (id: string, discardMemory?: string) => void;
  onCreateSession: (name: string, agentType?: AgentType, tabConfig?: TabConfig[]) => void;
  vibeLaunch?: VibeSessionLaunch;
  onOpenMultiView?: () => void;
  onCloseMultiView?: () => void;
}

const SessionSwitcher: Component<SessionSwitcherProps> = (props) => {
  let trigger!: HTMLDivElement;
  const [isOpen, setIsOpen] = createSignal(false);
  createEffect(isOpen, open => {
    if (!open) return;
    setSessionDropdownPolling(true);
    return () => setSessionDropdownPolling(false);
  });

  const viewport = createTerminalViewportClass();
  const activeSession = createMemo(() =>
    props.sessions.find(s => s.id === props.activeSessionId)
  );
  const [existingMultiView, setExistingMultiView] = createSignal<MultiViewWorkspace | null>(null);
  createTrackedEffect(() => {
    setExistingMultiView(terminalWorkspaceStore.reconcileMultiView(props.sessions, viewport()));
  });
  const activeMultiView = createMemo(() =>
    terminalWorkspaceStore.getActiveWorkspace().kind === 'multiview'
      ? existingMultiView()
      : null
  );
  const activeLabel = createMemo(() => activeMultiView()?.name || activeSession()?.name || 'No session');
  const uppercaseName = () => {
    const session = activeSession();
    return !isOpen() && !activeMultiView() && session?.status === 'running' && !!session.name;
  };

  const dotVariant = createMemo(() => {
    if (activeMultiView()) return 'success';
    const session = activeSession();
    return session ? statusDotVariant[session.status] : 'default';
  });

  const handleToggle = () => setIsOpen(open => !open);
  const handleClose = () => setIsOpen(false);

  const multiViewCapacity = createMemo(() => terminalWorkspaceStore.getMultiViewCapacity(viewport()));
  const handleLaunchMultiView = (sessionIds: string[]) => {
    const created = terminalWorkspaceStore.createOrUpdateMultiView(sessionIds, props.sessions, viewport());
    if (!created) return;
    // Opening reads the workspace saved by createOrUpdateMultiView.
    flush();
    props.onOpenMultiView?.();
  };

  return (
    <div class="session-switcher-wrapper">
      <div
        class={`session-switcher ${isMobile() ? 'session-switcher--mobile' : ''}`}
        ref={trigger}
        tabindex={0}
        aria-expanded={isOpen() ? 'true' : 'false'}
        aria-label={isMobile() ? 'Sessions' : undefined}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleToggle();
          }
        }}
        data-tour="switcher" data-testid="session-switcher"
        onClick={handleToggle}
        role="button"
      >
        <Show when={isMobile()}>
          <span data-testid="session-switcher-mobile-icon">
            <Icon path={mdiLayersTripleOutline} size={22} />
          </span>
        </Show>
        <Show when={!isMobile()}>
          <span class={`session-switcher__dot session-switcher__dot--${dotVariant()}`} />
          <span
            class={['session-switcher__name', { 'session-switcher__name--uppercase': uppercaseName() }]}
            data-testid="session-switcher-name"
          >
            {activeLabel()}
          </span>
          <span class={`session-switcher__chevron ${isOpen() ? 'session-switcher__chevron--open' : ''}`}>
            <Icon path={mdiChevronDown} size={18} />
          </span>
        </Show>
      </div>

      <Show when={multiViewCapacity() >= 2 && existingMultiView() && !activeMultiView()}>
        <button type="button" class="session-switcher__return" aria-label="Return to MultiView"
          title="Return to MultiView" onClick={() => { handleClose(); props.onOpenMultiView?.(); }}>
          <Icon path={mdiViewSplitVertical} size={20} aria-hidden="true" />
          <span>MultiView</span>
        </button>
      </Show>

      <SessionDropdown
        anchorRef={trigger}
        isOpen={isOpen()}
        sessions={props.sessions}
        activeSessionId={props.activeSessionId}
        onSelectSession={props.onSelectSession}
        onStopSession={props.onStopSession}
        onKillSession={props.onKillSession}
        onDeleteSession={props.onDeleteSession}
        onCreateSession={props.onCreateSession}
        vibeLaunch={props.vibeLaunch}
        onClose={handleClose}
        isMobileView={isMobile()}
        multiView={{
          capacity: multiViewCapacity(),
          existing: existingMultiView(),
          current: !!activeMultiView(),
          onLaunch: handleLaunchMultiView,
          onOpen: () => props.onOpenMultiView?.(),
          onClose: () => props.onCloseMultiView?.(),
        }}
      />
    </div>
  );
};

export default SessionSwitcher;
