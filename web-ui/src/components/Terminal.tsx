import { Component, For, Show, createSignal, createEffect } from 'solid-js';
import '@xterm/xterm/css/xterm.css';
import { terminalStore } from '../stores/terminal';
import { useTerminal } from '../hooks/useTerminal';
import InitProgress from './InitProgress';
import { isTouchDevice, getKeyboardHeight } from '../lib/mobile';
import { focusMobileTerminal } from '../lib/terminal-mobile-input';
import type { AgentType, TerminalMode } from '../types';
import '../styles/terminal.css';

interface TerminalProps {
  sessionId: string;
  terminalId: string;
  sessionName?: string;
  userName?: string;
  terminalMode?: TerminalMode;
  agentType?: AgentType;
  active: boolean;
  visible?: boolean;
  focused?: boolean;
  connect?: boolean;
  /** When true, always observe resize (used in tiled mode where multiple terminals are visible) */
  alwaysObserveResize?: boolean;
  /** When true, skip rendering the per-terminal InitProgress overlay (used in tiled mode) */
  hideInitProgress?: boolean;
  onActivate?: () => void;
  onError?: (error: string) => void;
  onInitComplete?: () => void;
  onOpenReady?: () => void;
  onHandoffAttached?: () => void;
  preserveDomFocus?: () => boolean;
}

const TerminalInstance: Component<TerminalProps> = (props) => {
  const isVisible = () => props.visible ?? props.active;
  const transparentBase = props.agentType === 'pi' && props.terminalMode !== 'herdr' && props.terminalId === '1';
  const {
    containerRef,
    terminal,
    retryMessage,
    connectionState,
    isInitializing,
    initProgress,
  } = useTerminal(props, transparentBase);

  // Host prewarm may finish before this browser has attached to the PTY.
  const showStartupQuestion = () => props.terminalId === '1' && isInitializing()
    && initProgress()?.terminalStartupQuestion === true && connectionState() === 'connected';
  const connectingTerminal = () => {
    if (initProgress()?.stage !== 'ready' || connectionState() === 'connected') return undefined;
    const message = retryMessage();
    return !message || message === 'Connecting...' ? 'Connecting Terminal' : message;
  };

  // Once connected the first time, never show the overlay again.
  // This enables transparent reconnection without a flash of "Connecting...".
  const [hasConnected, setHasConnected] = createSignal(false);
  createEffect(() => {
    if (connectionState() === 'connected') setHasConnected(true);
  });

  createEffect(() => {
    const report = props.onHandoffAttached;
    const instance = terminal();
    if (report && instance && connectionState() === 'connected'
      && terminalStore.getTerminal(props.sessionId, props.terminalId) === instance) report();
  });

  let _containerEl: HTMLDivElement | undefined;

  return (
    <div
      class="terminal-wrapper"
      style={{
        display: 'flex',
        width: '100%',
        visibility: isVisible() ? 'visible' : 'hidden',
        position: isVisible() ? 'relative' : 'absolute',
        height: isVisible() ? '100%' : '0',
        overflow: isVisible() ? undefined : 'hidden',
        'flex-direction': 'column',
        'min-height': '0',
        'padding-bottom': isTouchDevice() ? `${getKeyboardHeight()}px` : undefined,
      }}
    >
      {/* Per-session initialization progress overlay (hidden in tiled mode -- rendered at TerminalArea level instead) */}
      <Show when={isInitializing() && !props.hideInitProgress}>
        <div class="terminal-init-overlay" style={{ display: showStartupQuestion() ? 'none' : undefined }}>
          <InitProgress
            sessionName={props.sessionName || 'Terminal'}
            userName={props.userName}
            progress={initProgress()}
            connectingTerminal={connectingTerminal()}
            onOpen={props.onInitComplete}
            onReady={isVisible() && !showStartupQuestion() ? props.onOpenReady : undefined}
          />
        </div>
      </Show>

      {/* Connection status overlay - show until actually connected (not just during retries) */}
      {/* This fixes ghost cursor bug on page reload: covers terminal before WebSocket connects */}
      <Show when={!isInitializing() && !hasConnected()}>
        <div class="terminal-connection-status">
          <div class="terminal-connection-spinner" />
          <span>{retryMessage() || 'Connecting...'}</span>
        </div>
      </Show>

      {/* Text selection prevented via user-select CSS instead of
          e.preventDefault() on pointerdown — preventDefault blocks native scroll */}
      <div
        ref={(el) => { _containerEl = el; containerRef(el); }}
        class="terminal-container"
        classList={{ 'terminal-container--pi': transparentBase }}
        on:click={() => {
          const term = terminal();
          if (isTouchDevice() && term) focusMobileTerminal(term);
        }}
        style={{
          width: '100%',
          flex: '1',
          'min-height': '0',
          // overflow:hidden prevents xterm's canvas from bleeding into the
          // padding-bottom area during the brief window between keyboard height
          // signal update (which shrinks this container via padding on the wrapper)
          // and the fit() call that resizes the canvas to match.
          overflow: 'hidden',
          'background-color': transparentBase || (isInitializing() && !showStartupQuestion()) ? 'transparent' : 'var(--color-terminal-theme-bg)',
          visibility: isInitializing() && !showStartupQuestion() ? 'hidden' : 'visible',
          'overflow-anchor': 'none',
          '-webkit-user-select': isTouchDevice() ? 'none' : undefined,
          'user-select': isTouchDevice() ? 'none' : undefined,
          'touch-action': isTouchDevice() ? 'none' : undefined,
        }}
      />

    </div>
  );
};

const Terminal: Component<TerminalProps> = (props) => {
  const instanceKey = () => `${props.sessionId}:${props.terminalId}`;

  return (
    <For each={[instanceKey()]}>
      {() => <TerminalInstance {...props} />}
    </For>
  );
};

export default Terminal;
