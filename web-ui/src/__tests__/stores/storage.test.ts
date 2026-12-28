import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createComponent, createSignal, flush } from 'solid-js';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { ApiError } from '../../api/fetch-helper';
import UploadQueue from '../../components/storage/UploadQueue';
import StorageBrowser from '../../components/StorageBrowser';
import DownloadsDisabledPopup from '../../components/DownloadsDisabledPopup';

// Mock the API modules BEFORE importing the store
vi.mock('../../api/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/storage')>()),
  browseStorage: vi.fn(),
  uploadFile: vi.fn(),
  initiateMultipartUpload: vi.fn(),
  uploadPart: vi.fn(),
  completeMultipartUpload: vi.fn(),
  abortMultipartUpload: vi.fn(),
  getMultipartRecovery: vi.fn().mockResolvedValue(null),
  recoverMultipartUpload: vi.fn(),
  deleteFiles: vi.fn(),
  getStats: vi.fn(),
  getPreview: vi.fn(),
}));

// Mock constants to eliminate retry delay in tests
vi.mock('../../lib/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/constants')>();
  return { ...actual, STORAGE_BROWSE_RETRY_DELAY_MS: 0 };
});

// Mock file-upload helpers
vi.mock('../../lib/file-upload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/file-upload')>()),
  shouldUseMultipart: vi.fn((file: File) => file.size > 5 * 1024 * 1024),
  splitIntoParts: vi.fn((file: File) => [file.slice(0, file.size)]),
  fileToBase64: vi.fn(() => Promise.resolve('base64content')),
}));

import * as storageApi from '../../api/storage';
import { shouldUseMultipart, splitIntoParts } from '../../lib/file-upload';
import { storageStore, _resetForTests, updateStatsFromBatch } from '../../stores/storage';

// Get typed mocks
const mockBrowseStorage = vi.mocked(storageApi.browseStorage);
const mockUploadFile = vi.mocked(storageApi.uploadFile);
const mockInitiateMultipartUpload = vi.mocked(storageApi.initiateMultipartUpload);
const mockUploadPart = vi.mocked(storageApi.uploadPart);
const mockCompleteMultipartUpload = vi.mocked(storageApi.completeMultipartUpload);
const mockDeleteFiles = vi.mocked(storageApi.deleteFiles);
const mockGetStats = vi.mocked(storageApi.getStats);
const mockGetPreview = vi.mocked(storageApi.getPreview);
const mockShouldUseMultipart = vi.mocked(shouldUseMultipart);
const mockSplitIntoParts = vi.mocked(splitIntoParts);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('Storage Store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTests();
  });

  describe('initial state', () => {
    it('should have correct defaults', () => {
      expect(storageStore.currentPrefix).toBe('');
      expect(storageStore.objects).toEqual([]);
      expect(storageStore.prefixes).toEqual([]);
      expect(storageStore.loading).toBe(false);
      expect(storageStore.error).toBeNull();
      expect(storageStore.uploads).toEqual([]);
      expect(storageStore.selectedKeys).toEqual([]);
      expect(storageStore.selectedPrefixes).toEqual([]);
      expect(storageStore.isTruncated).toBe(false);
      expect(storageStore.nextContinuationToken).toBeNull();
      expect(storageStore.loadingMore).toBe(false);
      expect(storageStore.loadMoreError).toBeNull();
      expect(storageStore.paginationStarted).toBe(false);
      expect(storageStore.browseGeneration).toBe(0);
    });
  });

  // REQ-ENTERPRISE-019 — View-only storage (enterprise anti-exfil): the flag download
  // controls bind their blocked (disabled-looking) state to, plus the notice popup
  // raised on interaction. Hydrated from GET /api/user; default OFF.
  describe('REQ-ENTERPRISE-019: view-only storage (downloads disabled)', () => {
    it('defaults to false', () => {
      expect(storageStore.downloadsDisabled).toBe(false);
    });

    it('flips via the setter', () => {
      storageStore.setDownloadsDisabled(true);
      expect(storageStore.downloadsDisabled).toBe(true);
      storageStore.setDownloadsDisabled(false);
      expect(storageStore.downloadsDisabled).toBe(false);
    });

    it('downloads notice defaults closed and toggles via show/dismiss', () => {
      expect(storageStore.downloadsNoticeOpen).toBe(false);
      storageStore.showDownloadsNotice();
      expect(storageStore.downloadsNoticeOpen).toBe(true);
      storageStore.dismissDownloadsNotice();
      expect(storageStore.downloadsNoticeOpen).toBe(false);
    });

    it('REQ-ENTERPRISE-019 AC2: fetched user-profile policy reaches storage controls and opens the blocked-download notice', async () => {
      // Keep the real HTTP parser, store, controls and notice in this chain.
      // Only network bytes and the unrelated storage listing are controlled.
      const client = await vi.importActual<typeof import('../../api/client')>('../../api/client');
      const requests: string[] = [];
      let downloadsDisabled = false;
      const policyReply = deferred<void>();
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        requests.push(url);
        if (url !== '/api/user') throw new Error(`Unexpected network request: ${url}`);
        if (downloadsDisabled) await policyReply.promise;
        return new Response(JSON.stringify({
          email: 'viewer@example.com', authenticated: true, bucketName: 'fixture-bucket',
          enterpriseMode: true, downloadsDisabled,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      });
      // Use a root object so the listing is visible without workspace sync.
      mockBrowseStorage.mockResolvedValueOnce({
        objects: [{ key: 'policy.txt', size: 4, lastModified: '2026-01-01T00:00:00Z' }],
        prefixes: [], isTruncated: false,
      });
      try {
        expect(storageStore.downloadsDisabled).toBe(false);
        const [visible, setVisible] = createSignal(false);
        render(() => [createComponent(StorageBrowser, {
          get active() { return visible(); },
          onEntry: async () => { storageStore.setDownloadsDisabled((await client.getUser()).downloadsDisabled === true); return true; },
        }), createComponent(DownloadsDisabledPopup, {})]);
        expect(requests).toEqual([]);
        setVisible(true);
        expect(await screen.findByText('policy.txt')).toBeVisible();
        flush(() => setVisible(false));
        downloadsDisabled = true;
        flush(() => setVisible(true));
        fireEvent.click(screen.getByTitle('Selection mode'));
        fireEvent.click(screen.getByText('policy.txt'));
        const download = screen.getByTestId('storage-download-selected');
        // Intentional UI contract: blocked-looking, but still operable for notice.
        expect(download).toBeEnabled();
        fireEvent.click(download);
        expect(requests).toEqual(['/api/user', '/api/user']);
        expect(screen.queryByRole('alertdialog', { name: 'Downloads disabled' })).not.toBeInTheDocument();
        policyReply.resolve();
        expect(await screen.findByRole('alertdialog', { name: 'Downloads disabled' })).toHaveTextContent(
          'Downloading files is disabled by your administrator.',
        );
        // Wire boundary: profile delivery happened, no download request escaped.
        expect(requests).toEqual(['/api/user', '/api/user']);
      } finally {
        cleanup();
        fetch.mockRestore();
      }
    });

    it.each(['first.txt', 'second.txt'])('REQ-ENTERPRISE-019 AC2: rebuilding the selection with %s cancels a pending download', async next => {
      const policy = deferred<boolean>();
      mockBrowseStorage.mockResolvedValueOnce({ objects: ['first.txt', 'second.txt'].map(key => ({ key, size: 1,
        lastModified: '2026-12-01T00:00:00Z' })), prefixes: [], isTruncated: false });
      const requests: string[] = [];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        requests.push(String(input));
        return Response.json({ code: 'DOWNLOADS_DISABLED' }, { status: 403 });
      });
      try {
        render(() => createComponent(StorageBrowser, { onEntry: () => policy.promise }));
        const first = await screen.findByText('first.txt');
        fireEvent.click(screen.getByTitle('Selection mode'));
        fireEvent.click(first);
        fireEvent.click(screen.getByTestId('storage-download-selected'));
        fireEvent.click(first);
        fireEvent.click(screen.getByText(next));
        policy.resolve(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(requests.filter(url => url.startsWith('/api/storage/download?'))).toEqual([]);
      } finally { cleanup(); fetch.mockRestore(); }
    });

  });

  describe('Standalone Storage actions', () => {
    const object = (key: string) => ({ key, size: 12, lastModified: '2026-12-18T12:00:00Z' });
    const action = (name: RegExp) => screen.getByRole('button', { name });

    it('REQ-STOR-015 AC6: labeled Sync now locks during fan-out and keeps the selected file available on return', async () => {
      const response = deferred<Response>();
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (input === '/api/sessions/sync' && init?.method === 'POST') return response.promise;
        throw Error('Unexpected storage request');
      });
      mockBrowseStorage.mockResolvedValue({ objects: [object('Uploads/current.txt')], prefixes: [], isTruncated: false });
      try {
        await storageStore.navigateTo('Uploads/');
        render(() => createComponent(StorageBrowser, { standalone: true }));
        fireEvent.click(action(/select/i));
        fireEvent.click(screen.getByText('current.txt'));
        const sync = action(/sync now/i);
        fireEvent.click(sync);
        expect(sync).toBeDisabled();
        expect(screen.getByText('1 selected')).toBeVisible();
        response.resolve(Response.json({ sessions: [{ sessionId: 'running', status: 'failed', error: 'Session unavailable' }], count: 1 }));
        expect(await screen.findByText(/Sync failed on 1 session: Session unavailable/)).toBeVisible();
        expect(sync).toBeEnabled();
        expect(screen.getByRole('checkbox', { name: /current\.txt/ })).toBeChecked();
        expect(action(/^Download\b/i)).toBeEnabled();
        expect(action(/^Delete\b/i)).toBeEnabled();
      } finally {
        cleanup();
        fetch.mockRestore();
        mockBrowseStorage.mockReset();
      }
    });

    it.each([403, 500])('REQ-STOR-267: a download returning HTTP %i keeps files and folders selected until explicit deselection', async status => {
      const alerts: string[] = [];
      const alert = vi.spyOn(window, 'alert').mockImplementation(message => { alerts.push(String(message)); });
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ code: status === 403 ? 'DOWNLOADS_DISABLED' : 'INTERNAL_ERROR' }, { status }),
      );
      mockBrowseStorage.mockResolvedValue({ objects: [object('Uploads/current.txt')], prefixes: ['Uploads/Old/'], isTruncated: false });
      try {
        await storageStore.navigateTo('Uploads/');
        render(() => [createComponent(StorageBrowser, { standalone: true }), createComponent(DownloadsDisabledPopup, {})]);
        const select = action(/^Select$/i);
        fireEvent.click(select);
        fireEvent.click(screen.getByText('~/Uploads/Old'));
        fireEvent.click(screen.getByText('current.txt'));
        const download = action(/^Download$/i);
        expect(download).not.toHaveAttribute('aria-disabled');
        fireEvent.click(download);
        if (status === 403) {
          expect(await screen.findByRole('alertdialog', { name: 'Downloads disabled' })).toBeVisible();
          fireEvent.click(action(/got it/i));
          expect(alerts).toEqual([]);
        } else {
          await waitFor(() => expect(alerts).toEqual([expect.stringContaining('1 of 1 downloads failed')]));
          expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        }
        expect(select).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2);
        expect(screen.getByText('2 selected')).toBeVisible();
        expect(action(/^Delete$/i)).toBeEnabled();
        expect(action(/^Download$/i)).toBeEnabled();
        fireEvent.click(select);
        expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
        expect(storageStore.selectedKeys).toEqual([]);
        expect(storageStore.selectedPrefixes).toEqual([]);
      } finally {
        cleanup();
        alert.mockRestore();
        fetch.mockRestore();
        mockBrowseStorage.mockReset();
      }
    });

    it('REQ-STOR-007/REQ-ENTERPRISE-019 AC2: a blocked footer download shows the notice; Delete removes only the chosen file and prefix', async () => {
      const client = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
      const kept = object('Uploads/keep.txt');
      const requests: { url: string; body: unknown }[] = [];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        requests.push({ url: String(input), body: init?.body && JSON.parse(String(init.body)) });
        if (input !== '/api/storage/delete' || init?.method !== 'POST') throw Error('Unexpected storage request');
        return Response.json({ deleted: ['Uploads/drop.txt'], deletedPrefixes: [{ prefix: 'Uploads/Old/', count: 2 }], errors: [] });
      });
      const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
      mockDeleteFiles.mockImplementation(client.deleteFiles);
      mockBrowseStorage.mockResolvedValueOnce({ objects: [kept, object('Uploads/drop.txt')], prefixes: ['Uploads/Old/'], isTruncated: false })
        .mockResolvedValue({ objects: [kept], prefixes: [], isTruncated: false });
      try {
        await storageStore.navigateTo('Uploads/');
        storageStore.setDownloadsDisabled(true);
        render(() => [createComponent(StorageBrowser, { standalone: true }), createComponent(DownloadsDisabledPopup, {})]);
        fireEvent.click(action(/select/i));
        fireEvent.click(screen.getByText('~/Uploads/Old'));
        fireEvent.click(screen.getByText('drop.txt'));
        expect(screen.getByText('2 selected')).toBeVisible();
        const download = action(/^Download\b/i);
        expect(download).toBeVisible();
        expect(download).toBeEnabled(); // Still tappable to explain the policy.
        expect(download).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(download);
        expect(await screen.findByRole('alertdialog', { name: 'Downloads disabled' })).toBeVisible();
        expect(requests).toEqual([]);
        fireEvent.click(action(/got it/i));
        fireEvent.click(action(/^Delete\b/i));
        expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/2 selected items.*folder contents/i));
        expect(requests).toEqual([]);
        expect(screen.getByText('2 selected')).toBeVisible();
        fireEvent.click(action(/^Delete\b/i));
        await waitFor(() => expect(screen.queryByText('drop.txt')).not.toBeInTheDocument());
        expect(await screen.findByText('keep.txt')).toBeVisible();
        expect(requests).toEqual([{ url: '/api/storage/delete', body: { keys: ['Uploads/drop.txt'], prefixes: ['Uploads/Old/'] } }]);
        expect(screen.queryByText('~/Uploads/Old')).not.toBeInTheDocument();
        await waitFor(() => expect(action(/^Select$/i)).toHaveAttribute('aria-pressed', 'false'));
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByText(/\d+ selected/i)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^(Download|Delete)\b/i })).not.toBeInTheDocument();
      } finally {
        cleanup();
        fetch.mockRestore();
        confirm.mockRestore();
        mockDeleteFiles.mockReset();
        mockBrowseStorage.mockReset();
      }
    });

    it.each(['newer', 'newer after partial failure', 'partial', 'failed'])('REQ-STOR-267 AC7: standalone Delete preserves the correct selection (%s)', async outcome => {
      const newerAfterFailure = outcome === 'newer after partial failure';
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const request = deferred<Awaited<ReturnType<typeof storageApi.deleteFiles>>>();
      mockDeleteFiles.mockReturnValueOnce(request.promise);
      const remaining = { objects: [object('Uploads/keep.txt')], prefixes: ['Uploads/Old/'], isTruncated: false };
      mockBrowseStorage.mockResolvedValue({ ...remaining, objects: [...remaining.objects, object('Uploads/drop.txt')] });
      try {
        await storageStore.navigateTo('Uploads/');
        render(() => createComponent(StorageBrowser, { standalone: true }));
        const select = action(/^Select$/i);
        fireEvent.click(select);
        fireEvent.click(screen.getByText('drop.txt'));
        if (outcome !== 'newer') {
          if (!newerAfterFailure) fireEvent.click(screen.getByText('keep.txt'));
          fireEvent.click(screen.getByText('~/Uploads/Old'));
        }
        fireEvent.click(action(/^Delete$/i));
        expect(select).toHaveAttribute('aria-pressed', 'true');
        if (outcome === 'newer' || newerAfterFailure) {
          fireEvent.click(screen.getByText('drop.txt'));
          if (newerAfterFailure) fireEvent.click(screen.getByText('~/Uploads/Old'));
          fireEvent.click(screen.getByText('keep.txt'));
        }
        if (outcome === 'failed') {
          request.reject(new Error('Delete unavailable'));
          expect(await screen.findByText('Delete unavailable')).toBeVisible();
          expect(storageStore.selectedKeys).toEqual(['Uploads/drop.txt', 'Uploads/keep.txt']);
          expect(storageStore.selectedPrefixes).toEqual(['Uploads/Old/']);
          expect(screen.getByText('3 selected')).toBeVisible();
        } else {
          mockBrowseStorage.mockResolvedValue(remaining);
          const errors = [];
          if (outcome === 'partial') errors.push({ key: 'Uploads/keep.txt', error: 'Failed' });
          if (outcome === 'partial' || newerAfterFailure) errors.push({ key: 'Uploads/Old/', error: 'Failed' });
          request.resolve({ deleted: ['Uploads/drop.txt'], errors });
          await waitFor(() => expect(screen.queryByText('drop.txt')).not.toBeInTheDocument());
          expect(await screen.findByRole('checkbox', { name: /keep\.txt/ })).toBeChecked();
          if (newerAfterFailure) expect(screen.getByText('~/Uploads/Old')).toBeVisible();
          expect(screen.getByRole('checkbox', { name: /Old/ })).toHaveProperty('checked', outcome === 'partial');
          expect(screen.getByText(outcome === 'partial' ? '2 selected' : '1 selected')).toBeVisible();
        }
        expect(select).toHaveAttribute('aria-pressed', 'true');
      } finally {
        cleanup();
        confirm.mockRestore();
        mockDeleteFiles.mockReset();
        mockBrowseStorage.mockReset();
      }
    });

    it('REQ-STOR-007/REQ-STOR-261: New folder, Upload and Refresh use the current folder; going up clears the selection', async () => {
      const files: string[] = [];
      const folders: string[] = [];
      const prompt = vi.spyOn(window, 'prompt').mockReturnValue('Reports');
      mockUploadFile.mockImplementation(async key => {
        (key.endsWith('/') ? folders : files).push(key);
        return { key };
      });
      mockBrowseStorage.mockImplementation(async prefix => ({
        objects: prefix === 'Uploads/' ? files.map(object) : [],
        prefixes: prefix === 'Uploads/' ? [...folders] : [], isTruncated: false,
      }));
      try {
        await storageStore.navigateTo('Uploads/');
        render(() => createComponent(StorageBrowser, { standalone: true }));
        fireEvent.click(action(/new folder/i));
        expect(await screen.findByText('~/Uploads/Reports')).toBeVisible();
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        const chosen = new File(['report'], 'today.txt');
        input.addEventListener('click', () => fireEvent.change(input, { target: { files: [chosen] } }), { once: true });
        fireEvent.click(action(/^Upload$/i));
        expect(await screen.findByTestId('file-today.txt')).toBeVisible();
        expect(files).toEqual(['Uploads/today.txt']);
        files.push('Uploads/remote.txt');
        fireEvent.click(action(/^Refresh$/i));
        expect(await screen.findByText('remote.txt')).toBeVisible();
        fireEvent.click(action(/select/i));
        fireEvent.click(screen.getByText('remote.txt'));
        expect(screen.getByText('1 selected')).toBeVisible();
        fireEvent.click(action(/go up/i));
        expect(await screen.findByTestId('folder-Uploads')).toBeVisible();
        expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^(Download|Delete)\b/i })).not.toBeInTheDocument();
        expect(storageStore.selectedKeys).toEqual([]);
      } finally {
        cleanup();
        prompt.mockRestore();
        mockUploadFile.mockReset();
        mockBrowseStorage.mockReset();
      }
    });
  });

  describe('browse()', () => {
    it('should call browseStorage API and set objects/prefixes/isTruncated', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/file.txt', size: 100, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: ['workspace/subdir/'],
        isTruncated: true,
        nextContinuationToken: 'token-abc',
      });

      await storageStore.browse();

      expect(mockBrowseStorage).toHaveBeenCalledWith('');
      expect(storageStore.objects).toEqual([
        { key: 'workspace/file.txt', size: 100, lastModified: '2025-01-01T00:00:00Z' },
      ]);
      expect(storageStore.prefixes).toEqual(['workspace/subdir/']);
      expect(storageStore.isTruncated).toBe(true);
      expect(storageStore.nextContinuationToken).toBe('token-abc');
    });

    it('should set loading=true before call and loading=false after', async () => {
      let resolvePromise: (value: any) => void;
      mockBrowseStorage.mockReturnValue(
        new Promise((resolve) => { resolvePromise = resolve; })
      );

      const browsePromise = storageStore.browse();
      expect(storageStore.loading).toBe(true);

      resolvePromise!({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });
      await browsePromise;

      expect(storageStore.loading).toBe(false);
    });

    it('should set error on API failure', async () => {
      mockBrowseStorage.mockRejectedValue(new Error('Network error'));

      await storageStore.browse();

      expect(storageStore.error).toBe('Network error');
      expect(storageStore.loading).toBe(false);
    });

    it('should browse a specific prefix when provided', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      await storageStore.browse('workspace/subdir/');

      expect(mockBrowseStorage).toHaveBeenCalledWith('workspace/subdir/');
    });
  });

  it('REQ-STOR-018 AC7: reuses fresh folder rows and quietly refreshes a stale return', async () => {
    const row = (name: string) => ({ key: `Notes/${name}`, size: 1, lastModified: '2026-11-20T12:00:00Z' });
    const page = (name: string) => ({ objects: [row(name)], prefixes: [], isTruncated: false });
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      mockBrowseStorage.mockResolvedValueOnce(page('old.md')).mockResolvedValueOnce(page('fresh.md'));
      await storageStore.navigateTo('Notes/');
      now.mockReturnValue(300_999);
      await storageStore.refreshListingOnReturn();
      expect(storageStore.objects).toEqual([row('old.md')]);
      now.mockReturnValue(301_000);
      const refresh = storageStore.refreshListingOnReturn();
      expect(storageStore.loading).toBe(false);
      expect(storageStore.objects).toEqual([row('old.md')]);
      await refresh;
      expect(storageStore.currentPrefix).toBe('Notes/');
      expect(storageStore.objects).toEqual([row('fresh.md')]);
    } finally { now.mockRestore(); }
  });

  it('REQ-STOR-018 AC7: keeps accumulated pages on return but manual reload replaces them', async () => {
    const first = { key: 'first.md', size: 2, lastModified: '2026-11-20T12:00:00Z' };
    const next = { ...first, key: 'next.md' };
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      mockBrowseStorage.mockResolvedValueOnce({ objects: [first], prefixes: [], isTruncated: true, nextContinuationToken: 'next' })
        .mockResolvedValueOnce({ objects: [next], prefixes: [], isTruncated: false });
      await storageStore.refreshListingOnReturn();
      await storageStore.loadMore();
      now.mockReturnValue(301_000);
      mockBrowseStorage.mockResolvedValueOnce({ objects: [], prefixes: [], isTruncated: false });
      await storageStore.refreshListingOnReturn();
      expect(storageStore.objects).toEqual([first, next]);
      await storageStore.refresh();
      expect(storageStore.objects).toEqual([]);
    } finally { now.mockRestore(); }
  });

  describe('loadMore()', () => {
    const pageOne = {
      objects: [{ key: 'Notes/a.md', size: 1, lastModified: '2026-07-14T00:00:00Z' }],
      prefixes: ['Notes/archive/'],
      isTruncated: true,
      nextContinuationToken: 'token-1',
    };
    const pageTwo = {
      objects: [
        { key: 'Notes/a.md', size: 1, lastModified: '2026-07-14T00:00:00Z' },
        { key: 'Notes/b.md', size: 2, lastModified: '2026-07-14T00:01:00Z' },
      ],
      prefixes: ['Notes/archive/', 'Notes/projects/'],
      isTruncated: false,
    };

    it('REQ-STOR-018 AC3: appends a continuation page once and deduplicates rows', async () => {
      mockBrowseStorage.mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo);

      await storageStore.browse('Notes/');
      await storageStore.loadMore();

      expect(mockBrowseStorage.mock.calls).toEqual([['Notes/'], ['Notes/', 'token-1']]);
      expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md', 'Notes/b.md']);
      expect(storageStore.prefixes).toEqual(['Notes/archive/', 'Notes/projects/']);
      expect(storageStore.isTruncated).toBe(false);
      expect(storageStore.nextContinuationToken).toBeNull();
      expect(storageStore.paginationStarted).toBe(true);
    });

    it('admits only one unresolved continuation request per browse generation', async () => {
      const pending = deferred<typeof pageTwo>();
      mockBrowseStorage.mockResolvedValueOnce(pageOne).mockReturnValueOnce(pending.promise);
      await storageStore.browse('Notes/');

      const first = storageStore.loadMore();
      const duplicate = storageStore.loadMore();
      expect(mockBrowseStorage.mock.calls).toEqual([['Notes/'], ['Notes/', 'token-1']]);

      pending.resolve(pageTwo);
      await Promise.all([first, duplicate]);
      expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md', 'Notes/b.md']);
    });

    it('does not request a continuation without truncation and a token', async () => {
      await storageStore.loadMore();
      expect(mockBrowseStorage).not.toHaveBeenCalled();

      mockBrowseStorage.mockResolvedValueOnce({
        objects: [], prefixes: [], isTruncated: true,
      });
      await storageStore.browse('Notes/');
      await storageStore.loadMore();
      expect(mockBrowseStorage).toHaveBeenCalledTimes(1);
    });

    it('does not continue while an initial or background browse is active', async () => {
      mockBrowseStorage.mockResolvedValueOnce(pageOne);
      await storageStore.browse('Notes/');

      const initialPending = deferred<typeof pageOne>();
      mockBrowseStorage.mockReturnValueOnce(initialPending.promise);
      const initialBrowse = storageStore.browse('Notes/');
      await storageStore.loadMore();
      expect(mockBrowseStorage).toHaveBeenCalledTimes(2);
      initialPending.resolve(pageOne);
      await initialBrowse;

      const backgroundPending = deferred<typeof pageOne>();
      mockBrowseStorage.mockReturnValueOnce(backgroundPending.promise);
      const backgroundBrowse = storageStore.browse('Notes/', { silent: true });
      await storageStore.loadMore();
      expect(mockBrowseStorage).toHaveBeenCalledTimes(3);
      backgroundPending.resolve(pageOne);
      await backgroundBrowse;
    });

    it('REQ-STOR-018 AC4: ignores a continuation response from an older browse generation', async () => {
      const oldPage = deferred<typeof pageTwo>();
      mockBrowseStorage
        .mockResolvedValueOnce(pageOne)
        .mockReturnValueOnce(oldPage.promise)
        .mockResolvedValueOnce({
          objects: [{ key: 'Other/current.md', size: 3, lastModified: '2026-07-14T00:02:00Z' }],
          prefixes: [],
          isTruncated: false,
        });
      await storageStore.browse('Notes/');
      const staleLoad = storageStore.loadMore();
      await storageStore.navigateTo('Other/');

      oldPage.resolve(pageTwo);
      await staleLoad;
      expect(storageStore.currentPrefix).toBe('Other/');
      expect(storageStore.objects.map((object) => object.key)).toEqual(['Other/current.md']);
      expect(storageStore.loadingMore).toBe(false);
      expect(storageStore.loadMoreError).toBeNull();
    });

    it('REQ-STOR-018 AC4: returning to the same prefix cannot let an old append settle a new one', async () => {
      const stale = deferred<typeof pageTwo>();
      const current = deferred<typeof pageTwo>();
      mockBrowseStorage.mockResolvedValueOnce(pageOne).mockReturnValueOnce(stale.promise)
        .mockResolvedValueOnce({ objects: [], prefixes: [], isTruncated: false })
        .mockResolvedValueOnce(pageOne).mockReturnValueOnce(current.promise);
      await storageStore.browse('Notes/');
      const firstAppend = storageStore.loadMore();
      await storageStore.navigateTo('Other/');
      await storageStore.navigateTo('Notes/');
      const latestAppend = storageStore.loadMore();
      stale.resolve(pageTwo);
      await firstAppend;
      expect(storageStore.objects).toEqual(pageOne.objects);
      expect(storageStore.prefixes).toEqual(pageOne.prefixes);
      expect(storageStore.loadingMore).toBe(true);
      current.resolve({ ...pageTwo, objects: [], prefixes: ['Notes/latest/'] });
      await latestAppend;
      expect(storageStore.prefixes).toEqual(['Notes/archive/', 'Notes/latest/']);
      expect(storageStore.objects).toEqual(pageOne.objects);
      expect(storageStore.loadingMore).toBe(false);
    });

    it('ignores a continuation failure after a replacement browse', async () => {
      const oldPage = deferred<typeof pageTwo>();
      mockBrowseStorage
        .mockResolvedValueOnce(pageOne)
        .mockReturnValueOnce(oldPage.promise)
        .mockResolvedValueOnce({ objects: [], prefixes: [], isTruncated: false });
      await storageStore.browse('Notes/');
      const staleLoad = storageStore.loadMore();
      await storageStore.browse('Other/');

      oldPage.reject(new Error('stale failure'));
      await staleLoad;
      expect(storageStore.loadMoreError).toBeNull();
      expect(storageStore.loadingMore).toBe(false);
    });

    it('REQ-STOR-018: preserves rows on failure and retries the same continuation', async () => {
      mockBrowseStorage
        .mockResolvedValueOnce(pageOne)
        .mockRejectedValueOnce(new Error('page two unavailable'))
        .mockResolvedValueOnce(pageTwo);
      await storageStore.browse('Notes/');
      await storageStore.loadMore();

      expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md']);
      expect(storageStore.nextContinuationToken).toBe('token-1');
      expect(storageStore.loadMoreError).toBe('page two unavailable');
      expect(storageStore.loadingMore).toBe(false);
      expect(storageStore.paginationStarted).toBe(true);

      await storageStore.loadMore();
      expect(mockBrowseStorage).toHaveBeenCalledTimes(2);
      await storageStore.retryLoadMore();
      expect(mockBrowseStorage.mock.calls[mockBrowseStorage.mock.calls.length - 1]).toEqual(['Notes/', 'token-1']);
      expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md', 'Notes/b.md']);
      expect(storageStore.loadMoreError).toBeNull();
    });

    it('resets pagination state and increments generation on a new page-one browse', async () => {
      mockBrowseStorage.mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo).mockResolvedValueOnce({
        objects: [], prefixes: [], isTruncated: false,
      });
      await storageStore.browse('Notes/');
      const firstGeneration = storageStore.browseGeneration;
      await storageStore.loadMore();
      expect(storageStore.paginationStarted).toBe(true);

      await storageStore.browse('Other/');
      expect(storageStore.browseGeneration).toBe(firstGeneration + 1);
      expect(storageStore.paginationStarted).toBe(false);
      expect(storageStore.loadingMore).toBe(false);
      expect(storageStore.loadMoreError).toBeNull();
    });
  });

  describe('navigateTo()', () => {
    it('should update currentPrefix and call browse', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      await storageStore.navigateTo('workspace/project/');

      expect(storageStore.currentPrefix).toBe('workspace/project/');
      expect(mockBrowseStorage).toHaveBeenCalledWith('workspace/project/');
    });

    it('should clear selection when navigating', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/file.txt', size: 100, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: [],
        isTruncated: false,
      });

      // First browse and select a file
      await storageStore.browse();
      storageStore.toggleSelect('workspace/file.txt');
      expect(storageStore.selectedKeys.length).toBe(1);

      // Navigate should clear selection
      await storageStore.navigateTo('workspace/other/');
      expect(storageStore.selectedKeys).toEqual([]);
      expect(storageStore.selectedPrefixes).toEqual([]);
    });
  });

  describe('navigateUp()', () => {
    it('should go from workspace/project/ to workspace/ and call browse', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      // First navigate to a deeper path
      await storageStore.navigateTo('workspace/project/');
      vi.clearAllMocks();

      await storageStore.navigateUp();

      expect(storageStore.currentPrefix).toBe('workspace/');
      expect(mockBrowseStorage).toHaveBeenCalledWith('workspace/');
    });

    it('should navigate from single-segment prefix to root', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      // Navigate to workspace/ first so navigateUp has somewhere to go
      await storageStore.navigateTo('workspace/');
      vi.clearAllMocks();
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });
      await storageStore.navigateUp();

      // Should navigate to root '' (empty prefix)
      expect(mockBrowseStorage).toHaveBeenCalledWith('');
      expect(storageStore.currentPrefix).toBe('');
    });

    it('should stay at root when already at root', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      // Navigate to root first
      await storageStore.navigateTo('');
      vi.clearAllMocks();

      // Now navigateUp from root should be a no-op
      await storageStore.navigateUp();

      expect(mockBrowseStorage).not.toHaveBeenCalled();
      expect(storageStore.currentPrefix).toBe('');
    });
  });

  describe('breadcrumbs', () => {
    it('should derive breadcrumbs from currentPrefix', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      await storageStore.navigateTo('workspace/project/src/');

      expect(storageStore.breadcrumbs).toEqual([
        'workspace/',
        'workspace/project/',
        'workspace/project/src/',
      ]);
    });

    it('should return empty breadcrumbs at root', () => {
      expect(storageStore.breadcrumbs).toEqual([]);
    });
  });

  describe('uploadFiles()', () => {
    it('should add upload items with pending status', async () => {
      mockShouldUseMultipart.mockReturnValue(false);
      mockUploadFile.mockResolvedValue({ key: 'workspace/file.txt' });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const file = new File(['hello'], 'file.txt', { type: 'text/plain' });
      const files = [{ file, relativePath: 'file.txt' }];

      await storageStore.uploadFiles(files, 'workspace/');

      // After upload completes, should have an upload item
      expect(storageStore.uploads.length).toBe(1);
      expect(storageStore.uploads[0].fileName).toBe('file.txt');
      expect(storageStore.uploads[0].status).toBe('complete');
      expect(storageStore.uploads[0].progress).toBe(100);
    });

    it('should use uploadFile API for small files (<5MB)', async () => {
      mockShouldUseMultipart.mockReturnValue(false);
      mockUploadFile.mockResolvedValue({ key: 'workspace/small.txt' });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const file = new File(['small content'], 'small.txt', { type: 'text/plain' });
      const files = [{ file, relativePath: 'small.txt' }];

      await storageStore.uploadFiles(files, 'workspace/');

      expect(mockUploadFile).toHaveBeenCalledWith('workspace/small.txt', 'base64content');
      expect(mockInitiateMultipartUpload).not.toHaveBeenCalled();
    });

    it('should use multipart upload flow for large files (>5MB)', async () => {
      mockShouldUseMultipart.mockReturnValue(true);
      // Return two parts for progress testing
      const blob1 = new Blob(['part1']);
      const blob2 = new Blob(['part2']);
      mockSplitIntoParts.mockReturnValue([blob1, blob2]);
      mockInitiateMultipartUpload.mockResolvedValue({
        uploadId: 'upload-123',
        key: 'workspace/large.bin',
      });
      mockUploadPart.mockResolvedValueOnce({ etag: 'etag-1' });
      mockUploadPart.mockResolvedValueOnce({ etag: 'etag-2' });
      mockCompleteMultipartUpload.mockResolvedValue({ key: 'workspace/large.bin' });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      // Create a >5MB file (we control the mock, so size doesn't actually matter)
      const largeContent = new ArrayBuffer(6 * 1024 * 1024);
      const file = new File([largeContent], 'large.bin');
      const files = [{ file, relativePath: 'large.bin' }];

      await storageStore.uploadFiles(files, 'workspace/');

      expect(mockInitiateMultipartUpload).toHaveBeenCalledWith('workspace/large.bin');
      expect(mockUploadPart).toHaveBeenCalledTimes(2);
      expect(mockCompleteMultipartUpload).toHaveBeenCalledWith(
        'workspace/large.bin',
        'upload-123',
        [
          { partNumber: 1, etag: 'etag-1' },
          { partNumber: 2, etag: 'etag-2' },
        ]
      );
    });

    it('should update progress for each part during multipart upload', async () => {
      mockShouldUseMultipart.mockReturnValue(true);
      const blob1 = new Blob(['part1']);
      const blob2 = new Blob(['part2']);
      mockSplitIntoParts.mockReturnValue([blob1, blob2]);
      mockInitiateMultipartUpload.mockResolvedValue({
        uploadId: 'upload-456',
        key: 'workspace/big.bin',
      });

      // Track progress during upload
      const progressValues: number[] = [];
      mockUploadPart.mockImplementation(async () => {
        // After this resolves, the store updates progress
        return { etag: `etag-${progressValues.length + 1}` };
      });
      mockCompleteMultipartUpload.mockResolvedValue({ key: 'workspace/big.bin' });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const largeContent = new ArrayBuffer(6 * 1024 * 1024);
      const file = new File([largeContent], 'big.bin');
      const files = [{ file, relativePath: 'big.bin' }];

      await storageStore.uploadFiles(files, 'workspace/');

      // Final state should be complete with 100% progress
      expect(storageStore.uploads[0].progress).toBe(100);
      expect(storageStore.uploads[0].status).toBe('complete');
    });

    function prepareMultipartFailure(fileName = 'large.bin') {
      mockShouldUseMultipart.mockReturnValue(true);
      mockSplitIntoParts.mockReturnValue([new Blob(['part'])]);
      mockInitiateMultipartUpload.mockResolvedValue({ key: `workspace/${decodeURIComponent(fileName)}`, uploadId: 'upload-held' });
      mockUploadPart.mockResolvedValue({ etag: 'abc' });
      mockBrowseStorage.mockResolvedValue({ objects: [], prefixes: [], isTruncated: false });
      const abort = vi.mocked(storageApi.abortMultipartUpload).mockReset().mockResolvedValue(undefined);
      const upload = () => storageStore.uploadFiles([{ file: new File(['part'], fileName), relativePath: fileName }], 'workspace/');
      return { abort, upload };
    }

    it.each([false, true])('REQ-STOR-008 AC6: pre-completion failure preserves refused parts=%s', async refused => {
      const { abort, upload } = prepareMultipartFailure();
      const error = new ApiError('Part failed', 409, 'Conflict');
      if (refused) error.code = 'MULTIPART_RESTART_REQUIRED';
      mockUploadPart.mockRejectedValueOnce(error);
      await upload();
      expect(storageStore.uploads[0]).toMatchObject({ status: 'error', error: 'Part failed' });
      if (refused) expect(abort).not.toHaveBeenCalled();
      else expect(abort).toHaveBeenCalledWith('workspace/large.bin', 'upload-held');
    });

    it('REQ-STOR-008 AC7: a fresh upload queue rediscovers the server-recorded recovery action', async () => {
      const identity = { key: 'Uploads/held%20file.bin', uploadId: 'held-id' };
      vi.mocked(storageApi.getMultipartRecovery).mockResolvedValueOnce(identity);
      const recover = vi.mocked(storageApi.recoverMultipartUpload).mockResolvedValueOnce(undefined);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
      try {
        render(() => createComponent(UploadQueue, {}));
        const button = await screen.findByRole('button', { name: 'Abort upload' });
        fireEvent.click(button);
        expect(recover).not.toHaveBeenCalled();
        fireEvent.click(button);
        await waitFor(() => expect(screen.getByText('aborted')).toBeInTheDocument());
        expect(recover).toHaveBeenCalledWith(identity.key, identity.uploadId);
      } finally { cleanup(); confirm.mockRestore(); }
    });

    it('REQ-STOR-008 AC7: only confirmed recovery aborts the unconfirmed upload, and failed recovery stays available', async () => {
      const { abort, upload } = prepareMultipartFailure('large%2520file.bin');
      mockCompleteMultipartUpload.mockRejectedValueOnce(new Error('Response lost'));
      const recovery = deferred<void>();
      abort.mockReturnValueOnce(recovery.promise);
      const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
      try {
        await upload();
        render(() => createComponent(UploadQueue, {}));
        const button = () => screen.getByRole('button', { name: 'Abort upload' });
        expect(screen.getByText(/completion could not be confirmed/i)).toBeInTheDocument();
        expect(abort).not.toHaveBeenCalled();
        fireEvent.click(button());
        expect(abort).not.toHaveBeenCalled();
        fireEvent.click(button());
        expect(abort).toHaveBeenCalledWith('workspace/large%2520file.bin', 'upload-held');
        expect(button()).toBeDisabled();
        recovery.reject(new Error('Recovery unavailable'));
        await waitFor(() => expect(button()).toBeEnabled());
        expect(screen.getByText('Recovery unavailable')).toBeInTheDocument();
        fireEvent.click(button());
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Abort upload' })).not.toBeInTheDocument());
        expect(screen.getByText('aborted')).toBeInTheDocument();
      } finally {
        cleanup();
        confirm.mockRestore();
      }
    });

    it('should mark upload as error on failure', async () => {
      mockShouldUseMultipart.mockReturnValue(false);
      mockUploadFile.mockRejectedValue(new Error('Upload failed'));
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const file = new File(['content'], 'fail.txt', { type: 'text/plain' });
      const files = [{ file, relativePath: 'fail.txt' }];

      await storageStore.uploadFiles(files, 'workspace/');

      expect(storageStore.uploads[0].status).toBe('error');
      expect(storageStore.uploads[0].error).toBe('Upload failed');
    });

    it('should refresh listing after all uploads', async () => {
      mockShouldUseMultipart.mockReturnValue(false);
      mockUploadFile.mockResolvedValue({ key: 'workspace/file.txt' });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const file = new File(['content'], 'file.txt', { type: 'text/plain' });
      const files = [{ file, relativePath: 'file.txt' }];

      await storageStore.uploadFiles(files, 'workspace/');

      // browse should be called to refresh listing
      expect(mockBrowseStorage).toHaveBeenCalled();
    });
  });

  describe('deleteSelected()', () => {
    beforeEach(async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/a.txt', size: 10, lastModified: '2025-01-01T00:00:00Z' },
          { key: 'workspace/b.txt', size: 20, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: [],
        isTruncated: false,
      });
      await storageStore.browse();
    });

    it('REQ-STOR-267 AC5: Delete distinguishes literal %20 from spaces in files and folders', async () => {
      const client = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
      const keys = ['Uploads/a%20b.txt', 'Uploads/a b.txt'];
      const prefixes = ['Uploads/old%20files/', 'Uploads/old files/'];
      const requests: { keys: string[]; prefixes: string[] }[] = [];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        if (input !== '/api/storage/delete' || init?.method !== 'POST') throw Error('Unexpected storage request');
        const body = JSON.parse(String(init.body)) as { keys: string[]; prefixes: string[] };
        requests.push(body);
        // The route decodes once before targeting objects and reporting failures.
        const [file, deleted] = body.keys.map(decodeURIComponent);
        const [folder, removed] = body.prefixes.map(decodeURIComponent);
        return Response.json({ deleted: [deleted], deletedPrefixes: [{ prefix: removed, count: 1 }],
          errors: [file, folder].map(key => ({ key, error: 'Failed' })) });
      });
      mockDeleteFiles.mockImplementationOnce(client.deleteFiles);
      try {
        storageStore.setSelection(keys, prefixes);
        await storageStore.deleteSelected({ standalone: true });
        expect(requests).toEqual([{
          keys: ['Uploads/a%2520b.txt', 'Uploads/a b.txt'],
          prefixes: ['Uploads/old%2520files/', 'Uploads/old files/'],
        }]);
        expect(storageStore.selectedKeys).toEqual(['Uploads/a%20b.txt']);
        expect(storageStore.selectedPrefixes).toEqual(['Uploads/old%20files/']);
      } finally { fetch.mockRestore(); }
    });

    it('should call deleteFiles API with selected keys', async () => {
      mockDeleteFiles.mockResolvedValue({ deleted: ['workspace/a.txt'], errors: [] });
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/b.txt', size: 20, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: [],
        isTruncated: false,
      });

      storageStore.toggleSelect('workspace/a.txt');
      await storageStore.deleteSelected();

      expect(mockDeleteFiles).toHaveBeenCalledWith(['workspace/a.txt'], undefined);
    });

    it('should refresh listing after successful delete', async () => {
      mockDeleteFiles.mockResolvedValue({ deleted: ['workspace/a.txt'], errors: [] });

      storageStore.toggleSelect('workspace/a.txt');
      vi.clearAllMocks();
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      await storageStore.deleteSelected();

      expect(mockBrowseStorage).toHaveBeenCalled();
    });

    it('should clear selection after delete', async () => {
      mockDeleteFiles.mockResolvedValue({ deleted: ['workspace/a.txt'], errors: [] });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      storageStore.toggleSelect('workspace/a.txt');
      await storageStore.deleteSelected();

      expect(storageStore.selectedKeys).toEqual([]);
      expect(storageStore.selectedPrefixes).toEqual([]);
    });

    it('should do nothing when no keys are selected', async () => {
      await storageStore.deleteSelected();

      expect(mockDeleteFiles).not.toHaveBeenCalled();
    });

    it('should send prefixes directly to API for server-side deletion', async () => {
      mockDeleteFiles.mockResolvedValue({ deleted: [], deletedPrefixes: [{ prefix: 'workspace/folder/', count: 5 }], errors: [] });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      storageStore.toggleSelectPrefix('workspace/folder/');
      await storageStore.deleteSelected();

      expect(mockDeleteFiles).toHaveBeenCalledWith(undefined, ['workspace/folder/']);
      expect(storageStore.selectedPrefixes).toEqual([]);
    });

    it('should send both keys and prefixes in single API call', async () => {
      mockDeleteFiles.mockResolvedValue({ deleted: ['workspace/a.txt'], deletedPrefixes: [{ prefix: 'workspace/folder/', count: 3 }], errors: [] });
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      storageStore.toggleSelect('workspace/a.txt');
      storageStore.toggleSelectPrefix('workspace/folder/');
      await storageStore.deleteSelected();

      expect(mockDeleteFiles).toHaveBeenCalledWith(['workspace/a.txt'], ['workspace/folder/']);
      expect(storageStore.selectedKeys).toEqual([]);
      expect(storageStore.selectedPrefixes).toEqual([]);
    });
  });


  describe('selection', () => {
    it('toggleSelect should add key to selectedKeys', () => {
      storageStore.toggleSelect('workspace/file.txt');

      expect(storageStore.selectedKeys).toContain('workspace/file.txt');
    });

    it('toggleSelect should remove key if already selected', () => {
      storageStore.toggleSelect('workspace/file.txt');
      storageStore.toggleSelect('workspace/file.txt');

      expect(storageStore.selectedKeys).not.toContain('workspace/file.txt');
    });

    it('toggleSelectPrefix should add/remove prefix', () => {
      storageStore.toggleSelectPrefix('workspace/folder/');
      expect(storageStore.selectedPrefixes).toContain('workspace/folder/');

      storageStore.toggleSelectPrefix('workspace/folder/');
      expect(storageStore.selectedPrefixes).not.toContain('workspace/folder/');
    });

    it('selectAll should select all objects', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/a.txt', size: 10, lastModified: '2025-01-01T00:00:00Z' },
          { key: 'workspace/b.txt', size: 20, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: ['workspace/folder/'],
        isTruncated: false,
      });
      await storageStore.browse();

      storageStore.selectAll();

      expect(storageStore.selectedKeys).toEqual(['workspace/a.txt', 'workspace/b.txt']);
      expect(storageStore.selectedPrefixes).toEqual(['workspace/folder/']);
    });

    it('clearSelection should empty selectedKeys', () => {
      storageStore.toggleSelect('workspace/file.txt');
      storageStore.clearSelection();

      expect(storageStore.selectedKeys).toEqual([]);
      expect(storageStore.selectedPrefixes).toEqual([]);
    });
  });

  describe('refresh()', () => {
    it('should call browse with current prefix', async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      await storageStore.refresh();

      expect(mockBrowseStorage).toHaveBeenCalledWith('');
    });
  });

  // ==========================================================================
  // updateStatsFromBatch
  // ==========================================================================
  describe('updateStatsFromBatch()', () => {
    it('updates stats state', () => {
      expect(storageStore.stats).toBeNull();

      updateStatsFromBatch({ totalFiles: 100, totalFolders: 20, totalSizeBytes: 5000 });

      expect(storageStore.stats).toEqual({
        totalFiles: 100,
        totalFolders: 20,
        totalSizeBytes: 5000,
      });
    });
  });

  // ==========================================================================
  // fetchStats
  // ==========================================================================
  describe('fetchStats()', () => {
    const usage = { totalFiles: 3, totalFolders: 1, totalSizeBytes: 120, bucketName: 'owner-a', maxStorageBytes: 4096 };
    const details = { ...usage, folderTotals: { 'Reports/': { count: 2, sizeBytes: 81 } } };

    it('REQ-STOR-056 AC6: coarse polling cannot supply folder totals and a changed summary invalidates them', async () => {
      mockGetStats.mockResolvedValueOnce(structuredClone(details));
      await storageStore.fetchStats();
      updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 120 });
      expect(storageStore.stats).toEqual(details);
      updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 141 });
      expect(storageStore.stats).toEqual({ ...usage, totalSizeBytes: 141 });
    });

    it('REQ-STOR-056 AC6: changed ancillary totals fence an older pending detailed response', async () => {
      const pending = deferred<typeof details>();
      mockGetStats.mockResolvedValueOnce(structuredClone(details)).mockReturnValueOnce(pending.promise);
      await storageStore.fetchStats();
      const read = storageStore.fetchStats();
      updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 141 });
      pending.resolve(structuredClone(details));
      await read;
      expect(storageStore.stats).toEqual({ ...usage, totalSizeBytes: 141 });
    });

    it('REQ-STOR-056 AC6: initial ancillary totals allow pending bucket and quota hydration', async () => {
      const pending = deferred<typeof details>();
      mockGetStats.mockReturnValueOnce(pending.promise);
      const read = storageStore.fetchStats();
      updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 120 });
      pending.resolve(structuredClone(details));
      await read;
      expect(storageStore.stats).toEqual(details);
    });

    it('REQ-STOR-056 AC3/AC6: changed totals keep initial bucket and quota hydration on one request', async () => {
      const client = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
      const response = deferred<Response>();
      const requests: string[] = [];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        requests.push(String(input));
        return response.promise;
      });
      const prior = mockGetStats.getMockImplementation();
      mockGetStats.mockImplementation(client.getStats);
      try {
        updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 120 });
        const initial = storageStore.fetchStats();
        const latest = { totalFiles: 4, totalFolders: 2, totalSizeBytes: 141 };
        updateStatsFromBatch(latest);
        const overlappingEntry = storageStore.fetchStats();
        response.resolve(Response.json(details));
        await Promise.all([initial, overlappingEntry]);
        expect(storageStore.stats).toEqual({ ...latest, bucketName: 'owner-a', maxStorageBytes: 4096 });
        expect(requests).toEqual(['/api/storage/stats']);
      } finally {
        fetch.mockRestore();
        mockGetStats.mockReset();
        if (prior) mockGetStats.mockImplementation(prior);
      }
    });

    it('REQ-STOR-056 AC6: changed totals never hydrate a known bucket with another owner’s quota', async () => {
      const pending = deferred<typeof details>();
      mockGetStats.mockResolvedValueOnce({ ...usage, bucketName: 'owner-b', maxStorageBytes: undefined })
        .mockReturnValueOnce(pending.promise);
      await storageStore.fetchStats();
      const read = storageStore.fetchStats();
      updateStatsFromBatch({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 141 });
      pending.resolve(structuredClone(details));
      await read;
      expect(storageStore.stats).toEqual({ totalFiles: 3, totalFolders: 1, totalSizeBytes: 141, bucketName: 'owner-b' });
    });

    it('REQ-STOR-056 AC6: legacy refresh removes old details even when bucket totals are identical', async () => {
      mockGetStats.mockResolvedValueOnce(structuredClone(details)).mockResolvedValueOnce({ ...usage });
      await storageStore.fetchStats();
      expect(storageStore.stats).toEqual(details);
      await storageStore.fetchStats({ fresh: true });
      expect(storageStore.stats).toEqual(usage);
    });

    it('REQ-STOR-056 AC6: a late old bucket read cannot restore its prefix map over the next owner', async () => {
      const pending = deferred<typeof details>();
      const other = { ...usage, bucketName: 'owner-b', maxStorageBytes: null };
      mockGetStats.mockResolvedValueOnce(structuredClone(details)).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ...other });
      await storageStore.fetchStats();
      const delayed = storageStore.fetchStats();
      await storageStore.fetchStats({ fresh: true });
      const beforeLateRead = storageStore.stats?.bucketName;
      pending.resolve(structuredClone(details));
      await delayed;
      expect(beforeLateRead).toBe('owner-b');
      expect(storageStore.stats).toEqual(other);
    });

    it('REQ-STOR-056 AC6: deletion invalidates details even if refresh fails and an earlier read finishes late', async () => {
      const pending = deferred<typeof details>();
      mockGetStats.mockResolvedValueOnce(structuredClone(details)).mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'));
      mockDeleteFiles.mockResolvedValueOnce({ deleted: ['Reports/a'], errors: [] });
      mockBrowseStorage.mockResolvedValueOnce({ objects: [], prefixes: ['Reports/'], isTruncated: false });
      await storageStore.fetchStats();
      const delayed = storageStore.fetchStats();
      storageStore.toggleSelect('Reports/a');
      await storageStore.deleteSelected();
      const afterDelete = { ...storageStore.stats };
      pending.resolve(structuredClone(details));
      await delayed;
      expect(afterDelete).toEqual(usage);
      expect(storageStore.stats).toEqual(usage);
      expect(storageStore.prefixes).toEqual(['Reports/']);
    });

    it('REQ-STOR-056 AC4: Refresh replaces the visible listing and folder totals without a running session', async () => {
      mockBrowseStorage.mockResolvedValueOnce({ objects: [], prefixes: ['Old/'], isTruncated: false })
        .mockResolvedValueOnce({ objects: [], prefixes: ['Reports/'], isTruncated: false });
      mockGetStats.mockResolvedValueOnce({ ...usage }).mockResolvedValueOnce(structuredClone(details));
      try {
        render(() => createComponent(StorageBrowser, {}));
        expect(await screen.findByTestId('folder-Old')).toBeVisible();
        fireEvent.click(screen.getByTitle('Refresh'));
        await waitFor(() => expect(screen.getByTestId('folder-Reports')).toHaveTextContent(/2\s*\|\s*81 B/));
        expect(screen.queryByTestId('folder-Old')).not.toBeInTheDocument();
      } finally {
        cleanup();
      }
    });

    it('REQ-STOR-056 AC5: folders stay navigable with blank metadata during a pending and then failed stats read', async () => {
      const pending = deferred<typeof details>();
      mockGetStats.mockReturnValueOnce(pending.promise);
      mockBrowseStorage.mockResolvedValueOnce({ objects: [], prefixes: ['Reports/'], isTruncated: false })
        .mockResolvedValueOnce({ objects: [], prefixes: ['Reports/Current/'], isTruncated: false })
        .mockResolvedValueOnce({ objects: [], prefixes: [], isTruncated: false });
      const read = storageStore.fetchStats();
      try {
        render(() => createComponent(StorageBrowser, {}));
        const reports = await screen.findByTestId('folder-Reports');
        expect(reports).not.toHaveTextContent(/\||\d/);
        fireEvent.click(reports);
        expect(await screen.findByTestId('folder-Current')).toBeVisible();
        pending.reject(new Error('offline'));
        await read;
        expect(storageStore.error).toBeNull();
        const current = screen.getByTestId('folder-Current');
        expect(current).not.toHaveTextContent(/\||\d/);
        fireEvent.click(current);
        expect(await screen.findByTestId('storage-empty')).toBeVisible();
        expect(storageStore.currentPrefix).toBe('Reports/Current/');
      } finally {
        pending.resolve(structuredClone(details));
        await read;
        cleanup();
      }
    });

    it('should call getStats API and set stats state', async () => {
      mockGetStats.mockResolvedValue({
        totalFiles: 42,
        totalFolders: 5,
        totalSizeBytes: 1048576,
      });

      await storageStore.fetchStats();

      expect(mockGetStats).toHaveBeenCalled();
      expect(storageStore.stats).toEqual({
        totalFiles: 42,
        totalFolders: 5,
        totalSizeBytes: 1048576,
      });
    });

    it.each(['success', 'failure'])('keeps the newest successful stats when an explicit refresh ends in %s', async (outcome) => {
      const client = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
      const old = { totalFiles: 7, totalFolders: 2, totalSizeBytes: 4096 };
      const current = { ...old, totalFiles: 8 };
      let finishRead!: (response: Response) => void;
      let reads = 0;
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        expect(String(input)).toBe('/api/storage/stats');
        if (++reads === 1) return new Promise<Response>(resolve => { finishRead = resolve; });
        return outcome === 'success' ? Response.json(current) : new Response(null, { status: 503 });
      });
      mockBrowseStorage.mockResolvedValueOnce({ objects: [], prefixes: [], isTruncated: false });
      const priorStats = mockGetStats.getMockImplementation();
      mockGetStats.mockImplementation(client.getStats);
      try {
        const initialRead = storageStore.fetchStats();
        const overlappingEntry = storageStore.fetchStats();
        expect(reads).toBe(1);
        await storageStore.refresh();
        finishRead(Response.json(old));
        await Promise.all([initialRead, overlappingEntry]);
        expect(reads).toBe(2);
        expect(storageStore.stats).toEqual(outcome === 'success' ? current : old);
      } finally {
        finishRead?.(Response.json(old));
        fetch.mockRestore();
        mockGetStats.mockReset();
        if (priorStats) mockGetStats.mockImplementation(priorStats);
      }
    });

    it('REQ-STOR-056 AC1: reads Storage on visible entry, not on an idle timer', async () => {
      const client = await vi.importActual<typeof import('../../api/storage')>('../../api/storage');
      const file = { key: 'example.txt', size: 1, lastModified: '2026-11-20T12:00:00Z' };
      const stats = details;
      const priorBrowse = mockBrowseStorage.getMockImplementation();
      const priorStats = mockGetStats.getMockImplementation();
      mockBrowseStorage.mockImplementation(client.browseStorage);
      mockGetStats.mockImplementation(client.getStats);
      const requests: string[] = [];
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const path = String(input);
        requests.push(path);
        if (path === '/api/storage/browse') return Response.json({ objects: [file], prefixes: ['Reports/'], isTruncated: false });
        if (path === '/api/storage/stats') return Response.json(stats);
        throw new Error(`Unexpected request: ${path}`);
      });
      vi.useFakeTimers();
      try {
        const [visible, setVisible] = createSignal(false);
        render(() => createComponent(StorageBrowser, { get active() { return visible(); } }));
        await vi.advanceTimersByTimeAsync(360_000);
        expect(requests).toEqual([]);
        setVisible(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(screen.getByText('example.txt')).toBeVisible();
        expect(storageStore.stats).toEqual(stats);
        expect(screen.getByTestId('folder-Reports')).toHaveTextContent(/2\s*\|\s*81 B/);
        expect([...requests].sort()).toEqual(['/api/storage/browse', '/api/storage/stats']);
        requests.length = 0;
        await vi.advanceTimersByTimeAsync(360_000);
        expect(requests).toEqual([]);
        expect(screen.getByText('example.txt')).toBeVisible();
      } finally {
        cleanup();
        fetch.mockRestore();
        mockBrowseStorage.mockReset();
        mockGetStats.mockReset();
        if (priorBrowse) mockBrowseStorage.mockImplementation(priorBrowse);
        if (priorStats) mockGetStats.mockImplementation(priorStats);
        vi.useRealTimers();
      }
    });

    it('REQ-STOR-018 AC7: a stats transport failure does not hide the current folder', async () => {
      const file = { key: 'Uploads/example.txt', size: 1, lastModified: '2026-11-20T12:00:00Z' };
      const stats = { totalFiles: 42, totalFolders: 5, totalSizeBytes: 1048576 };
      mockBrowseStorage.mockResolvedValueOnce({ objects: [file], prefixes: [], isTruncated: false });
      mockGetStats.mockResolvedValueOnce(stats).mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await storageStore.fetchStats();
      await storageStore.navigateTo('Uploads/');
      await storageStore.fetchStats();
      expect(storageStore.error).toBeNull();
      expect(storageStore.objects).toEqual([file]);
      expect(storageStore.stats).toEqual(stats);
    });

    it('should have null stats initially', () => {
      expect(storageStore.stats).toBeNull();
    });
  });

  // ==========================================================================
  // openPreview / closePreview
  // ==========================================================================
  describe('openPreview()', () => {
    it('should call getPreview API and set previewFile state', async () => {
      mockGetPreview.mockResolvedValue({
        type: 'text' as const,
        content: 'file content',
        size: 12,
        lastModified: '2025-01-01T00:00:00Z',
      });

      await storageStore.openPreview('workspace/file.txt');

      expect(mockGetPreview).toHaveBeenCalledWith('workspace/file.txt');
      expect(storageStore.previewFile).toEqual({
        key: 'workspace/file.txt',
        type: 'text',
        content: 'file content',
        size: 12,
        lastModified: '2025-01-01T00:00:00Z',
      });
    });

    it('should handle image preview', async () => {
      mockGetPreview.mockResolvedValue({
        type: 'image' as const,
        url: 'https://example.com/img.png',
        size: 204800,
        lastModified: '2025-01-01T00:00:00Z',
      });

      await storageStore.openPreview('workspace/photo.png');

      expect(storageStore.previewFile).toEqual({
        key: 'workspace/photo.png',
        type: 'image',
        url: 'https://example.com/img.png',
        size: 204800,
        lastModified: '2025-01-01T00:00:00Z',
      });
    });

    it('should handle binary preview', async () => {
      mockGetPreview.mockResolvedValue({
        type: 'binary' as const,
        size: 1048576,
        lastModified: '2025-01-01T00:00:00Z',
      });

      await storageStore.openPreview('workspace/archive.zip');

      expect(storageStore.previewFile).toEqual({
        key: 'workspace/archive.zip',
        type: 'binary',
        size: 1048576,
        lastModified: '2025-01-01T00:00:00Z',
      });
    });

    it('should set error on failure', async () => {
      mockGetPreview.mockRejectedValue(new Error('Preview failed'));

      await storageStore.openPreview('workspace/file.txt');

      expect(storageStore.error).toBe('Preview failed');
      expect(storageStore.previewFile).toBeNull();
    });
  });

  describe('closePreview()', () => {
    it('should clear previewFile', async () => {
      mockGetPreview.mockResolvedValue({
        type: 'text' as const,
        content: 'hello',
        size: 5,
        lastModified: '2025-01-01T00:00:00Z',
      });

      await storageStore.openPreview('workspace/file.txt');
      expect(storageStore.previewFile).not.toBeNull();

      storageStore.closePreview();
      expect(storageStore.previewFile).toBeNull();
    });

    it('should have null previewFile initially', () => {
      expect(storageStore.previewFile).toBeNull();
    });
  });

  // ==========================================================================
  // searchFiles (client-side filter)
  // ==========================================================================
  describe('searchFiles()', () => {
    beforeEach(async () => {
      mockBrowseStorage.mockResolvedValue({
        objects: [
          { key: 'workspace/readme.md', size: 100, lastModified: '2025-01-01T00:00:00Z' },
          { key: 'workspace/index.ts', size: 200, lastModified: '2025-01-01T00:00:00Z' },
          { key: 'workspace/app.tsx', size: 300, lastModified: '2025-01-01T00:00:00Z' },
        ],
        prefixes: ['workspace/src/', 'workspace/docs/'],
        isTruncated: false,
      });
      await storageStore.browse();
    });

    it('should filter objects by query (case-insensitive)', () => {
      const results = storageStore.searchFiles('readme');
      expect(results.objects).toEqual([
        { key: 'workspace/readme.md', size: 100, lastModified: '2025-01-01T00:00:00Z' },
      ]);
    });

    it('should filter prefixes by query', () => {
      const results = storageStore.searchFiles('src');
      expect(results.prefixes).toEqual(['workspace/src/']);
    });

    it('should return all when query is empty', () => {
      const results = storageStore.searchFiles('');
      expect(results.objects).toHaveLength(3);
      expect(results.prefixes).toHaveLength(2);
    });

    it('should match partial file names', () => {
      const results = storageStore.searchFiles('.ts');
      expect(results.objects).toHaveLength(2); // index.ts and app.tsx
    });

    it('should return empty when nothing matches', () => {
      const results = storageStore.searchFiles('nonexistent');
      expect(results.objects).toEqual([]);
      expect(results.prefixes).toEqual([]);
    });
  });

});
