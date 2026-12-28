import { Component, For, Show, Accessor, createEffect } from 'solid-js';
import { createStorageLabelObserver } from './storage-labels';
import { storageStore } from '../../stores/storage';
import { getFileIcon } from '../../lib/file-icons';
import { formatRelativeTime, formatSize } from '../../lib/format';
import { isTouchDevice } from '../../lib/mobile';
import Icon from '../Icon';
import Button from '../ui/Button';
import { mdiFileDocumentOutline, mdiFolderOutline } from '@mdi/js';
import { SpecialFolder, getSpecialFolder } from '../../lib/special-folders';
import { getViewUrl } from '../../api/storage';

interface FileListProps {
  standalone?: boolean;
  active?: boolean;
  displayedItems: Accessor<{ objects: Array<{ key: string; size: number; lastModified: string }>; prefixes: string[] }>;
  isDragOver: Accessor<boolean>;
  selectionModeEnabled: Accessor<boolean>;
  selectedKeySet: Accessor<Set<string>>;
  selectedPrefixSet: Accessor<Set<string>>;
  // Which special-folder tooltip is currently expanded, keyed by prefix
  // (e.g. 'workspace/'). null means none. One tooltip at a time.
  openSpecialTooltip: Accessor<string | null>;
  setOpenSpecialTooltip: (prefix: string | null) => void;
  applySelection: (targetId: string, shiftKey: boolean) => void;
  handleDragOver: (e: DragEvent) => void;
  handleDragLeave: (e: DragEvent) => void;
  handleDrop: (e: DragEvent) => void;
  handleFileDragStart: (key: string, e: DragEvent) => void;
}

const getFileName = (key: string): string => {
  // Strip empty path segments (handles leading/trailing/double slashes)
  // and return the last surviving segment. Falls back to the raw key for
  // pathological inputs like '' or '/'.
  const parts = key.split('/').filter(Boolean);
  return parts[parts.length - 1] || key;
};

// Render obj.lastModified as a human-relative string. The Storage panel
// types lastModified as `string` but does not guarantee a parseable value
// at the type boundary; a corrupted R2 response or a synthetic row added
// elsewhere in the future could feed an empty value. `new Date('')`
// returns Invalid Date, which would otherwise render as 'NaN' in the UI.
// Returns '' for unrenderable timestamps.
const formatLastModified = (raw: string): string => {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return formatRelativeTime(d);
};

const shortContainerPath = (path: string): string => path.replace(/^\/home\/user\//, '~/');

// Only the root has a display mapping. Navigation and totals always use the raw prefix.
function folderShortPath(prefix: string): string {
  const [root, ...rest] = prefix.replace(/\/+$/, '').split('/');
  const special = getSpecialFolder(`${root}/`);
  return [special ? shortContainerPath(special.containerPath) : `~/${root}`, ...rest].join('/');
}

const FileList: Component<FileListProps> = (props) => {
  const observeLabel = createStorageLabelObserver();
  const revealOverflow = () => {
    let label!: HTMLElement;
    createEffect(() => props.active !== false, active => {
      if (active) return observeLabel(label);
    });
    return (element: HTMLElement) => { label = element; };
  };

  const selectionBox = (id: string, name: string, checked: Accessor<boolean>) => (
    <Show when={props.selectionModeEnabled()}>
      <input
        type="checkbox"
        class="storage-item-checkbox"
        aria-label={`Select ${name}`}
        checked={checked()}
        onClick={(event) => {
          event.stopPropagation();
          props.applySelection(id, event.shiftKey);
        }}
      />
    </Show>
  );

  return (
    <div
      class={['storage-drop-zone', { 'storage-drop-zone--active': props.isDragOver() }]}
      data-testid="storage-drop-zone"
      onDragOver={props.handleDragOver}
      onDragLeave={props.handleDragLeave}
      onDrop={props.handleDrop}
      onScroll={(event) => {
        if (props.active === false) return;
        const element = event.currentTarget;
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 1) {
          void storageStore.loadMore();
        }
      }}
    >
      <For each={props.displayedItems().prefixes}>
        {(prefix) => {
          const rawName = prefix.split('/').filter(Boolean).pop() || prefix;
          const special = getSpecialFolder(prefix);
          const name = special?.label ?? rawName;
          const path = folderShortPath(prefix);
          const pathId = special ? `special-folder-path-${special.id}` : `folder-path-${rawName}`;
          const checkbox = selectionBox(`p:${prefix}`, name, () => props.selectedPrefixSet().has(prefix));
          return (
            <div
              class={['storage-item storage-item--folder', { 'storage-item--selected': props.selectedPrefixSet().has(prefix) }]}
              data-testid={`folder-${rawName}`}
              onClick={(e) => {
                if (props.selectionModeEnabled()) {
                  props.applySelection(`p:${prefix}`, e.shiftKey);
                } else {
                  storageStore.navigateTo(prefix);
                }
              }}
            >
              {!props.standalone && checkbox}
              <Show when={special} keyed fallback={<Icon path={mdiFolderOutline} size={props.standalone ? 19 : 16} class="storage-item-icon" aria-hidden="true" />}>
                {(sf: SpecialFolder) => (
                  <button
                    type="button"
                    class="workspace-container-icon"
                    data-testid={`special-folder-icon-${sf.id}`}
                    title={`About ${sf.label}`}
                    aria-expanded={props.openSpecialTooltip() === prefix ? 'true' : 'false'}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.setOpenSpecialTooltip(props.openSpecialTooltip() === prefix ? null : prefix);
                    }}
                  >
                    <Icon path={mdiFolderOutline} size={props.standalone ? 19 : 16} />
                  </button>
                )}
              </Show>
              <Show when={props.standalone} fallback={
                <span ref={revealOverflow()} data-tour={props.selectionModeEnabled() ? undefined : 'storage-directory'} class="storage-item-folder-meta" data-testid={pathId}>{path}</span>
              }>
                <button type="button" ref={revealOverflow()} data-tour={props.selectionModeEnabled() ? undefined : 'storage-directory'} class="storage-item-folder-meta" data-testid={pathId}
                  tabindex={props.selectionModeEnabled() ? -1 : 0}>{path}</button>
              </Show>
              <Show when={prefix.endsWith('/') ? storageStore.stats?.folderTotals?.[prefix] : undefined}>
                {(total) => (
                  <span class="storage-folder-totals"
                    title={`${total().count} files including subfolders; ${formatSize(total().sizeBytes)} stored`}>
                    <span>{total().count}</span>
                    <span aria-hidden="true">|</span>
                    <span class="storage-item-size">{formatSize(total().sizeBytes)}</span>
                  </span>
                )}
              </Show>
              {props.standalone && checkbox}
              <Show when={props.openSpecialTooltip() === prefix ? special : null} keyed>
                {(sf: SpecialFolder) => (
                  <span class="workspace-sync-tooltip" data-testid={`special-folder-tooltip-${sf.id}`}>
                    {sf.description}
                    <span class="workspace-sync-tooltip-path">
                      Container path: <code>{sf.containerPath}</code>
                    </span>
                  </span>
                )}
              </Show>
            </div>
          );
        }}
      </For>

      <For each={props.displayedItems().objects}>
        {(obj) => {
          const name = getFileName(obj.key);
          const checkbox = selectionBox(`f:${obj.key}`, name, () => props.selectedKeySet().has(obj.key));
          const openFile = (event: MouseEvent) => {
            if (props.selectionModeEnabled()) {
              props.applySelection(`f:${obj.key}`, event.shiftKey);
            } else {
              window.open(getViewUrl(obj.key), '_blank', 'noopener,noreferrer');
            }
          };
          return (
            <div
              class={['storage-item storage-item--file', { 'storage-item--selected': props.selectedKeySet().has(obj.key) }]}
              data-testid={`file-${name}`}
              draggable="true"
              onDragStart={(e) => props.handleFileDragStart(obj.key, e)}
              onClick={(event) => { if (props.standalone && props.selectionModeEnabled()) openFile(event); }}
            >
              {!props.standalone && checkbox}
              <Icon path={mdiFileDocumentOutline} size={props.standalone ? 19 : 16} class="storage-item-icon"
                aria-label={props.standalone ? getFileIcon(name).label : undefined} />
              <Show when={props.standalone} fallback={
                <span ref={revealOverflow()} data-tour={props.selectionModeEnabled() ? undefined : 'storage-file'} class="storage-item-name" onClick={openFile}>{name}</span>
              }>
                <button type="button" ref={revealOverflow()} data-tour={props.selectionModeEnabled() ? undefined : 'storage-file'} class="storage-item-name" title={name}
                  tabindex={props.selectionModeEnabled() ? -1 : 0}
                  onClick={(event) => { if (!props.selectionModeEnabled()) openFile(event); }}
                >{name}</button>
              </Show>
              <span class="storage-item-details">
                <Show when={formatLastModified(obj.lastModified)}>{modified => (
                  <>
                    <span class="storage-item-modified">{modified()}</span>
                    <span aria-hidden="true">|</span>
                  </>
                )}</Show>
                <span class="storage-item-size">{formatSize(obj.size, props.standalone ? 1 : 2)}</span>
              </span>
              {props.standalone && checkbox}
            </div>
          );
        }}
      </For>

      <Show when={storageStore.isTruncated && !storageStore.loadingMore && !storageStore.loadMoreError}>
        <div class="storage-pagination-status" data-testid="storage-load-more">
          <Button variant="secondary" size="sm" onClick={() => void storageStore.loadMore()}>
            Load more
          </Button>
        </div>
      </Show>

      <Show when={storageStore.loadingMore}>
        <div
          class="storage-pagination-status"
          data-testid="storage-loading-more"
          role="status"
          aria-label="Loading more files"
        >
          <div class="storage-loading-spinner" aria-hidden="true" />
        </div>
      </Show>

      <Show when={storageStore.loadMoreError}>
        <div
          class="storage-pagination-status storage-pagination-status--error"
          data-testid="storage-load-more-error"
          role="alert"
        >
          <Button variant="secondary" size="sm" onClick={() => void storageStore.retryLoadMore()}>
            Retry
          </Button>
        </div>
      </Show>

      <Show when={props.displayedItems().prefixes.length === 0 && props.displayedItems().objects.length === 0}>
        <div class="storage-empty" data-testid="storage-empty">
          <p>{isTouchDevice()
            ? 'No files found. Use the upload button to add files.'
            : 'No files found. Drag and drop files here to upload.'
          }</p>
        </div>
      </Show>
    </div>
  );
};

export default FileList;
