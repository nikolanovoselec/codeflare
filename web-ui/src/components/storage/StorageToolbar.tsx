import { Component, Show, Accessor, createEffect, createSignal, onCleanup } from 'solid-js';
import { getStartupStatus } from '../../api/client';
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
  selectedCount: Accessor<number>;
  onUploadClick: () => void;
  onDeleteSelected: () => void;
  onDownloadSelected: () => Promise<void>;
}

interface SyncCheck {
  controller: AbortController;
  active: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const StorageToolbar: Component<StorageToolbarProps> = (props) => {
  const [sessionSyncing, setSessionSyncing] = createSignal(false);
  const checks = new Map<string, SyncCheck>();
  const publish = () => setSessionSyncing(Array.from(checks.values()).some((check) => check.active));
  const cancel = (check: SyncCheck) => {
    check.controller.abort();
    clearTimeout(check.timer);
  };
  onCleanup(() => { for (const check of checks.values()) cancel(check); });

  createEffect(() => {
    // Batch metrics are sampled, not a live lock. Only confirm sync for
    // workload owners, and never re-arm a settled check for the same sample.
    const candidates = new Map<string, string>();
    if (props.active) for (const session of sessionStore.sessions) {
      if ((session.lifecycle ?? session.status) === 'stopped') continue;
      const metrics = sessionStore.getMetricsForSession(session.id);
      if (metrics?.syncStatus === 'syncing') {
        candidates.set(JSON.stringify([session.id, session.generation, metrics.updatedAt]), session.id);
      }
    }
    for (const [key, check] of checks) {
      if (!candidates.has(key)) {
        cancel(check);
        checks.delete(key);
      }
    }
    for (const [key, id] of candidates) {
      if (checks.has(key)) continue;
      const check: SyncCheck = {
        controller: new AbortController(), active: true,
      };
      checks.set(key, check);
      const probe = async () => {
        const { signal } = check.controller;
        let syncing = false;
        try {
          const status = await getStartupStatus(id, AbortSignal.any([signal, AbortSignal.timeout(5000)]));
          syncing = status.details?.syncStatus === 'syncing';
        } catch { /* An unavailable probe cannot confirm a live sync lock. */ }
        if (signal.aborted) return;
        check.active = syncing;
        publish();
        if (syncing) check.timer = setTimeout(() => { void probe(); }, 2000);
      };
      void probe();
    }
    publish();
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
        data-testid="storage-sync-now-btn"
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
      </button>
      <div class="storage-toolbar-separator" />
      <button
        type="button"
        class="storage-icon-btn"
        classList={{ 'storage-icon-btn--active': props.showHiddenItems() }}
        data-testid="storage-hidden-toggle"
        title={props.showHiddenItems() ? 'Hide Hidden Items' : 'Show Hidden Items'}
        onClick={() => props.setShowHiddenItems(!props.showHiddenItems())}
      >
        <Icon path={mdiEyeOff} size={16} />
      </button>
      <button
        type="button"
        class="storage-icon-btn"
        classList={{ 'storage-icon-btn--active': props.selectionModeEnabled() }}
        title="Selection mode"
        onClick={props.toggleSelectionMode}
      >
        <Icon path={mdiSelect} size={16} />
      </button>
      <div class="storage-toolbar-separator" />
      <button
        type="button"
        class="storage-icon-btn"
        title="New Folder"
        onClick={() => {
          const name = prompt('Folder name:');
          if (name?.trim()) storageStore.createFolder(name.trim());
        }}
      >
        <Icon path={mdiFolderPlus} size={16} />
      </button>
      <button
        type="button"
        class="storage-icon-btn"
        title="Upload"
        onClick={() => props.onUploadClick()}
      >
        <Icon path={mdiUpload} size={16} />
      </button>
      <button
        type="button"
        class="storage-icon-btn"
        data-testid="storage-sync-btn"
        title="Refresh"
        disabled={storageStore.loading}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void storageStore.browse();
        }}
      >
        <Icon path={mdiSync} size={16} class={storageStore.loading ? 'storage-sync-spinning' : ''} />
      </button>
      <Show when={props.selectionModeEnabled() && props.selectedCount() > 0}>
        <button
          type="button"
          class="storage-action-btn storage-action-btn--delete"
          title="Delete selected"
          onClick={props.onDeleteSelected}
        >
          <Icon path={mdiDelete} size={14} />
          <span>{props.selectedCount()}</span>
        </button>
        <button
          type="button"
          class="storage-action-btn storage-action-btn--download"
          classList={{ 'storage-action-btn--blocked': storageStore.downloadsDisabled }}
          data-testid="storage-download-selected"
          title={storageStore.downloadsDisabled ? 'Downloads are disabled by your administrator' : 'Download selected'}
          aria-disabled={storageStore.downloadsDisabled || undefined}
          onClick={props.onDownloadSelected}
          disabled={!storageStore.downloadsDisabled && storageStore.selectedKeys.length === 0}
        >
          <Icon path={mdiDownload} size={14} />
          <span>{storageStore.selectedKeys.length}</span>
        </button>
      </Show>
    </div>
  );
};

export default StorageToolbar;
