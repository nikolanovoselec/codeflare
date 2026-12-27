import { type Component, Show, createMemo, createEffect, onSettled, untrack } from 'solid-js';
import '@xterm/xterm/css/xterm.css';
import { terminalStore } from '../stores/terminal';
import { useTerminal } from '../hooks/useTerminal';
import InitProgress from './InitProgress';
import { isTouchDevice } from '../lib/mobile';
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
  const transparentBase = untrack(() => props.agentType === 'pi' && props.terminalMode !== 'herdr' && props.terminalId === '1');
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
  const hasConnected = createMemo<boolean>(previous => previous === true || connectionState() === 'connected');

  createEffect(() => {
    const report = props.onHandoffAttached;
    const instance = terminal();
    return report && instance && connectionState() === 'connected' ? { report, instance } : undefined;
  }, attachment => {
    if (attachment && terminalStore.getTerminal(props.sessionId, props.terminalId) === attachment.instance) {
      attachment.report();
    }
  });

  let container!: HTMLDivElement;
  onSettled(() => {
    const focusInput = () => {
      const term = terminal();
      if (isTouchDevice() && term) focusMobileTerminal(term);
    };
    container.addEventListener('click', focusInput);
    return () => container.removeEventListener('click', focusInput);
  });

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
        ref={(el) => { container = el; containerRef(el); }}
        class={['terminal-container', { 'terminal-container--pi': transparentBase }]}
        data-tour={props.active && props.focused !== false && isVisible() && !isInitializing() && connectionState() === 'connected' ? 'terminal' : undefined}
        data-tour-provider={transparentBase ? 'pi' : undefined}
        style={{
          width: '100%',
          flex: '1',
          'min-height': '0',
          // Clip the previous canvas until xterm refits to the new keyboard geometry.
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
  // Cleanup and late callbacks belong to this keyed PTY, never its replacement.
  const identity = createMemo(() => ({ sessionId: props.sessionId, terminalId: props.terminalId }), {
    equals: (a, b) => a.sessionId === b.sessionId && a.terminalId === b.terminalId,
  });

  return (
    <Show when={identity()} keyed>
      {pty => <TerminalInstance {...props} sessionId={pty.sessionId} terminalId={pty.terminalId} />}
    </Show>
  );
};

export default Terminal;
