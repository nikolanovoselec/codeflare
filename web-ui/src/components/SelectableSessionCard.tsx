import { Component } from 'solid-js';
import SessionStatCard from './SessionStatCard';
import type { SessionWithStatus } from '../types';
import '../styles/session-dropdown.css';

interface SelectableSessionCardProps {
  session: SessionWithStatus;
  isActive: boolean;
  selected: boolean;
  selecting: boolean;
  disabled: boolean;
  modeDisabled?: boolean;
  onSelect: () => void;
  onStop: () => void;
  onDelete: () => void;
  onMenuClick?: (e: MouseEvent, session: SessionWithStatus) => void;
}

const SelectableSessionCard: Component<SelectableSessionCardProps> = (props) => {
  return (
    <div
      data-testid={`session-card-${props.session.id}`}
      data-selected={props.selected ? 'true' : 'false'}
      data-selecting={props.selecting ? 'true' : 'false'}
      data-disabled={props.disabled ? 'true' : 'false'}
      class={`session-dropdown__selectable-card ${props.selected ? 'session-dropdown__selectable-card--selected' : ''} ${props.disabled && !props.modeDisabled ? 'session-dropdown__selectable-card--disabled' : ''}`}
      onClick={(event) => {
        if (event.target === event.currentTarget && !props.disabled && !props.session.shutdownPhase) props.onSelect();
      }}
    >
      <SessionStatCard
        session={props.session}
        isActive={props.isActive}
        resumeDisabled={props.selecting}
        selectionDisabled={props.modeDisabled}
        activationDisabled={props.selecting && props.session.workspace === 'vscode'}
        onSelect={props.onSelect}
        onStop={props.onStop}
        onDelete={props.onDelete}
        onMenuClick={props.onMenuClick}
      />
    </div>
  );
};

export default SelectableSessionCard;
