import type { JSX } from '@solidjs/web';
import { Component, Show, onCleanup, createSignal, createMemo, createEffect } from 'solid-js';
import { mdiDatabase } from '@mdi/js';
import { storageStore } from '../stores/storage';
import { sessionStore } from '../stores/session';
import { createStorageDownloadPolicy, downloadFile, type DownloadResult } from '../lib/download';
import { extractFilesFromDrop } from '../lib/file-upload';
import { ALWAYS_VISIBLE_SPECIAL_PREFIXES } from '../lib/special-folders';
import Button from './ui/Button';
import Icon from './Icon';
import StorageBreadcrumbs from './storage/StorageBreadcrumbs';
import StorageToolbar, { StorageSelectionActions } from './storage/StorageToolbar';
import FileList from './storage/FileList';
import UploadQueue from './storage/UploadQueue';
import '../styles/storage-browser.css';

interface StorageBrowserProps {
  guide?: JSX.Element;
  standalone?: boolean;
  active?: boolean;
  hidden?: boolean;
  onEntry?: () => Promise<boolean>;
  verifyPolicy?: () => boolean | Promise<boolean>;
}

const SyncNotices: Component = () => (
  <>
    <Show when={sessionStore.sessions.some((session) => session.status === 'running' && sessionStore.getMetricsForSession(session.id)?.syncStatus === 'failed')}>
      <div class="storage-sync-notice storage-sync-notice--error" role="status" aria-live="polite">
        Sync failed. If local disk is full, free local space, then click the cloud Sync now button to retry. Deleting only from R2 does not immediately free local disk space.
      </div>
    </Show>

    {/* REQ-STOR-015: ephemeral notice for sync results that the user
        should see beyond a tooltip-on-hover. Only renders for the
        two non-trivial outcomes: no running sessions (the trigger
        was a no-op), and failures. Successful syncs stay silent
        because the listing refresh is the visible confirmation. The
        store auto-clears syncResult after SYNC_RESULT_DISPLAY_MS so
        the notice disappears on its own. */}
    <Show
      when={
        !storageStore.syncing &&
        storageStore.syncResult &&
        (storageStore.syncResult.total === 0 || storageStore.syncResult.failed > 0)
      }
    >
      <div
        class={['storage-sync-notice', {
          'storage-sync-notice--info': storageStore.syncResult?.total === 0,
          'storage-sync-notice--error': (storageStore.syncResult?.failed ?? 0) > 0,
        }]}
        role="status"
        aria-live="polite"
      >
        {storageStore.syncResult?.total === 0
          ? 'No running sessions to sync. Start a session to push files to the container.'
          : `Sync failed on ${storageStore.syncResult?.failed} session${storageStore.syncResult?.failed === 1 ? '' : 's'}${
              storageStore.syncResult?.lastError ? `: ${storageStore.syncResult.lastError}` : '.'
            }`}
      </div>
    </Show>
  </>
);

const StorageBrowser: Component<StorageBrowserProps> = (props) => {
  const [isDragOver, setIsDragOver] = createSignal(false);
  // SEARCH UI DISABLED 2026-05-18 (sync-v2): the setter is unused at
  // runtime because the toolbar button that flipped it was removed.
  // Underscore prefix matches the project's oxlint convention for
  // intentionally-unused identifiers. To restore: rename back to
  // `setShowSearch` and re-add the toggle button in StorageToolbar.
  const [showSearch, _setShowSearch] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal('');
  const [selectionModeEnabled, setSelectionModeEnabled] = createSignal(false);
  const [showHiddenItems, setShowHiddenItems] = createSignal(false);
  const workspaceSyncEnabled = createMemo(() => sessionStore.preferences.workspaceSyncEnabled === true);

  let searchInputRef: HTMLInputElement | undefined;
  const storagePolicy = createStorageDownloadPolicy(() => props.onEntry?.());

  const active = () => props.active !== false && !props.hidden;
  createEffect(active, (visible) => {
    storagePolicy.setActive(visible);
    if (!visible) return;
    void storageStore.refreshListingOnReturn();
    void storageStore.fetchStats();
  });

  let disposed = false;
  onCleanup(() => {
    disposed = true;
    // Dashboard selection belongs to this Code view, not the cached listing.
    if (!props.standalone && (storageStore.selectedKeys.length || storageStore.selectedPrefixes.length)) {
      // Disposal runs in an owned scope. Only clear this view's selection
      // after disposal, never one made by a replacement view.
      const revision = storageStore.selectionRevision;
      queueMicrotask(() => {
        if (storageStore.selectionRevision === revision) storageStore.clearSelection();
      });
    }
    storagePolicy.setActive(false);
  });

  const isHiddenPath = (path: string): boolean =>
    path.split('/').filter(Boolean).some((segment) => segment.startsWith('.'));

  const displayedItems = createMemo(() => {
    const q = searchQuery();
    const isSearching = !!q;
    const source = isSearching
      ? storageStore.searchFiles(q)
      : { objects: storageStore.objects, prefixes: storageStore.prefixes };

    let workspaceFiltered = workspaceSyncEnabled()
      ? source
      : {
        objects: source.objects.filter((obj) => !obj.key.startsWith('workspace/')),
        prefixes: source.prefixes.filter((prefix) => !prefix.startsWith('workspace/')),
      };

    // Always show "Workspace" folder at root level when sync is enabled
    if (workspaceSyncEnabled() && storageStore.currentPrefix === '' && !workspaceFiltered.prefixes.includes('workspace/')) {
      workspaceFiltered = {
        ...workspaceFiltered,
        prefixes: [...workspaceFiltered.prefixes, 'workspace/'].sort(),
      };
    }

    // Always-on special folders (Vault, Uploads, Temporary). These are
    // auto-created by the container entrypoint and bisynced unconditionally,
    // so they should appear in the storage panel even when R2 has no objects
    // under them yet (otherwise a brand-new user sees a confusing empty panel
    // and cannot tell whether the rows even exist). Skipped when the user is
    // searching: synthetic rows have no objects[] entries to match against
    // a query, so injecting them would falsely imply the search matched
    // them. At any other prefix the standard listing wins.
    if (storageStore.currentPrefix === '' && !isSearching) {
      const missing = ALWAYS_VISIBLE_SPECIAL_PREFIXES.filter(
        (p) => !workspaceFiltered.prefixes.includes(p),
      );
      if (missing.length > 0) {
        workspaceFiltered = {
          ...workspaceFiltered,
          prefixes: [...workspaceFiltered.prefixes, ...missing].sort(),
        };
      }
    }

    if (showHiddenItems()) {
      return workspaceFiltered;
    }

    return {
      objects: workspaceFiltered.objects.filter((obj) => !isHiddenPath(obj.key)),
      prefixes: workspaceFiltered.prefixes.filter((prefix) => !isHiddenPath(prefix)),
    };
  });

  createEffect(
    () => !workspaceSyncEnabled() && storageStore.currentPrefix,
    prefix => { if (prefix && prefix.startsWith('workspace/')) void storageStore.navigateTo(''); },
  );

  // Which special-folder info tooltip is currently expanded (workspace/,
  // Vault/, Uploads/, Temporary/), or null. Single-tooltip state - opening a
  // second one closes the first, matching the prior workspace-only behaviour.
  const [openSpecialTooltip, setOpenSpecialTooltip] = createSignal<string | null>(null);
  const [lastSelectedId, setLastSelectedId] = createSignal<string | null>(null);
  const selectedKeySet = createMemo(() => new Set(storageStore.selectedKeys));
  const selectedPrefixSet = createMemo(() => new Set(storageStore.selectedPrefixes));

  const orderedIds = () => {
    const items = displayedItems();
    return [
      ...items.prefixes.map((p) => `p:${p}`),
      ...items.objects.map((o) => `f:${o.key}`),
    ];
  };

  const applySelection = (targetId: string, shiftKey: boolean) => {
    const lastId = lastSelectedId();
    if (!shiftKey || !lastId) {
      if (targetId.startsWith('p:')) {
        storageStore.toggleSelectPrefix(targetId.slice(2));
      } else {
        storageStore.toggleSelect(targetId.slice(2));
      }
      setLastSelectedId(targetId);
      return;
    }

    const ids = orderedIds();
    const start = ids.indexOf(lastId);
    const end = ids.indexOf(targetId);
    if (start === -1 || end === -1) {
      if (targetId.startsWith('p:')) {
        storageStore.toggleSelectPrefix(targetId.slice(2));
      } else {
        storageStore.toggleSelect(targetId.slice(2));
      }
      setLastSelectedId(targetId);
      return;
    }

    const [from, to] = start < end ? [start, end] : [end, start];
    const nextKeys = new Set(storageStore.selectedKeys);
    const nextPrefixes = new Set(storageStore.selectedPrefixes);
    for (const id of ids.slice(from, to + 1)) {
      if (id.startsWith('p:')) {
        nextPrefixes.add(id.slice(2));
      } else {
        nextKeys.add(id.slice(2));
      }
    }
    storageStore.setSelection([...nextKeys], [...nextPrefixes]);
    setLastSelectedId(targetId);
  };

  const selectedCount = () => storageStore.selectedKeys.length + storageStore.selectedPrefixes.length;

  const toggleSelectionMode = () => {
    const nextEnabled = !selectionModeEnabled();
    setSelectionModeEnabled(nextEnabled);
    if (!nextEnabled) {
      storageStore.clearSelection();
      setLastSelectedId(null);
    }
  };

  const handleDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (e.dataTransfer) {
      const files = await extractFilesFromDrop(e.dataTransfer);
      if (files.length > 0) {
        await storageStore.uploadFiles(files, storageStore.currentPrefix);
      }
    }
  };

  const handleFileDragStart = (key: string, e: DragEvent) => {
    if (e.dataTransfer) {
      e.dataTransfer.setData('application/x-r2-key', key);
    }
  };

  const handleFileInputChange = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input.files) {
      const files = Array.from(input.files).map(f => ({
        file: f,
        relativePath: f.name,
      }));
      await storageStore.uploadFiles(files, storageStore.currentPrefix);
      input.value = '';
    }
  };

  const handleSearchInput = (e: Event) => {
    const value = (e.target as HTMLInputElement).value;
    setSearchQuery(value);
    storageStore.searchFiles(value);
  };

  // Multi-select download. Each file goes through the shared downloadFile() helper,
  // which returns 'blocked' on a DOWNLOADS_DISABLED 403 (view-only storage) so we
  // show the friendly notice instead of the raw "downloads failed" alert — correct
  // even when the cached downloadsDisabled flag was stale at click time.
  const triggerDownload = async (key: string): Promise<DownloadResult> => {
    if (storageStore.downloadsDisabled) {
      storageStore.showDownloadsNotice();
      return 'blocked';
    }
    const result = await downloadFile(key);
    if (result === 'blocked') storageStore.showDownloadsNotice();
    return result;
  };

  const handleDownloadSelected = async () => {
    const keys = [...storageStore.selectedKeys];
    const selectionRevision = storageStore.selectionRevision;
    if (props.active === false) return;
    const verified = (props.verifyPolicy ?? storagePolicy.verify)();
    if (verified !== true && !await verified) return;
    const selectionIsCurrent = () => !disposed && props.active !== false
      && storageStore.selectionRevision === selectionRevision;
    if (!selectionIsCurrent()) return;
    // View-only storage: show the notice once instead of looping into per-file failures.
    if (storageStore.downloadsDisabled) {
      storageStore.showDownloadsNotice();
      return;
    }
    let failed = 0;
    let blocked = false;
    for (const key of keys) {
      const result = await triggerDownload(key);
      if (result === 'failed') failed += 1;
      if (result === 'blocked') blocked = true;
    }
    if (selectionIsCurrent() && (!props.standalone || (!failed && !blocked))) {
      setSelectionModeEnabled(false);
      if (props.standalone) {
        storageStore.clearSelection();
        setLastSelectedId(null);
      }
    }
    if (failed > 0) {
      // No global toast component is wired up yet; the per-file logger.error
      // calls capture the detail and the alert surfaces the aggregate to the
      // user so a partial batch failure does not look like silent success.
      // eslint-disable-next-line no-alert
      globalThis.alert?.(`${failed} of ${keys.length} downloads failed. See browser console for details.`);
    }
  };

  createEffect(showSearch, visible => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      searchInputRef?.focus();
      searchInputRef?.select();
    });
    return () => cancelAnimationFrame(frame);
  });

  let fileInputRef: HTMLInputElement | undefined;

  const SelectionActions = () => (
    <Show when={selectionModeEnabled() && selectedCount() > 0}>
      <StorageSelectionActions
        standalone={props.standalone}
        count={selectedCount()}
        onDeleteSelected={async () => {
          if (props.standalone) {
            const count = selectedCount();
            const contents = storageStore.selectedPrefixes.length ? ', including folder contents' : '';
            if (!window.confirm(`Delete ${count} selected ${count === 1 ? 'item' : 'items'}${contents}? This cannot be undone.`)) return;
            if (!await storageStore.deleteSelected({ standalone: true })) return;
          } else {
            void storageStore.deleteSelected();
          }
          setSelectionModeEnabled(false);
          setLastSelectedId(null);
        }}
        onDownloadSelected={handleDownloadSelected}
      />
    </Show>
  );

  return (
    <div class="storage-browser" data-testid="storage-browser" hidden={props.hidden}>
      {props.guide}
      <Show when={props.standalone}>
        <header class="storage-panel-header">
          <h2 class="storage-panel-title"><Icon path={mdiDatabase} size={19} aria-hidden="true" />Storage Browser</h2>
          <StorageBreadcrumbs currentPrefix={storageStore.currentPrefix} standalone />
        </header>
      </Show>
      <div class="storage-browser-header">
        <Show when={!props.standalone}><StorageBreadcrumbs currentPrefix={storageStore.currentPrefix} /></Show>
        <StorageToolbar
          standalone={props.standalone}
          active={active()}
          // SEARCH UI DISABLED 2026-05-18 (REQ-STOR-015 + sync-v2 PR):
          // the search-toggle button was removed from StorageToolbar.
          // showSearch / setShowSearch / searchQuery / setSearchQuery /
          // handleSearchInput remain declared above, and the
          // <Show when={showSearch()}> render block below stays in
          // place. They are now latent (nothing flips showSearch to
          // true), and storageStore.searchFiles() is still callable
          // by anything that wants the filter chain. To restore: add
          // a button in StorageToolbar that calls setShowSearch and
          // re-add showSearch + setShowSearch to its props.
          showHiddenItems={showHiddenItems}
          setShowHiddenItems={setShowHiddenItems}
          selectionModeEnabled={selectionModeEnabled}
          toggleSelectionMode={toggleSelectionMode}
          onUploadClick={() => fileInputRef?.click()}
        >
          <Show when={!props.standalone}><SelectionActions /></Show>
        </StorageToolbar>
        <Show when={props.standalone}><SyncNotices /></Show>
      </div>
      <Show when={!props.standalone}><SyncNotices /></Show>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        style="display: none"
        onChange={handleFileInputChange}
      />

      <Show when={showSearch()}>
        <div class="storage-search-bar">
          <input
            ref={searchInputRef}
            type="text"
            class="storage-search-input"
            data-testid="storage-search-input"
            placeholder="Search files..."
            value={searchQuery()}
            onInput={handleSearchInput}
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
          />
        </div>
      </Show>

      <Show when={storageStore.loading}>
        <div class="storage-loading" data-testid="storage-loading">
          <div class="storage-loading-spinner" />
          <span>Loading files...</span>
        </div>
      </Show>

      <Show when={storageStore.error}>
        <div class="storage-error" data-testid="storage-error">
          <p>{storageStore.error}</p>
          <Button variant="secondary" size="sm" onClick={() => storageStore.refresh()}>
            Retry
          </Button>
        </div>
      </Show>

      <Show when={!storageStore.loading && !storageStore.error}>
        <FileList
          active={active()}
          standalone={props.standalone}
          displayedItems={displayedItems}
          isDragOver={isDragOver}
          selectionModeEnabled={selectionModeEnabled}
          selectedKeySet={selectedKeySet}
          selectedPrefixSet={selectedPrefixSet}
          openSpecialTooltip={openSpecialTooltip}
          setOpenSpecialTooltip={setOpenSpecialTooltip}
          applySelection={applySelection}
          handleDragOver={handleDragOver}
          handleDragLeave={handleDragLeave}
          handleDrop={handleDrop}
          handleFileDragStart={handleFileDragStart}
        />
      </Show>

      <UploadQueue />
      <Show when={props.standalone}><SelectionActions /></Show>
    </div>
  );
};

export default StorageBrowser;
