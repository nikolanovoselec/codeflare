import { createMemo, For, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import type { TileLayout } from '../types';
import '../styles/tiled-terminal-container.css';

export interface TerminalGridPane<T> {
  id: string;
  data: T;
  active: boolean;
}

interface TerminalGridProps<T> {
  // Keep the frame list under the same DOM parent in single and grid views.
  layout: TileLayout | undefined;
  children?: JSX.Element;
  hasExternalSlot?: (pane: T) => boolean;
  panes: TerminalGridPane<T>[];
  onPaneClick: (paneId: string) => void;
  renderPane: (pane: TerminalGridPane<T>, slotIndex: number) => JSX.Element;
  testId?: string;
  slotTestId?: (paneId: string) => string;
  emptySlotTestId?: (slotIndex: number) => string;
}

const SLOT_INDEXES: Record<TileLayout, number[]> = {
  tabbed: [0],
  '2-split': [0, 1],
  '3-split': [0, 1, 2],
  '4-grid': [0, 1, 2, 3],
};

function getLayoutClass(layout: TileLayout): string {
  switch (layout) {
    case '2-split':
      return 'tiled--2-split';
    case '3-split':
      return 'tiled--3-split';
    case '4-grid':
      return 'tiled--4-grid';
    default:
      return '';
  }
}

const TerminalGrid = <T,>(props: TerminalGridProps<T>) => {
  const slotIndexes = () => props.layout ? SLOT_INDEXES[props.layout] : [];
  const visiblePaneIds = createMemo(() => props.panes.slice(0, slotIndexes().length).map((pane) => pane.id));
  const paneById = createMemo(() => new Map(props.panes.map((pane) => [pane.id, pane] as const)));
  const emptySlotIndexes = createMemo(() => slotIndexes().slice(visiblePaneIds().length));

  return (
    <div
      data-testid={props.layout ? props.testId || 'terminal-grid' : undefined}
      data-layout={props.layout}
      class={props.layout ? `tiled-terminal-container ${getLayoutClass(props.layout)}` : undefined}
      style={{ display: props.layout ? undefined : 'contents' }}
    >
      {props.children}
      <For each={visiblePaneIds()}>
        {(paneId, slotIndex) => {
          const currentPane = createMemo(() => paneById().get(paneId));
          const pane = {
            get id() { return paneId; },
            get data() { return currentPane()?.data as T; },
            get active() { return currentPane()?.active ?? false; },
          } as TerminalGridPane<T>;

          return (
            <Show when={currentPane() && !props.hasExternalSlot?.(pane.data)}>
              <div
                data-testid={props.slotTestId ? props.slotTestId(pane.id) : `terminal-grid-slot-${pane.id}`}
                style={{ order: String(slotIndex()) }} data-slot={slotIndex()}
                data-active={pane.active ? 'true' : 'false'}
                class={`tiled-terminal-slot ${pane.active ? 'tiled-terminal-slot--active' : ''}`}
                onClick={() => props.onPaneClick(pane.id)}
              >
                {props.renderPane(pane, slotIndex())}
              </div>
            </Show>
          );
        }}
      </For>
      <For each={emptySlotIndexes()}>
        {(slotIndex) => (
          <div
            data-testid={props.emptySlotTestId ? props.emptySlotTestId(slotIndex) : `terminal-grid-empty-${slotIndex}`}
            style={{ order: String(slotIndex) }} data-slot={slotIndex}
            data-active="false"
            class="tiled-terminal-slot tiled-terminal-slot--empty"
          />
        )}
      </For>
    </div>
  );
};

export default TerminalGrid;
