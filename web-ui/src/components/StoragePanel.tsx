import { Component, createEffect, createSignal } from 'solid-js';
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
  const [panel, setPanel] = createSignal<HTMLElement>();
  const position = createOverlayPosition(() => {
    const anchor = props.anchorRef;
    const element = panel();
    if (!props.isOpen || !anchor || !element) return;
    return { anchor, panel: element, bounds: props.workspaceRef, placement: 'storage' };
  });
  const dismiss = () => {
    const anchor = props.anchorRef;
    props.onClose();
    anchor?.focus({ preventScroll: true });
  };
  createEffect(() => props.isOpen && panel(), element => {
    if (!element) return;
    element.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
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
        tabindex={-1}
        aria-hidden={props.isOpen ? 'false' : 'true'}
        inert={!props.isOpen}
        ref={setPanel}
      >
        <StorageBrowser standalone active={props.isOpen} onEntry={props.onStorageEntry} />
      </aside>
    </>
  );
};

export default StoragePanel;
