import { type Component, Match, Show, Switch } from 'solid-js';
import { mdiArrowRight, mdiCheck, mdiDotsVertical, mdiViewSplitVertical } from '@mdi/js';
import Icon from './Icon';
import '../styles/session-dropdown.css';

interface MultiViewActionRowProps {
  mode: 'start' | 'selecting' | 'current' | 'return';
  members: string;
  layoutName?: string;
  capacity: number;
  count: number;
  optionsOpen: boolean;
  onToggleOptions: () => void;
  onOpen: () => void;
  onCancel: () => void;
  onRemove: () => void;
}

const MultiViewActionRow: Component<MultiViewActionRowProps> = (props) => {
  const label = () => props.mode === 'return' ? 'Return to MultiView' : 'Start MultiView';
  const description = () => (
    <span class="multiview-members" title={props.members}>{props.members}</span>
  );
  return (
    <div class="session-dropdown__multiview" data-mode={props.mode}>
      <Switch>
        <Match when={props.mode === 'selecting'}>
          <div class="multiview-picker">
            <span aria-live="polite">{props.count} of {props.capacity} selected</span>
            <button type="button" onClick={props.onCancel}>Cancel</button>
            <button type="button" disabled={props.count < 2} onClick={props.onOpen}>Open</button>
          </div>
        </Match>
        <Match when={props.mode === 'current'}>
          <div class="multiview-current" aria-current="true">
            <Icon path={mdiViewSplitVertical} size={28} aria-hidden="true" />
            <div class="multiview-details">
              <div class="multiview-title">{props.layoutName}
                <span><Icon path={mdiCheck} size={16} aria-hidden="true" />Current</span>
              </div>
              {description()}
            </div>
            <button type="button" aria-label="MultiView options" aria-expanded={props.optionsOpen ? 'true' : 'false'}
              onClick={props.onToggleOptions}>
              <Icon path={mdiDotsVertical} size={20} aria-hidden="true" />
            </button>
          </div>
          <Show when={props.optionsOpen}>
            <button type="button" class="multiview-remove" onClick={props.onRemove}>Remove layout</button>
          </Show>
        </Match>
        <Match when={props.mode === 'start' || props.mode === 'return'}>
          <button type="button" class="multiview-open" data-testid="session-dropdown-multiview-action"
            aria-label={label()} aria-description={props.members} onClick={props.onOpen}>
            <Icon path={mdiViewSplitVertical} size={28} aria-hidden="true" />
            <span class="multiview-details">
              <span class="multiview-title">{label()}</span>
              {description()}
            </span>
            <Icon path={mdiArrowRight} size={21} aria-hidden="true" />
          </button>
        </Match>
      </Switch>
    </div>
  );
};

export default MultiViewActionRow;
