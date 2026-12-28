import type { JSX } from '@solidjs/web';
import { Component, Show, Accessor, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { getContainerSyncStatus } from '../../api/client';
import { storageStore } from '../../stores/storage';
import { sessionStore } from '../../stores/session';
import Icon from '../Icon';
import {
  // SEARCH UI DISABLED 2026-05-18 (REQ-STOR-015 + sync-v2 PR):
  // the search-toggle button gave its toolbar slot to the Sync-now
  // (mdiCloudDownload) action. The store's searchFiles() helper
  // and the <Show when={showSearch()}> render block in
  // StorageBrowser.tsx are intentionally preserved so search can be
  // re-enabled by re-adding the toggle button below and re-importing
  // mdiMagnify.
  // mdiMagnify,
  mdiCloudDownload,
  mdiEyeOff,
  mdiSelect,
  mdiFolderPlus,
  mdiUpload,
  mdiSync,
  mdiDelete,
  mdiDownload,
} from '@mdi/js';

interface StorageToolbarProps {
  active: boolean;
  showHiddenItems: Accessor<boolean>;
  setShowHiddenItems: (v: boolean) => void;
  selectionModeEnabled: Accessor<boolean>;
  toggleSelectionMode: () => void;
  onUploadClick: () => void;
  standalone?: boolean;
  children?: JSX.Element;
}

interface SelectionActionsProps {
  standalone?: boolean;
  count: number;
  onDeleteSelected: () => void;
  onDownloadSelected: () => Promise<void>;
}

// Both surfaces use the same permission gate and actions. Dashboard keeps
// its compact counters in the toolbar; the session panel has a single count.
export const StorageSelectionActions: Component<SelectionActionsProps> = (props) => {
  const remove = (
    <button type="button" class="storage-action-btn storage-action-btn--delete"
      data-tour={props.standalone ? 'storage-delete' : 'storage-remove'} title="Delete selected" onClick={props.onDeleteSelected}>
      <Icon path={mdiDelete} size={props.standalone ? 18 : 14} aria-hidden="true" />
      <span>{props.standalone ? 'Delete' : props.count}</span>
    </button>
  );
  const download = (
    <button
      type="button"
      class={['storage-action-btn storage-action-btn--download', { 'storage-action-btn--blocked': storageStore.downloadsDisabled }]}
      data-tour={props.standalone ? 'storage-download' : 'storage-save'} data-testid="storage-download-selected"
      title={storageStore.downloadsDisabled ? 'Downloads are disabled by your administrator' : 'Download selected'}
      aria-disabled={storageStore.downloadsDisabled ? 'true' : undefined}
      onClick={props.onDownloadSelected}
      disabled={!storageStore.downloadsDisabled && storageStore.selectedKeys.length === 0}
    >
      <Icon path={mdiDownload} size={props.standalone ? 18 : 14} aria-hidden="true" />
      <span>{props.standalone ? 'Download' : storageStore.selectedKeys.length}</span>
    </button>
  );
  return (
    <Show when={props.standalone} fallback={<>{remove}{download}</>}>
      <footer class="storage-selection-footer">
        <span role="status">{props.count} selected</span>
        {download}
        {remove}
      </footer>
    </Show>
  );
};

const SYNC_STATUS_INTERVAL_MS = 2000;
const SYNC_STATUS_TIMEOUT_MS = 5000;

const StorageToolbar: Component<StorageToolbarProps> = (props) => {
  const [sessionSyncing, setSessionSyncing] = createSignal(false);
  const [tabVisible, setTabVisible] = createSignal(document.visibilityState !== 'hidden');
  onSettled(() => {
    const updateVisibility = () => setTabVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  });
  const workloads = createMemo(() => sessionStore.sessions.flatMap((session) =>
    (session.lifecycle ?? session.status) === 'stopped' ? [] : [{ id: session.id, generation: session.generation }]), {
    equals: (a, b) => a.length === b.length && a.every((session, index) =>
      session.id === b[index].id && session.generation === b[index].generation),
  });
  const syncing = new Set<string>();
  const publish = () => setSessionSyncing(syncing.size > 0);

  createEffect(() => ({ workloads: workloads(), active: props.active && tabVisible() }), state => {
    const sessions = state.workloads.map(({ id, generation }) => ({ id, key: JSON.stringify([id, generation]) }));
    const keys = new Set(sessions.map(({ key }) => key));
    for (const key of syncing) if (!keys.has(key)) syncing.delete(key);
    publish();
    if (!state.active || sessions.length === 0) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await Promise.all(sessions.map(async ({ id, key }) => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SYNC_STATUS_TIMEOUT_MS)]);
          const status = await getContainerSyncStatus(id, signal);
          if (signal.aborted) return;
          if (status === 'syncing') syncing.add(key);
          else if (status === 'success' || status === 'failed' || status === 'skipped' || status === 'timeout') syncing.delete(key);
          publish();
        } catch { /* An unknown observation neither starts nor settles a confirmed sync. */ }
      }));
      if (!controller.signal.aborted) timer = setTimeout(() => { void poll(); }, SYNC_STATUS_INTERVAL_MS);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  });

  const syncDisabled = () => storageStore.syncing || sessionSyncing();

  const syncTooltip = () => {
    if (storageStore.syncing) {
      const r = storageStore.syncResult;
      return r && r.total > 0
        ? `Syncing ${r.triggered} of ${r.total} session${r.total === 1 ? '' : 's'}...`
        : 'Syncing all running sessions...';
    }
    if (sessionSyncing()) return 'A session sync is in progress';
    const r = storageStore.syncResult;
    if (r) {
      if (r.failed > 0) return `Sync errors: ${r.lastError ?? `${r.failed} failed`}`;
      if (r.total === 0) return 'No running sessions to sync';
      return `Synced ${r.triggered} session${r.triggered === 1 ? '' : 's'}`;
    }
    return 'Sync all running sessions to R2 and refresh listing';
  };

  return (
    <div class="storage-actions">
      {/* REQ-STOR-015 AC1+AC6: Sync-now button replaces the search
          toggle in this slot. Click fans out a bisync trigger to all
          the user's running sessions, then silently re-lists R2.
          Disabled while a fan-out is in flight (storageStore.syncing). */}
      <button
        type="button"
        class="storage-icon-btn"
        data-tour="storage-sync" data-testid="storage-sync-now-btn"
        title={syncTooltip()}
        disabled={syncDisabled()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void storageStore.syncNow();
        }}
      >
        <Icon
          path={mdiCloudDownload}
          size={16}
          class={storageStore.syncing ? 'storage-sync-breathing' : ''}
        />
        <Show when={props.standalone}><span>Sync now</span></Show>
      </button>
      <Show when={!props.standalone}><div class="storage-toolbar-separator" /></Show>
      <button
        type="button"
        class={['storage-icon-btn', { 'storage-icon-btn--active': props.showHiddenItems() }]}
        data-tour="storage-hidden" data-testid="storage-hidden-toggle"
        aria-pressed={props.showHiddenItems() ? 'true' : 'false'}
        title={props.showHiddenItems() ? 'Hide Hidden Items' : 'Show Hidden Items'}
        onClick={() => props.setShowHiddenItems(!props.showHiddenItems())}
      >
        <Icon path={mdiEyeOff} size={16} />
        <Show when={props.standalone}><span>Hidden</span></Show>
      </button>
      <button
        type="button"
        class={['storage-icon-btn', { 'storage-icon-btn--active': props.selectionModeEnabled() }]}
        data-tour="storage-select" title="Selection mode"
        aria-pressed={props.selectionModeEnabled() ? 'true' : 'false'}
        onClick={props.toggleSelectionMode}
      >
        <Icon path={mdiSelect} size={16} />
        <Show when={props.standalone}><span>Select</span></Show>
      </button>
      <Show when={!props.standalone}><div class="storage-toolbar-separator" /></Show>
      <button
        type="button"
        class="storage-icon-btn"
        data-tour="storage-folder" title="New Folder"
        onClick={() => {
          const name = prompt('Folder name:');
          if (name?.trim()) storageStore.createFolder(name.trim());
        }}
      >
        <Icon path={mdiFolderPlus} size={16} />
        <Show when={props.standalone}><span>New folder</span></Show>
      </button>
      <button
        type="button"
        class="storage-icon-btn"
        data-tour="storage-upload" title="Upload"
        onClick={() => props.onUploadClick()}
      >
        <Icon path={mdiUpload} size={16} />
        <Show when={props.standalone}><span>Upload</span></Show>
      </button>
      <button
        type="button"
        class="storage-icon-btn"
        data-testid="storage-sync-btn"
        data-tour="storage-refresh" title="Refresh"
        disabled={storageStore.loading}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void storageStore.refresh();
        }}
      >
        <Icon path={mdiSync} size={16} class={storageStore.loading ? 'storage-sync-spinning' : ''} />
        <Show when={props.standalone}><span>Refresh</span></Show>
      </button>
      {props.children}
    </div>
  );
};

export default StorageToolbar;
