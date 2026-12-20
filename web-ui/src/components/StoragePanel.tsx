import { Component, createEffect, createRenderEffect, onCleanup } from 'solid-js';
import { createOverlayPosition } from '../lib/overlay-position';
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
    panel.focus({ preventScroll: true });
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
        aria-label="Storage Browser"
        tabIndex={-1}
        aria-hidden={!props.isOpen}
        // Remove the closed dialog from the focus order before effects run.
        ref={el => {
          panel = el;
          createRenderEffect(() => el.toggleAttribute('inert', !props.isOpen));
        }}
      >
        <StorageBrowser standalone active={props.isOpen} onEntry={props.onStorageEntry} />
      </aside>
    </>
  );
};

export default StoragePanel;
