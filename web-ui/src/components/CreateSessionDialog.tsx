import { Component, For, Show, type JSX, createSignal, createEffect, onMount, onCleanup } from 'solid-js';
import Icon from './Icon';
import type { AgentType, TabConfig } from '../types';
import { sessionStore } from '../stores/session';
import { AGENT_OPTIONS } from '../lib/agent-catalog';
import '../styles/create-session-dialog.css';

interface CreateSessionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (agentType: AgentType, tabConfig?: TabConfig[]) => void;
  anchorRef?: HTMLElement;
}

const CreateSessionDialog: Component<CreateSessionDialogProps> = (props) => {
  let dialogRef: HTMLDivElement | undefined;
  const [position, setPosition] = createSignal<JSX.CSSProperties>({});

  const lastAgentType = () => sessionStore.preferences.lastAgentType;

  // Withhold choices until GET /api/user supplies the deployment allowlist;
  // showing the full catalog during hydration could expose an omitted CLI.
  const agentOptions = () => {
    const allowed = sessionStore.allowedAgents;
    return allowed ? AGENT_OPTIONS.filter((agent) => allowed.includes(agent.type)) : [];
  };

  // The Dashboard portals the picker outside its scrollable panel. Track the
  // trigger while open, using the picker's own width rather than the button's.
  createEffect(() => {
    if (!props.isOpen) return;
    const anchor = props.anchorRef;
    const dialog = dialogRef;
    if (!anchor || !dialog) return;
    const gap = 8;
    const updatePosition = (event?: Event) => {
      if (event?.type === 'scroll' && event.target instanceof Node && !event.target.contains(anchor)) return;
      const rect = anchor.getBoundingClientRect();
      const maxRight = window.innerWidth - dialog.offsetWidth - gap;
      const right = Math.max(gap, Math.min(window.innerWidth - rect.right, maxRight));
      const top = Math.max(gap, rect.bottom + gap);
      const bottom = Math.max(gap, window.innerHeight - rect.top + gap);
      const spaceBelow = window.innerHeight - top - gap;
      const spaceAbove = window.innerHeight - bottom - gap;
      const flip = spaceBelow < dialog.scrollHeight && spaceAbove > spaceBelow;
      setPosition({
        right: `${right}px`,
        ...(flip ? { bottom: `${bottom}px` } : { top: `${top}px` }),
        'max-height': `${Math.min(460, flip ? spaceAbove : spaceBelow)}px`,
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    document.addEventListener('scroll', updatePosition, true);
    onCleanup(() => {
      window.removeEventListener('resize', updatePosition);
      document.removeEventListener('scroll', updatePosition, true);
    });
  });

  // Close on click outside
  const handleClickOutside = (e: MouseEvent) => {
    if (!props.isOpen) return;
    if (dialogRef && !dialogRef.contains(e.target as Node)) {
      if (props.anchorRef && props.anchorRef.contains(e.target as Node)) return;
      props.onClose();
    }
  };

  // Close on Escape
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && props.isOpen) {
      if (dialogRef?.contains(document.activeElement)) props.anchorRef?.focus({ preventScroll: true });
      props.onClose();
    }
  };

  onMount(() => {
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
  });

  onCleanup(() => {
    document.removeEventListener('mousedown', handleClickOutside);
    document.removeEventListener('keydown', handleKeyDown);
  });

  const handleAgentSelect = (agentType: AgentType) => {
    props.onSelect(agentType);
  };

  return (
    <Show when={props.isOpen}>
      <div class="csd-backdrop csd-backdrop--agent" onClick={() => props.onClose()} />
      <div
        ref={dialogRef}
        class="create-session-dialog create-session-dialog--agent"
        data-testid="create-session-dialog"
        role="dialog"
        aria-label="Create new session"
        style={position()}
      >
        {/* Agent selection */}
        <div class="csd-section">
          <div class="csd-section-header">
            <span>Agent Type</span>
          </div>
          <div class="csd-agents">
            <For each={agentOptions()}>
              {(agent) => (<>
                <button
                  type="button"
                  class={`csd-agent-btn ${lastAgentType() === agent.type ? 'csd-agent-btn--last-used' : ''}`}
                  data-testid={`csd-agent-${agent.type}`}
                  onClick={() => handleAgentSelect(agent.type)}
                >
                  <Icon path={agent.icon} size={18} class="csd-agent-icon" />
                  <div class="csd-agent-info">
                    <span class="csd-agent-label">
                      {agent.label}
                      <Show when={agent.badge}>
                        <span class="csd-agent-badge">{agent.badge}</span>
                      </Show>
                    </span>
                    <span class="csd-agent-desc">{agent.description}</span>
                  </div>
                </button>
              </>)}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
};

export default CreateSessionDialog;
