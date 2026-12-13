import { Component, For, Show, Accessor, onCleanup, onMount } from 'solid-js';
import { storageStore } from '../../stores/storage';
import { getFileIcon } from '../../lib/file-icons';
import { formatRelativeTime, formatSize } from '../../lib/format';
import { isTouchDevice } from '../../lib/mobile';
import Icon from '../Icon';
import Button from '../ui/Button';
import { mdiFileDocumentOutline, mdiFolderOutline, mdiTrainCarContainer } from '@mdi/js';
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

const rootPurposes: Record<string, string> = {
  'Documentation/': 'Guides and reference',
  'Examples/': 'Sample projects',
  'Temporary/': 'Scratch space',
  'Uploads/': 'Shared session files',
  'Vault/': 'Persistent notes',
};

const shortContainerPath = (path: string): string => path.replace(/^\/home\/user\//, '~/');

// Only the root has a display mapping. Navigation and totals always use the raw prefix.
function folderShortPath(prefix: string): string {
  const [root, ...rest] = prefix.replace(/\/+$/, '').split('/');
  const special = getSpecialFolder(`${root}/`);
  return [special ? shortContainerPath(special.containerPath) : `~/${root}`, ...rest].join('/');
}

const FileList: Component<FileListProps> = (props) => {
  return (
    <div
      class="storage-drop-zone"
      classList={{ 'storage-drop-zone--active': props.isDragOver() }}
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
          const purpose = prefix.endsWith('/') ? rootPurposes[prefix] : undefined;
          let pathLabel: HTMLSpanElement | undefined;
          onMount(() => {
            const timer = setTimeout(() => {
              if (!pathLabel) return;
              const end = pathLabel.scrollWidth - pathLabel.clientWidth;
              if (end > 0) pathLabel.scrollTo({ left: end, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
            }, 2_000);
            onCleanup(() => clearTimeout(timer));
          });
          return (
            <div
              class="storage-item storage-item--folder"
              data-testid={`folder-${rawName}`}
              classList={{ 'storage-item--selected': props.selectedPrefixSet().has(prefix) }}
              onClick={(e) => {
                if (props.selectionModeEnabled()) {
                  props.applySelection(`p:${prefix}`, e.shiftKey);
                } else {
                  storageStore.navigateTo(prefix);
                }
              }}
            >
              <Show when={props.selectionModeEnabled()}>
                <input
                  type="checkbox"
                  class="storage-item-checkbox"
                  checked={props.selectedPrefixSet().has(prefix)}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.applySelection(`p:${prefix}`, e.shiftKey);
                  }}
                />
              </Show>
              <Show when={props.standalone}>
                <span class="storage-item-icon-dot" />
                <span class="storage-item-name">{special?.label ?? rawName}</span>
              </Show>
              <Show when={special} keyed fallback={!props.standalone && <Icon path={mdiFolderOutline} size={16} class="storage-item-icon" />}>
                {(sf: SpecialFolder) => (
                  <button
                    type="button"
                    class="workspace-container-icon"
                    data-testid={`special-folder-icon-${sf.id}`}
                    title={`About ${sf.label}`}
                    aria-expanded={props.openSpecialTooltip() === prefix}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.setOpenSpecialTooltip(props.openSpecialTooltip() === prefix ? null : prefix);
                    }}
                  >
                    <Icon path={props.standalone ? mdiTrainCarContainer : mdiFolderOutline} size={props.standalone ? 14 : 16} />
                  </button>
                )}
              </Show>
              <span class="storage-folder-label">
                <span
                  ref={pathLabel}
                  class="storage-item-folder-meta"
                  data-testid={special ? `special-folder-path-${special.id}` : `folder-path-${rawName}`}
                >{folderShortPath(prefix)}</span>
                <Show when={!props.standalone && purpose}><small>{purpose}</small></Show>
              </span>
              <Show when={!props.standalone && prefix.endsWith('/') ? storageStore.stats?.folderTotals?.[prefix] : undefined}>
                {(total) => (
                  <span class="storage-folder-totals"
                    title={`${total().count} files including subfolders; ${formatSize(total().sizeBytes)} stored`}>
                    <span>{total().count}</span> <span>|</span> <span>{formatSize(total().sizeBytes)}</span>
                  </span>
                )}
              </Show>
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
          const icon = getFileIcon(getFileName(obj.key));
          return (
            <div
              class="storage-item storage-item--file"
              data-testid={`file-${getFileName(obj.key)}`}
              classList={{ 'storage-item--selected': props.selectedKeySet().has(obj.key) }}
              draggable="true"
              onDragStart={(e) => props.handleFileDragStart(obj.key, e)}
            >
              <Show when={props.selectionModeEnabled()}>
                <input
                  type="checkbox"
                  class="storage-item-checkbox"
                  checked={props.selectedKeySet().has(obj.key)}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.applySelection(`f:${obj.key}`, e.shiftKey);
                  }}
                />
              </Show>
              <Show when={props.standalone} fallback={<Icon path={mdiFileDocumentOutline} size={16} class="storage-item-icon" />}>
                <span class="storage-item-icon-dot" style={{ "background-color": icon.color }} />
              </Show>
              <span
                class="storage-item-name"
                onClick={(e) => {
                  if (props.selectionModeEnabled()) {
                    props.applySelection(`f:${obj.key}`, e.shiftKey);
                  } else {
                    // Open the file inline in a new browser tab (view) instead of
                    // forcing a download. The view URL serves it with an XSS-safe
                    // Content-Type + nosniff (src/routes/storage/download.ts).
                    window.open(getViewUrl(obj.key), '_blank', 'noopener,noreferrer');
                  }
                }}
              >
                {getFileName(obj.key)}
                <Show when={!props.standalone}><small>{icon.label}</small></Show>
              </span>
              <span class="storage-item-size">{formatSize(obj.size, props.standalone ? 1 : 2)}</span>
              <Show when={props.standalone}><span class="storage-item-modified">{formatLastModified(obj.lastModified)}</span></Show>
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
