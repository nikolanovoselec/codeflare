import { Component, For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { mdiArrowRight, mdiClose } from '@mdi/js';
import { createOverlayPosition } from '../lib/overlay-position';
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

// Both entry points wait for the deployment allowlist. A saved choice never
// grants access or changes catalog order.
export const SessionAgentChoices: Component<Pick<CreateSessionDialogProps, 'onSelect'>> = (props) => {
  const agents = () => AGENT_OPTIONS.filter(agent => sessionStore.allowedAgents?.includes(agent.type));
  return (
    <div class="csd-agents session-agent-choices">
      <For each={agents()}>{agent => {
        const last = () => sessionStore.preferences.lastAgentType === agent.type;
        const description = agent.type === 'pi' ? 'Work with an AI coding agent'
          : agent.type === 'bash' ? 'Open a plain terminal' : agent.description;
        return (
          <button type="button" class="csd-agent-btn" classList={{ 'csd-agent-btn--last-used': last() }}
            aria-label={[agent.label, agent.badge, last() && 'Last used', description].filter(Boolean).join(' ')}
            data-testid={`csd-agent-${agent.type}`} onClick={() => props.onSelect(agent.type)}>
            <Icon path={agent.icon} size={22} class="csd-agent-icon" aria-hidden="true" />
            <span class="csd-agent-info">
              <span class="csd-agent-label">
                <span>{agent.label}</span>
                <Show when={agent.badge}><span class="csd-agent-badge">{agent.badge}</span></Show>
                <Show when={last()}><span class="csd-last-used">Last used</span></Show>
              </span>
              <span class="csd-agent-desc">{description}</span>
            </span>
            <Icon path={mdiArrowRight} size={19} class="csd-agent-arrow" aria-hidden="true" />
          </button>
        );
      }}</For>
    </div>
  );
};

const CreateSessionDialog: Component<CreateSessionDialogProps> = (props) => {
  const [dialog, setDialog] = createSignal<HTMLDivElement>();
  const position = createOverlayPosition(() => {
    const anchor = props.anchorRef;
    const panel = dialog();
    if (!props.isOpen || !anchor || !panel) return;
    return { anchor, panel, bounds: anchor.closest<HTMLElement>('.dashboard-panel'), placement: 'launcher' };
  });
  const dismiss = () => {
    props.onClose();
    props.anchorRef?.focus({ preventScroll: true });
  };
  createEffect(() => {
    if (!props.isOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    document.addEventListener('keydown', escape);
    onCleanup(() => document.removeEventListener('keydown', escape));
  });

  return (
    <Show when={props.isOpen}>
      <div class="csd-backdrop csd-backdrop--agent" onClick={dismiss} />
      <div ref={setDialog} class="create-session-dialog create-session-dialog--agent"
        data-testid="create-session-dialog" role="dialog" aria-label="Create new session" style={position()}>
        <div class="csd-section">
          <div class="csd-section-header">
            New session
            <button type="button" aria-label="Close new session" onClick={dismiss}><Icon path={mdiClose} size={20} /></button>
          </div>
          <SessionAgentChoices onSelect={props.onSelect} />
        </div>
      </div>
    </Show>
  );
};

export default CreateSessionDialog;
