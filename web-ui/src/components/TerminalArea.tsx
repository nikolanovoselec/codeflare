import { type Component, For, Show, createEffect, createMemo, untrack, type Setter } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { PiWorkspaceModeBinding } from './PiWorkspaceMode';
import Terminal from './Terminal';
import TerminalTabs from './TerminalTabs';
import TilingButton from './TilingButton';
import TilingOverlay from './TilingOverlay';
import TiledTerminalContainer from './TiledTerminalContainer';
import TerminalGrid, { type TerminalGridPane } from './TerminalGrid';
import FloatingTerminalButtons from './FloatingTerminalButtons';
import InitProgress from './InitProgress';
import Dashboard from './Dashboard';
import type { MigrationRetry } from './MigrationRetryNotice';
import { sessionStore } from '../stores/session';
import { terminalStore } from '../stores/terminal';
import { terminalWorkspaceStore } from '../stores/terminal-workspace';
import { resolveTerminalMode, type TileLayout, type AgentType, type TabConfig, type PiSurface, type SessionWithStatus, type VisibleTerminalPane } from '../types';
import { generateSessionName } from '../lib/session-utils';
import { isMobile, isTouchDevice } from '../lib/mobile';

interface TerminalAreaProps {
  workspaceMode?: PiWorkspaceModeBinding;
  renderSessionVault?: (session: SessionWithStatus) => JSX.Element;
  launchingVibe?: boolean;
  migrationRetry: MigrationRetry;
  repositoryRestoreNotices?: JSX.Element;
  showTerminal: boolean;
  resettingBehindStorage?: boolean;
  showPiWebPanel?: boolean;
  preparePiWebPanel?: boolean;
  prepareNativeTerminal?: boolean;
  codeAttachment?: { terminalId: string; onAttached: () => void };
  preserveDomFocus?: () => boolean;
  handoffPending?: boolean;
  switchShadeVisible?: boolean;
  piWebTerminalConnect?: boolean;
  retainPiWebPanel?: boolean;
  parkedTerminalPane?: VisibleTerminalPane;
  piWebPanel?: JSX.Element;
  multiViewChats?: ReadonlyMap<string, { frame?: unknown; message?: string }>;
  piWebOpenReady?: boolean;
  onOpenChatStartup?: (sessionId: string, phoneTap: boolean) => void;
  piWebShowDuringStartup?: boolean;
  piWebTerminalStatus?: JSX.Element;
  showTilingOverlay: boolean;
  onTilingButtonClick: () => void;
  onSelectTilingLayout: (layout: TileLayout) => void;
  onCloseTilingOverlay: () => void;
  onTileClick: (tabId: string) => void;
  onOpenSessionById: (sessionId: string) => void;
  onWorkspaceReady?: (sessionId: string) => void;
  onOpenMultiView?: () => void;
  onDashboardSessionSelect?: (sessionId: string, surface?: PiSurface) => void;
  onStartSession: (id: string, surface?: PiSurface) => void;
  onOpenVscodeSession: (id: string) => void;
  onStopSession: (id: string) => void;
  onDeleteSession: (id: string, discardMemory?: string) => void;
  onCreateSession: (name: string, agentType?: AgentType, tabConfig?: TabConfig[], surface?: PiSurface, implicitAgent?: boolean, repo?: string) => void | Promise<void>;
  onTerminalError: Setter<string | null>;
  error: string | null;
  onDismissError: () => void;
  onStorageEntry?: () => Promise<boolean>;
  viewState: 'dashboard' | 'expanding' | 'terminal' | 'collapsing';
  userName?: string;
  onSettingsClick?: () => void;
  enterpriseMode?: boolean;
}

const TerminalArea: Component<TerminalAreaProps> = (props) => {
  const showNativeTerminal = () => props.showTerminal && !props.showPiWebPanel;
  const mountNativeTerminal = () => showNativeTerminal() || (props.showTerminal && props.prepareNativeTerminal);
  const nativeInteractive = () => showNativeTerminal() && !props.handoffPending;
  const nativeConnect = (terminalId: string) => {
    if (props.prepareNativeTerminal && !showNativeTerminal()) return props.codeAttachment?.terminalId === terminalId;
    return props.piWebTerminalConnect ?? true;
  };

  const handoffCallback = (terminalId: string) => {
    const attachment = props.codeAttachment;
    return attachment?.terminalId === terminalId ? attachment.onAttached : undefined;
  };

  // Derive session state from store directly (avoids prop drilling from Layout)
  const activeSession = createMemo(() => sessionStore.getActiveSession() ?? null);
  const activeSessionId = () => sessionStore.activeSessionId;
  const isHerdrSession = () => resolveTerminalMode(activeSession()?.terminalMode) === 'herdr';
  const activeTerminalSession = createMemo(() => {
    const session = activeSession();
    return terminalWorkspaceStore.isTerminalSession(session) ? session : null;
  });
  const terminalSessionsById = createMemo(() => new Map(
    sessionStore.sessions
      .filter((session) => terminalWorkspaceStore.isTerminalSession(session))
      .map((session) => [session.id, session] as const),
  ));

  const visiblePanes = createMemo(() => terminalWorkspaceStore.getVisiblePanes()
    .filter((pane) => terminalSessionsById().has(pane.sessionId)));
  const focusedPaneId = createMemo(() => terminalWorkspaceStore.getFocusedPaneId());
  const isMultiViewWorkspace = createMemo(() =>
    visiblePanes().some((pane) => pane.source === 'multiview')
  );
  const gridVisible = () => showNativeTerminal() && isMultiViewWorkspace();
  const focusedCode = () => !isMultiViewWorkspace() || visiblePanes().some(pane =>
    pane.id === focusedPaneId() && !props.multiViewChats?.has(pane.sessionId));
  const singleSessionPane = createMemo(() => {
    const session = activeTerminalSession();
    if (!session) return null;
    return visiblePanes().find((pane) => pane.source === 'session' && pane.sessionId === session.id) ?? null;
  });

  const isActiveSessionInitializing = createMemo(() => {
    const id = activeSessionId();
    return id ? sessionStore.isSessionInitializing(id) : false;
  });

  const chatStartupOverlay = () => props.showTerminal && props.showPiWebPanel && isActiveSessionInitializing() && !props.piWebShowDuringStartup;
  const chatVisible = () => props.showTerminal && props.showPiWebPanel && !chatStartupOverlay();

  const activeTiling = createMemo(() => {
    const session = activeTerminalSession();
    if (!session) return null;
    return sessionStore.getTilingForSession(session.id);
  });

  const activeTabOrder = createMemo(() => {
    const session = activeTerminalSession();
    if (!session) return null;
    return sessionStore.getTabOrder(session.id);
  });

  const activeTerminals = createMemo(() => {
    const session = activeTerminalSession();
    if (!session) return null;
    return sessionStore.getTerminalsForSession(session.id);
  });

  const showTiledStartupQuestion = () => {
    const id = activeSessionId();
    return !!id && showNativeTerminal() && activeTerminals()?.tabs.some(tab => tab.id === '1')
      && sessionStore.getInitProgressForSession(id)?.terminalStartupQuestion === true && terminalStore.isConnected(id, '1');
  };

  const resolveTerminalIdForSession = (sessionId: string) => {
    const session = sessionStore.sessions.find((candidate) => candidate.id === sessionId);
    return resolveTerminalMode(session?.terminalMode) === 'herdr'
      ? '1'
      : sessionStore.getTerminalsForSession(sessionId)?.activeTabId || '1';
  };

  const sessionNamesById = createMemo<{ key: string; names: Map<string, string> }>(previous => {
    const entries = sessionStore.sessions.map((session) => [session.id, session.name] as const);
    const key = entries.map(([id, name]) => `${id}\u0000${name}`).join('\u0001');
    if (previous?.key === key) return previous;
    return { key, names: new Map(entries) };
  });

  createEffect(() => {
    if (!mountNativeTerminal()) return;
    if (isMultiViewWorkspace()) return;

    const session = activeTerminalSession();
    if (!session) return;
    return { session, terminalId: resolveTerminalIdForSession(session.id) };
  }, workspace => {
    if (workspace) terminalWorkspaceStore.setSingleSessionWorkspace(workspace.session.id, workspace.terminalId, workspace.session);
  });

  const multiViewGridPanes = createMemo<TerminalGridPane<VisibleTerminalPane>[]>((previous) => {
    const panes = visiblePanes().filter((pane) => pane.source === 'multiview');
    const previousIds = previous?.map((pane) => pane.id).join('\u0000');
    const nextIds = panes.map((pane) => pane.id).join('\u0000');
    if (previous && previousIds === nextIds) return previous;

    return panes.map((pane) => ({
      id: pane.id,
      data: pane,
      get active() { return pane.id === focusedPaneId(); },
    }));
  });

  const standardPane = () => mountNativeTerminal() && !isMultiViewWorkspace() && (isHerdrSession() || !activeTiling()?.enabled)
    ? singleSessionPane() : props.parkedTerminalPane;
  const standardPaneKeys = () => {
    const pane = standardPane();
    return pane ? [`${pane.sessionId}:${pane.terminalId}:${terminalSessionsById().get(pane.sessionId)?.generation ?? ''}`] : [];
  };

  return (
    <main class="layout-main">
      {/* Error display */}
      <Show when={props.error}>
        <div class="layout-error">
          <span>{props.error}</span>
          <button type="button" onClick={props.onDismissError}>
            Dismiss
          </button>
        </div>
      </Show>

      <Show when={showNativeTerminal()}>{props.piWebTerminalStatus}</Show>

      {/* Terminal tabs - show when active session is running/initializing */}
      <Show when={showNativeTerminal() && activeTerminalSession() && !isMultiViewWorkspace() && !isHerdrSession()}>
        <TerminalTabs sessionId={activeTerminalSession()!.id} inert={props.switchShadeVisible} />
      </Show>

      {props.repositoryRestoreNotices}

      {/* The keyed list owns live iframes. CSS places them alongside Code
          slots without moving a document on entry, exit or pane focus. */}
      <TerminalGrid
        layout={gridVisible() ? terminalWorkspaceStore.getLayout() : undefined}
        hasExternalSlot={pane => !!props.multiViewChats?.get(pane.sessionId)?.frame}
        panes={multiViewGridPanes()}
        onPaneClick={(paneId) => terminalWorkspaceStore.setFocusedPane(paneId)}
        renderPane={(pane) => {
          const sessionName = createMemo(() => sessionNamesById().names.get(pane.data.sessionId) || 'Terminal');
          return (
            <Show when={!props.multiViewChats?.has(pane.data.sessionId)}
              fallback={<div class="pi-web-chat__space" role="status">{props.multiViewChats?.get(pane.data.sessionId)?.message}</div>}>
              <Terminal
                sessionId={pane.data.sessionId}
                terminalId={pane.data.terminalId}
                agentType={terminalSessionsById().get(pane.data.sessionId)?.agentType}
                sessionName={sessionName()}
                terminalMode={resolveTerminalMode(terminalSessionsById().get(pane.data.sessionId)?.terminalMode)}
                active={true}
                visible={true}
                focused={pane.active}
                connect={true}
                alwaysObserveResize={true}
                hideInitProgress={true}
                onActivate={() => terminalWorkspaceStore.setFocusedPane(pane.id)}
                onError={props.onTerminalError}
                onInitComplete={() => props.onOpenSessionById(pane.data.sessionId)}
              />
            </Show>
          );
        }}
      >
        <Show when={(props.showTerminal && (props.showPiWebPanel || props.preparePiWebPanel)) || props.retainPiWebPanel}>
          <Show when={chatStartupOverlay()}>
            <div class="terminal-init-overlay">
              <InitProgress
                sessionName={activeSession()?.name || 'Terminal'}
                userName={props.userName}
                progress={sessionStore.getInitProgressForSession(activeSessionId()!)}
                openReady={props.piWebOpenReady === true}
                onReady={() => { const id = activeSessionId(); if (id) props.onWorkspaceReady?.(id); }}
                onOpen={event => {
                  const id = activeSessionId();
                  if (!id || !chatStartupOverlay() || !props.piWebOpenReady) return;
                  // Older touch browsers expose a MouseEvent for a tap. A
                  // keyboard/AT click has no click count; never borrow its focus.
                  const phoneTap = event.detail > 0 && isMobile() && isTouchDevice()
                    && (!('pointerType' in event) || event.pointerType === 'touch');
                  const openChat = props.onOpenChatStartup;
                  if (openChat) openChat(id, phoneTap);
                  else props.onOpenSessionById(id);
                }}
              />
            </div>
          </Show>
          <div class={['pi-web-chat', { 'layout-hidden-handoff-pane': !!props.preparePiWebPanel && !chatVisible() }]} style={{
            display: gridVisible() ? 'contents' : props.showTerminal && (props.showPiWebPanel || props.preparePiWebPanel) ? undefined : 'none',
            visibility: gridVisible() || chatVisible() ? undefined : 'hidden',
          }}
            inert={!gridVisible() && (!chatVisible() || (!!props.handoffPending && !props.piWebShowDuringStartup))}>
            {props.piWebPanel}
          </div>
        </Show>
      </TerminalGrid>

      {/* Terminal container: render only visible workspace panes.
          Hidden (display:none) when on dashboard to prevent bleed-through and
          floating buttons from appearing during session creation. */}
      <div class={['layout-terminal-container', { 'layout-hidden-handoff-pane': !!props.prepareNativeTerminal && !showNativeTerminal() }]}
        style={{ display: gridVisible() ? 'contents' : mountNativeTerminal() ? undefined : 'none', opacity: props.prepareNativeTerminal && !showNativeTerminal() ? 0 : undefined }}
        inert={!nativeInteractive()}>
        {/* Tiling button - only show when active session is running with 2+ tabs */}
        <Show when={showNativeTerminal() && !isMultiViewWorkspace() && !isHerdrSession() && activeTerminalSession() && activeTerminals()}>
          <div class="layout-tiling-button-wrapper">
            <TilingButton
              sessionId={activeTerminalSession()!.id}
              tabCount={activeTerminals()?.tabs.length || 0}
              isActive={activeTiling()?.enabled || false}
              onClick={props.onTilingButtonClick}
            />
            {/* Tiling overlay - positioned relative to button wrapper */}
            <Show when={props.showTilingOverlay}>
              <TilingOverlay
                tabCount={activeTerminals()?.tabs.length || 0}
                currentLayout={activeTiling()?.layout || 'tabbed'}
                onSelectLayout={props.onSelectTilingLayout}
                onClose={props.onCloseTilingOverlay}
              />
            </Show>
          </div>
        </Show>

        {/* Floating ESC/TAB buttons for mobile - only in terminal view */}
        <FloatingTerminalButtons showTerminal={showNativeTerminal() && focusedCode()} />

        {/* Tiled terminal view - when tiling is enabled */}
        <Show when={mountNativeTerminal() && !isMultiViewWorkspace() && !isHerdrSession() && activeTiling()?.enabled && activeTerminals() && activeTerminalSession()
          && `${activeTerminalSession()!.id}:${activeTerminalSession()!.generation ?? ''}`} keyed>
          {(_workspaceKey) => <>
            {/* Single InitProgress overlay for tiled mode (instead of per-terminal) */}
            <Show when={isActiveSessionInitializing()}>
              <div class="terminal-init-overlay" style={{ display: showTiledStartupQuestion() ? 'none' : undefined }}>
                <InitProgress
                  sessionName={activeSession()?.name || 'Terminal'}
                  userName={props.userName}
                  progress={sessionStore.getInitProgressForSession(activeSessionId()!)}
                  onOpen={() => props.onOpenSessionById(activeSessionId()!)}
                  onReady={showNativeTerminal() && !showTiledStartupQuestion()
                    ? () => { const id = activeSessionId(); if (id) props.onWorkspaceReady?.(id); } : undefined}
                />
              </div>
            </Show>
            <TiledTerminalContainer
              sessionId={activeTerminalSession()!.id}
              terminals={activeTerminals()!.tabs}
              tabOrder={activeTabOrder() || []}
              layout={activeTiling()!.layout}
              activeTabId={activeTerminals()!.activeTabId}
              onTileClick={props.onTileClick}
              renderTerminal={(tabId, _slotIndex) => {
                const session = untrack(activeTerminalSession);
                if (!session) return null;
                return (
                  <Terminal
                    sessionId={session.id}
                    terminalId={tabId}
                    agentType={session.agentType}
                    sessionName={activeTerminalSession()?.name || session.name}
                    terminalMode={resolveTerminalMode(activeTerminalSession()?.terminalMode ?? session.terminalMode)}
                    active={nativeInteractive()}
                    visible={showNativeTerminal()}
                    focused={nativeInteractive() && tabId === activeTerminals()!.activeTabId}
                    connect={nativeConnect(tabId)}
                    preserveDomFocus={props.preserveDomFocus}
                    onHandoffAttached={handoffCallback(tabId)}
                    alwaysObserveResize={nativeInteractive()}
                    hideInitProgress={true}
                    onError={props.onTerminalError}
                    onInitComplete={() => props.onOpenSessionById(session.id)}
                  />
                );
              }}
            />
          </>}
        </Show>

        {/* Reuse one tabbed instance by identity instead of remounting it when the pane store clears on Dashboard. */}
        <For each={standardPaneKeys()}>{() => {
          const pane = untrack(standardPane)!;
          const session = () => terminalSessionsById().get(pane.sessionId);
          return (
            <Terminal sessionId={pane.sessionId} terminalId={pane.terminalId}
              sessionName={session()?.name || 'Terminal'} userName={props.userName}
              agentType={session()?.agentType} terminalMode={resolveTerminalMode(session()?.terminalMode)}
              active={nativeInteractive()} visible={showNativeTerminal()}
              focused={nativeInteractive() && pane.id === focusedPaneId()} connect={nativeConnect(pane.terminalId)}
              preserveDomFocus={props.preserveDomFocus}
              onHandoffAttached={handoffCallback(pane.terminalId)}
              onError={props.onTerminalError} onInitComplete={() => props.onOpenSessionById(pane.sessionId)}
              onOpenReady={() => props.onWorkspaceReady?.(pane.sessionId)} />
          );
        }}</For>
      </div>

      {/* Dashboard: shown when no active terminal */}
      <Show when={!props.showTerminal && !props.resettingBehindStorage}>
        <Dashboard
          onStorageEntry={props.onStorageEntry}
          workspaceMode={props.workspaceMode}
          renderSessionVault={props.renderSessionVault}
          launchingVibe={props.launchingVibe}
          migrationRetry={props.migrationRetry}
          sessions={sessionStore.sessions}
          onCreateSession={(agentType, tabConfig, surface, implicitAgent, repo) => {
            if (repo) return props.onCreateSession(repo.split('/')[1] || repo, agentType, tabConfig, surface, implicitAgent, repo);
            const name = generateSessionName(agentType, sessionStore.sessions);
            if (implicitAgent) return props.onCreateSession(name, agentType, tabConfig, surface, true);
            if (surface) return props.onCreateSession(name, agentType, tabConfig, surface);
            return props.onCreateSession(name, agentType, tabConfig);
          }}
          onStartSession={props.onStartSession}
          onOpenVscodeSession={props.onOpenVscodeSession}
          onStopSession={props.onStopSession}
          onDeleteSession={props.onDeleteSession}
          onOpenSessionById={props.onDashboardSessionSelect || props.onOpenSessionById}
          onOpenMultiView={props.onOpenMultiView}
          viewState={props.viewState === 'terminal' ? 'dashboard' : props.viewState as 'dashboard' | 'expanding' | 'collapsing'}
          userName={props.userName}
          onSettingsClick={props.onSettingsClick}
          enterpriseMode={props.enterpriseMode}
        />
      </Show>
    </main>
  );
};

export default TerminalArea;
