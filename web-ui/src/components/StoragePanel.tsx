import { Component, createEffect, createRenderEffect, onCleanup } from 'solid-js';
import { createOverlayPosition } from '../lib/overlay-position';
import { mdiClose, mdiDatabase } from '@mdi/js';
import Icon from './Icon';
import StorageBrowser from './StorageBrowser';
import '../styles/storage-panel.css';

interface StoragePanelProps {
  onStorageEntry?: () => Promise<boolean>;
  isOpen: boolean;
  anchorRef?: HTMLElement;
  workspaceRef?: HTMLElement;
  onClose: () => void;
}

const StoragePanel: Component<StoragePanelProps> = (props) => {
  let panel!: HTMLElement;
  let closeButton!: HTMLButtonElement;
  const position = createOverlayPosition(() => {
    const anchor = props.anchorRef;
    if (!props.isOpen || !anchor) return;
    return { anchor, panel, bounds: props.workspaceRef, placement: 'storage' };
  });
  const dismiss = () => {
    const anchor = props.anchorRef;
    props.onClose();
    anchor?.focus({ preventScroll: true });
  };
  createEffect(() => {
    if (!props.isOpen) return;
    closeButton.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    };
    document.addEventListener('keydown', escape);
    onCleanup(() => document.removeEventListener('keydown', escape));
  });

  return (
    <>
      {/* Backdrop */}
      <div
        class={`storage-panel-backdrop ${props.isOpen ? 'open' : ''}`}
        onClick={dismiss}
        data-testid="storage-panel-backdrop"
      />

      {/* Panel */}
      <aside
        class={`storage-panel ${props.isOpen ? 'open' : ''}`}
        data-testid="storage-panel"
        style={position()}
        role="dialog"
        aria-label="Storage"
        aria-hidden={!props.isOpen}
        // inert when closed: removes the subtree (incl. the close button) from the
        // tab/focus order, so focus cannot be retained under aria-hidden (a11y warning).
        // Set imperatively (ref + render effect) so it compiles regardless of the JSX
        // typing for `inert`, while staying reactive to isOpen and set during render.
        ref={el => {
          panel = el;
          createRenderEffect(() => el.toggleAttribute('inert', !props.isOpen));
        }}
      >
        {/* Header */}
        <header class="storage-panel-header">
          <h2 class="storage-panel-title"><Icon path={mdiDatabase} size={19} aria-hidden="true" />Storage</h2>
          <button
            type="button"
            class="storage-panel-close-button"
            ref={closeButton}
            onClick={dismiss}
            title="Close storage"
            data-testid="storage-panel-close-button"
          >
            <Icon path={mdiClose} size={20} />
          </button>
        </header>

        {/* Content */}
        <div class="storage-panel-content">
          <StorageBrowser standalone active={props.isOpen} onEntry={props.onStorageEntry} />
        </div>
      </aside>
    </>
  );
};

export default StoragePanel;
