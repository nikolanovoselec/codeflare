import { createStore } from 'solid-js';
import { synchronousSetter } from './store-write';
import * as storageApi from '../api/storage';
import { ApiError } from '../api/fetch-helper';
import { getStartupStatus } from '../api/client';
import { shouldUseMultipart, splitIntoParts, fileToBase64 } from '../lib/file-upload';
import { DASHBOARD_LIST_FRESHNESS_MS, STORAGE_BROWSE_RETRY_DELAY_MS, UPLOAD_DISMISS_DELAY_MS } from '../lib/constants';
import type { FileWithPath } from '../lib/file-upload';

interface StorageObject {
  key: string;
  size: number;
  lastModified: string;
  etag?: string;
}

interface UploadItem {
  id: string;
  fileName: string;
  relativePath: string;
  progress: number;
  status: 'pending' | 'uploading' | 'complete' | 'error' | 'aborted';
  error?: string;
  recovery?: { key: string; uploadId: string; discovered?: boolean; aborting?: boolean };
}

interface PreviewFile {
  key: string;
  type: 'text' | 'image' | 'binary';
  content?: string;
  url?: string;
  size: number;
  lastModified: string;
}

interface SyncNowResult {
  triggered: number;
  notRunning: number;
  failed: number;
  total: number;
  lastError?: string;
}

interface StorageState {
  currentPrefix: string;
  objects: StorageObject[];
  prefixes: string[];
  loading: boolean;
  loadingMore: boolean;
  loadMoreError: string | null;
  paginationStarted: boolean;
  browseGeneration: number;
  lastBrowseAttemptAt: number | null;
  hasListing: boolean;
  error: string | null;
  uploads: UploadItem[];
  selectionRevision: number;
  selectedKeys: string[];
  selectedPrefixes: string[];
  isTruncated: boolean;
  nextContinuationToken: string | null;
  stats: storageApi.StorageStatsResponse | null;
  statsError: boolean;
  previewFile: PreviewFile | null;
  backgroundRefreshing: boolean;
  workerName: string;
  // View-only storage (enterprise anti-exfil): when true, download controls render
  // disabled and any attempt opens an explanatory notice instead of fetching.
  // Server-side download.ts is the actual enforcement; the UI just avoids surfacing
  // a raw 403 that "looks broken".
  downloadsDisabled: boolean;
  // Open state for the "downloads disabled by administrator" notice, raised when a
  // user interacts with a disabled download control.
  downloadsNoticeOpen: boolean;
  // REQ-STOR-015: sync-now flag drives the toolbar button's disabled
  // state and spinner overlay. The last result is held briefly so the
  // toolbar can surface "Triggered N sessions" feedback.
  syncing: boolean;
  syncResult: SyncNowResult | null;
}

const initialState: StorageState = {
  currentPrefix: '',
  objects: [],
  prefixes: [],
  loading: false,
  loadingMore: false,
  loadMoreError: null,
  paginationStarted: false,
  browseGeneration: 0,
  lastBrowseAttemptAt: null,
  hasListing: false,
  error: null,
  uploads: [],
  selectionRevision: 0,
  selectedKeys: [],
  selectedPrefixes: [],
  isTruncated: false,
  nextContinuationToken: null,
  stats: null,
  statsError: false,
  previewFile: null,
  backgroundRefreshing: false,
  workerName: 'codeflare',
  downloadsDisabled: false,
  downloadsNoticeOpen: false,
  syncing: false,
  syncResult: null,
};

// REQ-STOR-015 AC6: how long to keep the syncResult visible after the
// fan-out request returns. Long enough for the user to read the toast,
// short enough that stale state does not linger.
const SYNC_RESULT_DISPLAY_MS = 4000;

// Module-scoped timer for the auto-clear of syncResult after a sync
// completes. Tracked so a rapid-fire second syncNow() can cancel the
// first pending clear before it wipes the new result mid-display.
// Declared before its consumer (syncNow.finally) so lint rules
// `no-use-before-define` are satisfied and any future synchronous-init
// caller cannot trip TDZ.
let syncResultClearTimer: number | null = null;
let statsRequest: Promise<void> | undefined;
let statsReadSequence = 0;
let publishedStatsRead = 0;
let staleTotalsThrough = 0;

// REQ-STOR-015 AC6: after fan-out triggers SIGUSR1 on each daemon, poll
// /api/container/startup-status until every triggered session has left
// the 'syncing' state, so the breathing animation reflects the actual
// underlying bisync rather than just the brief fan-out HTTP call.
const SYNC_POLL_INTERVAL_MS = 2000;
// Cap polling at the DO destroy budget (REQ-STOR-005). A bisync that
// runs longer than that would be killed by the SDK anyway.
const SYNC_POLL_TIMEOUT_MS = 135_000;
// If we never observed any session transition into 'syncing', give up
// after this grace window -- the bisync may have completed faster than
// our 2s poll could catch, or the trigger was lost.
const SYNC_POLL_SETTLE_MS = 4000;

async function pollSessionSyncCompletion(sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  const start = Date.now();
  const sawSyncing = new Set<string>();
  // Track consecutive probe failures per session so a transient network
  // outage doesn't silently mask every session as "complete". After
  // PROBE_ERROR_THRESHOLD consecutive errors for a given session the
  // poll surfaces the network failure in syncResult.lastError instead
  // of pretending everything finished cleanly.
  const PROBE_ERROR_THRESHOLD = 3;
  const consecutiveProbeErrors = new Map<string, number>();
  while (Date.now() - start < SYNC_POLL_TIMEOUT_MS) {
    const results = await Promise.all(
      sessionIds.map(async (id) => {
        try {
          const status = await getStartupStatus(id);
          consecutiveProbeErrors.set(id, 0);
          return { id, syncStatus: status.details?.syncStatus, probeError: false };
        } catch {
          const n = (consecutiveProbeErrors.get(id) ?? 0) + 1;
          consecutiveProbeErrors.set(id, n);
          return { id, syncStatus: 'success' as const, probeError: true };
        }
      })
    );
    for (const r of results) {
      if (r.syncStatus === 'syncing') sawSyncing.add(r.id);
    }
    const stillSyncing = results.some((r) => r.syncStatus === 'syncing');
    // If every session has hit the probe-error threshold the network is
    // genuinely down -- surface it so the user knows the spinner stopped
    // due to inability to verify, not actual completion.
    const allProbeFailing = sessionIds.every(
      (id) => (consecutiveProbeErrors.get(id) ?? 0) >= PROBE_ERROR_THRESHOLD
    );
    if (allProbeFailing) {
      setState(s => {
        if (s.syncResult) s.syncResult.lastError = 'Unable to verify sync completion (network error).';
      });
      return;
    }
    if (stillSyncing) {
      await new Promise((res) => setTimeout(res, SYNC_POLL_INTERVAL_MS));
      continue;
    }
    // No session is currently syncing. We're done if we already saw
    // every triggered session transition through 'syncing' OR if the
    // grace window has elapsed (bisync may have finished too fast to
    // catch, or the daemon never received the signal).
    if (sawSyncing.size === sessionIds.length || Date.now() - start > SYNC_POLL_SETTLE_MS) {
      return;
    }
    await new Promise((res) => setTimeout(res, SYNC_POLL_INTERVAL_MS));
  }
}

const [state, writeState] = createStore<StorageState>({ ...initialState });
const setState = synchronousSetter(writeState);
let nextUploadId = 0;

// A hard invalidation rejects the entire pending response, including metadata.
function fenceStatsReads() {
  publishedStatsRead = statsReadSequence;
  statsRequest = undefined;
}

function invalidateFolderTotals() {
  fenceStatsReads();
  setState(s => { if (s.stats) delete s.stats.folderTotals; });
}

export const storageStore = {
  get objects() { return state.objects; },
  get prefixes() { return state.prefixes; },
  get currentPrefix() { return state.currentPrefix; },
  get loading() { return state.loading; },
  get loadingMore() { return state.loadingMore; },
  get loadMoreError() { return state.loadMoreError; },
  get paginationStarted() { return state.paginationStarted; },
  get browseGeneration() { return state.browseGeneration; },
  get error() { return state.error; },
  get uploads() { return state.uploads; },
  get selectionRevision() { return state.selectionRevision; },
  get selectedKeys() { return state.selectedKeys; },
  get selectedPrefixes() { return state.selectedPrefixes; },
  get isTruncated() { return state.isTruncated; },
  get nextContinuationToken() { return state.nextContinuationToken; },
  get stats() { return state.stats; },
  get statsError() { return state.statsError; },
  get previewFile() { return state.previewFile; },
  get backgroundRefreshing() { return state.backgroundRefreshing; },
  get workerName() { return state.workerName; },
  setWorkerName(name: string) { setState(s => { s.workerName = name; }); },
  get downloadsDisabled() { return state.downloadsDisabled; },
  setDownloadsDisabled(v: boolean) { setState(s => { s.downloadsDisabled = v; }); },
  get downloadsNoticeOpen() { return state.downloadsNoticeOpen; },
  showDownloadsNotice() { setState(s => { s.downloadsNoticeOpen = true; }); },
  dismissDownloadsNotice() { setState(s => { s.downloadsNoticeOpen = false; }); },
  get syncing() { return state.syncing; },
  get syncResult() { return state.syncResult; },
  get breadcrumbs() {
    const parts = state.currentPrefix.split('/').filter(Boolean);
    return parts.map((_, i) => parts.slice(0, i + 1).join('/') + '/');
  },

  async refreshListingOnReturn() {
    if (state.loading || state.backgroundRefreshing || state.paginationStarted
      || state.selectedKeys.length || state.selectedPrefixes.length
      || state.uploads.some(upload => upload.status === 'pending' || upload.status === 'uploading')
      || (state.lastBrowseAttemptAt !== null && Date.now() - state.lastBrowseAttemptAt < DASHBOARD_LIST_FRESHNESS_MS)) return;
    await storageStore.browse(undefined, { silent: state.hasListing });
  },

  async browse(prefix?: string, options?: { silent?: boolean }) {
    const browsePrefix = prefix ?? state.currentPrefix;
    const silent = options?.silent ?? false;
    const generation = state.browseGeneration + 1;

    setState((s) => {
      s.browseGeneration = generation;
      if (s.currentPrefix !== browsePrefix) s.hasListing = false;
      s.currentPrefix = browsePrefix;
      s.lastBrowseAttemptAt = Date.now();
      s.loading = !silent;
      s.backgroundRefreshing = silent;
      s.loadingMore = false;
      s.loadMoreError = null;
      s.paginationStarted = false;
      s.error = null;
    });

    const isCurrentBrowse = () => state.browseGeneration === generation && state.currentPrefix === browsePrefix;
    const applyResult = (result: Awaited<ReturnType<typeof storageApi.browseStorage>>) => {
      if (!isCurrentBrowse()) return;
      setState((s) => {
        s.hasListing = true;
        s.objects = result.objects.filter((object) => object.key !== browsePrefix);
        s.prefixes = result.prefixes;
        s.isTruncated = result.isTruncated;
        s.nextContinuationToken = result.nextContinuationToken ?? null;
        s.loading = false;
        s.backgroundRefreshing = false;
      });
    };

    try {
      applyResult(await storageApi.browseStorage(browsePrefix));
    } catch {
      if (!isCurrentBrowse()) return;
      if (silent) {
        setState(s => { s.backgroundRefreshing = false; });
        return;
      }
      // Auto-retry once after delay (handles post-setup bucket creation / secret propagation)
      try {
        await new Promise((resolve) => setTimeout(resolve, STORAGE_BROWSE_RETRY_DELAY_MS));
        if (!isCurrentBrowse()) return;
        applyResult(await storageApi.browseStorage(browsePrefix));
      } catch (retryErr) {
        if (!isCurrentBrowse()) return;
        setState((s) => {
          s.error = retryErr instanceof Error ? retryErr.message : String(retryErr);
          s.loading = false;
          s.backgroundRefreshing = false;
        });
      }
    }
  },

  async loadMore() {
    if (
      state.loading || state.backgroundRefreshing || state.loadingMore ||
      state.loadMoreError !== null || !state.isTruncated ||
      !state.nextContinuationToken
    ) return;

    const generation = state.browseGeneration;
    const prefix = state.currentPrefix;
    const token = state.nextContinuationToken;
    setState((s) => {
      s.paginationStarted = true;
      s.loadingMore = true;
    });

    try {
      const result = await storageApi.browseStorage(prefix, token);
      if (state.browseGeneration !== generation || state.currentPrefix !== prefix || !state.loadingMore) return;
      setState((s) => {
        const objectKeys = new Set(s.objects.map((object) => object.key));
        const prefixKeys = new Set(s.prefixes);
        const appendedObjects = result.objects.filter((object) => {
          if (object.key === prefix || objectKeys.has(object.key)) return false;
          objectKeys.add(object.key);
          return true;
        });
        const appendedPrefixes = result.prefixes.filter((item) => {
          if (prefixKeys.has(item)) return false;
          prefixKeys.add(item);
          return true;
        });
        s.objects = [...s.objects, ...appendedObjects];
        s.prefixes = [...s.prefixes, ...appendedPrefixes];
        s.isTruncated = result.isTruncated;
        s.nextContinuationToken = result.nextContinuationToken ?? null;
        s.loadMoreError = null;
        s.loadingMore = false;
      });
    } catch (error) {
      if (state.browseGeneration !== generation || state.currentPrefix !== prefix || !state.loadingMore) return;
      setState((s) => {
        s.loadMoreError = error instanceof Error ? error.message : String(error);
        s.loadingMore = false;
      });
    }
  },

  async retryLoadMore() {
    if (state.loadMoreError === null) return;
    setState(s => { s.loadMoreError = null; });
    await storageStore.loadMore();
  },

  async navigateTo(prefix: string) {
    storageStore.setSelection([], []);
    await storageStore.browse(prefix);
  },

  async navigateUp() {
    const parts = state.currentPrefix.split('/').filter(Boolean);
    if (parts.length === 0) return;  // Only stop when already at root ''
    const parentPrefix = parts.length === 1 ? '' : parts.slice(0, -1).join('/') + '/';
    await storageStore.navigateTo(parentPrefix);
  },

  async createFolder(name: string) {
    const key = state.currentPrefix + name.replace(/\/+$/, '') + '/';
    try {
      await storageApi.uploadFile(key, '');
      invalidateFolderTotals();
      await storageStore.refresh();
    } catch (e) {
      setState(s => { s.error = e instanceof Error ? e.message : 'Failed to create folder'; });
    }
  },

  async uploadFiles(files: FileWithPath[], destPrefix: string) {
    const uploadItems: UploadItem[] = files.map(f => ({
      id: `upload-${++nextUploadId}`,
      fileName: f.file.name,
      relativePath: f.relativePath,
      progress: 0,
      status: 'pending' as const,
    }));

    setState((s) => {
      s.uploads.push(...uploadItems);
    });

    let uploaded = false;
    for (let i = 0; i < files.length; i++) {
      const fileWithPath = files[i];
      const uploadId = uploadItems[i].id;
      const key = destPrefix + fileWithPath.relativePath;

      setState((s) => {
        const item = s.uploads.find((u) => u.id === uploadId);
        if (item) item.status = 'uploading';
      });

      let multipart: { key: string; uploadId: string } | undefined;
      let completing = false;
      try {
        if (shouldUseMultipart(fileWithPath.file)) {
          const initResult = await storageApi.initiateMultipartUpload(key);
          // Every multipart endpoint normalizes the submitted key once. Reuse
          // that input, not the normalized response, for exact recovery.
          multipart = { key, uploadId: initResult.uploadId };
          const parts = splitIntoParts(fileWithPath.file);
          const completedParts: { partNumber: number; etag: string }[] = [];

          for (let p = 0; p < parts.length; p++) {
            const content = await fileToBase64(new File([parts[p]], fileWithPath.file.name));
            const partResult = await storageApi.uploadPart(key, initResult.uploadId, p + 1, content);
            completedParts.push({ partNumber: p + 1, etag: partResult.etag });

            setState((s) => {
              const item = s.uploads.find((u) => u.id === uploadId);
              if (item) item.progress = Math.round(((p + 1) / parts.length) * 100);
            });
          }

          completing = true;
          await storageApi.completeMultipartUpload(key, initResult.uploadId, completedParts);
        } else {
          const content = await fileToBase64(fileWithPath.file);
          await storageApi.uploadFile(key, content);
        }

        setState((s) => {
          const item = s.uploads.find((u) => u.id === uploadId);
          if (item) {
            item.status = 'complete';
            item.progress = 100;
          }
        });

        invalidateFolderTotals();
        uploaded = true;
        // Auto-dismiss completed upload
        setTimeout(() => {
          setState((s) => {
            const idx = s.uploads.findIndex((u) => u.id === uploadId);
            if (idx !== -1) s.uploads.splice(idx, 1);
          });
        }, UPLOAD_DISMISS_DELAY_MS);
      } catch (err) {
        const restartRequired = err instanceof ApiError && err.code === 'MULTIPART_RESTART_REQUIRED';
        if (restartRequired) void storageStore.refreshMultipartRecovery();
        // Do not delete refused parts or automatically recover an uncertain Complete.
        if (multipart && !completing && !restartRequired) {
          void storageApi.abortMultipartUpload(multipart.key, multipart.uploadId).catch(() => {});
        }
        setState((s) => {
          const item = s.uploads.find((u) => u.id === uploadId);
          if (item) {
            item.status = 'error';
            item.error = err instanceof Error ? err.message : String(err);
            if (completing && multipart && !restartRequired) item.recovery = multipart;
          }
        });
      }
    }

    if (uploaded) await storageStore.refresh();
    else await storageStore.browse();
  },

  async refreshMultipartRecovery() {
    try {
      const current = await storageApi.getMultipartRecovery();
      setState((s) => {
        s.uploads = s.uploads.filter(({ recovery }) => !recovery?.discovered || recovery.aborting
          || (current && recovery.key === current.key && recovery.uploadId === current.uploadId));
        if (!current || s.uploads.some(({ recovery }) => recovery?.uploadId === current.uploadId)) return;
        s.uploads.push({ id: `upload-${++nextUploadId}`, fileName: current.key, relativePath: current.key, progress: 100, status: 'error',
          recovery: { ...current, discovered: true } });
      });
    } catch {
      // Discovery failure does not discard an existing recovery action.
    }
  },

  async abortUnconfirmedUpload(id: string) {
    const recovery = state.uploads.find(upload => upload.id === id)?.recovery;
    if (!recovery || recovery.aborting) return;
    const { key, uploadId, discovered } = recovery;
    const isUpload = (upload: UploadItem) => upload.id === id;
    setState(s => {
      const item = s.uploads.find(isUpload);
      if (item?.recovery) item.recovery.aborting = true;
    });
    try {
      if (discovered) await storageApi.recoverMultipartUpload(key, uploadId);
      else await storageApi.abortMultipartUpload(key, uploadId);
      setState(s => {
        const item = s.uploads.find(isUpload);
        if (!item) return;
        item.status = 'aborted';
        delete item.recovery;
        delete item.error;
      });
    } catch (error) {
      setState(s => {
        const item = s.uploads.find(isUpload);
        if (!item) return;
        item.recovery = { key, uploadId, discovered, aborting: false };
        item.error = error instanceof Error ? error.message : 'Unable to confirm abort.';
      });
      if (discovered && error instanceof ApiError && error.code === 'MULTIPART_RECOVERY_CHANGED') {
        void storageStore.refreshMultipartRecovery();
      }
    }
  },

  async deleteSelected({ standalone = false } = {}) {
    if (state.selectedKeys.length === 0 && state.selectedPrefixes.length === 0) return false;
    const revision = state.selectionRevision;
    try {
      const keys = state.selectedKeys.length > 0 ? [...state.selectedKeys] : undefined;
      const prefixes = state.selectedPrefixes.length > 0 ? [...state.selectedPrefixes] : undefined;
      const { errors } = await storageApi.deleteFiles(keys, prefixes);
      invalidateFolderTotals();
      const current = state.selectionRevision === revision;
      if (!standalone) {
        storageStore.clearSelection();
      } else if (current) {
        const failed = new Set(errors.map(item => item.key));
        storageStore.setSelection(
          keys?.filter(key => failed.has(key)) ?? [],
          prefixes?.filter(prefix => failed.has(prefix)) ?? [],
        );
      }
      const settledRevision = state.selectionRevision;
      await storageStore.refresh();
      return current && errors.length === 0 && state.selectionRevision === settledRevision;
    } catch (err) {
      if (!standalone || state.selectionRevision === revision) {
        setState(s => { s.error = err instanceof Error ? err.message : String(err); });
      }
      return false;
    }
  },


  toggleSelect(key: string) {
    setState((s) => {
      s.selectionRevision++;
      const idx = s.selectedKeys.indexOf(key);
      if (idx >= 0) {
        s.selectedKeys.splice(idx, 1);
      } else {
        s.selectedKeys.push(key);
      }
    });
  },

  toggleSelectPrefix(prefix: string) {
    setState((s) => {
      s.selectionRevision++;
      const idx = s.selectedPrefixes.indexOf(prefix);
      if (idx >= 0) {
        s.selectedPrefixes.splice(idx, 1);
      } else {
        s.selectedPrefixes.push(prefix);
      }
    });
  },

  setSelection(keys: string[], prefixes: string[]) {
    setState(s => {
      s.selectedKeys = keys;
      s.selectedPrefixes = prefixes;
      s.selectionRevision++;
    });
  },

  selectAll() {
    storageStore.setSelection(state.objects.map(o => o.key), state.prefixes.slice());
  },

  clearSelection() {
    storageStore.setSelection([], []);
  },

  fetchStats({ fresh = false } = {}) {
    if (!fresh && statsRequest) return statsRequest;
    const sequence = ++statsReadSequence;
    setState(s => {
      s.statsError = false;
      if (s.stats) delete s.stats.folderTotals;
    });
    const request: Promise<void> = Promise.resolve(storageApi.getStats()).then(stats => {
      if (sequence <= publishedStatsRead) return;
      publishedStatsRead = sequence;
      if (sequence <= staleTotalsThrough) {
        // Ancillary polling superseded the counts, but cannot supply the bucket or quota.
        const current = state.stats;
        if (sequence !== statsReadSequence || !current || !stats.bucketName
          || (current.bucketName && current.bucketName !== stats.bucketName)) return;
        setState(s => {
          s.stats = {
            ...current,
            bucketName: stats.bucketName,
            maxStorageBytes: current.maxStorageBytes === undefined ? stats.maxStorageBytes : current.maxStorageBytes,
          };
        });
        return;
      }
      // Replace the whole response: merging would retain another bucket's
      // details when the new response omits optional fields.
      setState(s => {
        s.stats = { ...stats };
        if (sequence !== statsReadSequence) delete s.stats.folderTotals;
        s.statsError = false;
      });
    }).catch(() => {
      // Keep errors separate from listing state, including on initial load.
      if (sequence === statsReadSequence && sequence > publishedStatsRead) setState(s => { s.statsError = true; });
    }).finally(() => {
      if (statsRequest === request) statsRequest = undefined;
    });
    statsRequest = request;
    return request;
  },

  async openPreview(key: string) {
    try {
      const preview = await storageApi.getPreview(key);
      const previewFile: PreviewFile = {
        key,
        type: preview.type,
        size: preview.size,
        lastModified: preview.lastModified,
        ...(preview.type === 'text' ? { content: preview.content } : {}),
        ...(preview.type === 'image' ? { url: preview.url } : {}),
      };
      setState(s => { s.previewFile = previewFile; });
    } catch (err) {
      setState(s => { s.error = err instanceof Error ? err.message : String(err); });
    }
  },

  closePreview() {
    setState(s => { s.previewFile = null; });
  },

  searchFiles(query: string) {
    if (!query) {
      return { objects: [...state.objects], prefixes: [...state.prefixes] };
    }
    const lowerQuery = query.toLowerCase();
    return {
      objects: state.objects.filter((o) => o.key.toLowerCase().includes(lowerQuery)),
      prefixes: state.prefixes.filter((p) => p.toLowerCase().includes(lowerQuery)),
    };
  },

  async refresh(options?: { silent?: boolean }) {
    await Promise.all([storageStore.browse(undefined, options), storageStore.fetchStats({ fresh: true })]);
  },

  /**
   * REQ-STOR-015: fan-out a bisync trigger to all the user's running
   * sessions, then re-list R2 once the trigger completes.
   *
   * The fan-out call itself is fast (it triggers SIGUSR1 per session
   * and returns). The actual bisync runs in each container's daemon
   * AFTER the trigger returns, so we re-list R2 after a short delay
   * to give the bisyncs a chance to propagate fresh content before
   * the user sees the new listing.
   *
   * Hibernation-resilient: the response shape includes `not-running`
   * for sleeping containers. The aggregate counters distinguish
   * triggered / not-running / failed so the user gets honest feedback.
   */
  async syncNow() {
    if (state.syncing) return;  // idempotent click guard
    setState(s => { s.syncing = true; s.syncResult = null; });
    try {
      const result = await storageApi.syncAllSessions();
      const aggregate: SyncNowResult = {
        triggered: result.sessions.filter((s) => s.status === 'triggered').length,
        notRunning: result.sessions.filter((s) => s.status === 'not-running').length,
        failed: result.sessions.filter((s) => s.status === 'failed').length,
        total: result.count,
        lastError: result.sessions.find((s) => s.status === 'failed')?.error,
      };
      setState(s => { s.syncResult = aggregate; });

      // Poll each triggered session's bisync state until none report
      // 'syncing'. Without this the breathing animation only lasts the
      // ~1s of the fan-out HTTP call -- the user would not see a
      // visual cue while the actual bisync (10-90s) runs.
      const triggeredIds = result.sessions
        .filter((s) => s.status === 'triggered')
        .map((s) => s.sessionId);
      await pollSessionSyncCompletion(triggeredIds);

      // Re-list R2 so the user sees the freshest state. Silent to
      // avoid a loading spinner on top of the breathing icon.
      await storageStore.refresh({ silent: true });
    } catch (err) {
      setState(s => {
        s.syncResult = {
          triggered: 0,
          notRunning: 0,
          failed: 0,
          total: 0,
          lastError: err instanceof Error ? err.message : String(err),
        };
      });
    } finally {
      setState(s => { s.syncing = false; });
      // Auto-clear the result message after a brief display window.
      // Track the timer so a rapid-fire second syncNow() cancels the
      // first pending clear (otherwise the previous result wipes the
      // new one mid-display). Module-scoped — there is only ever one
      // sync result visible at a time.
      if (syncResultClearTimer !== null) clearTimeout(syncResultClearTimer);
      syncResultClearTimer = setTimeout(() => {
        syncResultClearTimer = null;
        setState(s => { if (!s.syncing) s.syncResult = null; });
      }, SYNC_RESULT_DISPLAY_MS) as unknown as number;
    }
  },
};

/** Ancillary polling supplies only bucket totals. Unchanged totals retain detail. */
export function updateStatsFromBatch(stats: { totalFiles: number; totalFolders: number; totalSizeBytes: number }): void {
  const prev = state.stats;
  if (prev && prev.totalFiles === stats.totalFiles && prev.totalFolders === stats.totalFolders
    && prev.totalSizeBytes === stats.totalSizeBytes) return;
  if (prev) {
    // Keep an incomplete summary's in-flight hydration shared with overlapping entries.
    if (!prev.bucketName || prev.maxStorageBytes === undefined) staleTotalsThrough = statsReadSequence;
    else fenceStatsReads();
  }
  setState(s => {
    s.stats = { ...s.stats, ...stats };
    delete s.stats.folderTotals;
  });
}

/** @internal test-only */
export function _resetForTests() {
  publishedStatsRead = statsReadSequence;
  statsRequest = undefined;
  setState((s) => {
    Object.assign(s, { ...initialState, selectedKeys: [], selectedPrefixes: [], uploads: [], backgroundRefreshing: false });
  });
}
