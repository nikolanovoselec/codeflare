import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@solidjs/testing-library';
import { mdiFileDocumentOutline, mdiFolderOutline, mdiSync } from '@mdi/js';
import { flush, createSignal } from 'solid-js';

// Mutable state for mock store -- individual tests can override these
let mockObjects: any[] = [];
let mockPrefixes: string[] = [];
const [mockCurrentPrefix, setMockCurrentPrefix] = createSignal('');
let mockLoading = false;
let mockLoadingMore = false;
let mockLoadMoreError: string | null = null;
let mockError: string | null = null;
let mockUploads: any[] = [];
// Use the real reactive selection (including its revision) so row clicks,
// range selection and clearing drive the UI just as they do with a live listing.
const { storageStore: selection } = await vi.importActual<typeof import('../../stores/storage')>('../../stores/storage');
const [mockBreadcrumbs, setMockBreadcrumbs] = createSignal<string[]>([]);
let mockStats: any = null;
let mockPreviewFile: any = null;
let mockWorkspaceSyncEnabled = true;
let mockActiveSessionId: string | null = 'test-session';
let mockSessionSyncStatus: string | undefined;
let mockSessionMetrics: (() => Record<string, string>) | undefined;
let mockStoppedSessionIds: string[] = [];
const mockReadSyncStatus = vi.fn();
// REQ-STOR-015 AC6: Sync-now button disabled while a fan-out is in flight.
// Default false; flip per test to assert disabled-state coupling.
let mockSyncing = false;
// REQ-ENTERPRISE-019: view-only storage. When true, download controls render
// blocked and any attempt opens a notice instead of hitting the server.
let mockDownloadsDisabled = false;

const mockRefreshListingOnReturn = vi.fn();
const mockNavigateTo = vi.fn();
const mockNavigateUp = vi.fn();
const mockRefresh = vi.fn();
const mockLoadMore = vi.fn();
const mockRetryLoadMore = vi.fn();
const mockDeleteSelected = vi.fn();
const mockUploadFiles = vi.fn();
const mockSelectAll = vi.fn();
// Match the real store contract: a search query filters by case-insensitive
// substring against the object key and prefix string. Returning the full
// unfiltered state (the previous behaviour) silently passed any test that
// rendered the search bar without verifying the filtered result actually
// reached the DOM. The filter mirrors the simple `.includes` semantics of
// stores/storage.ts.searchFiles for the slice the component cares about.
const mockSearchFiles = vi.fn((q: string) => {
  const needle = q.toLowerCase();
  return {
    objects: mockObjects.filter((o: { key: string }) => o.key.toLowerCase().includes(needle)),
    prefixes: mockPrefixes.filter((p: string) => p.toLowerCase().includes(needle)),
  };
});
const mockFetchStats = vi.fn();
const mockOpenPreview = vi.fn();
const mockClosePreview = vi.fn();
const mockSyncNow = vi.fn();
const mockShowDownloadsNotice = vi.fn();
// MOCK-DRIFT RISK: The storageStore mock below replicates the public API surface
// of stores/storage.ts. If the real store adds/removes/renames methods or changes
// getter signatures, these tests will silently pass with stale behavior. When
// modifying stores/storage.ts, grep for this mock and update it in lockstep.
vi.mock('../../stores/storage', () => ({
  storageStore: {
    get objects() { return mockObjects; },
    get prefixes() { return mockPrefixes; },
    get currentPrefix() { return mockCurrentPrefix(); },
    get loading() { return mockLoading; },
    get loadingMore() { return mockLoadingMore; },
    get loadMoreError() { return mockLoadMoreError; },
    get error() { return mockError; },
    get uploads() { return mockUploads; },
    get selectedKeys() { return selection.selectedKeys; },
    get selectedPrefixes() { return selection.selectedPrefixes; },
    get selectionRevision() { return selection.selectionRevision; },
    get breadcrumbs() { return mockBreadcrumbs(); },
    get stats() { return mockStats; },
    workerName: 'codeflare',
    get previewFile() { return mockPreviewFile; },
    get syncing() { return mockSyncing; },
    get downloadsDisabled() { return mockDownloadsDisabled; },
    showDownloadsNotice: (...args: any[]) => mockShowDownloadsNotice(...args),
    refreshMultipartRecovery: vi.fn(),
    refreshListingOnReturn: () => mockRefreshListingOnReturn(),
    syncNow: (...args: any[]) => mockSyncNow(...args),
    navigateTo: (...args: any[]) => mockNavigateTo(...args),
    navigateUp: (...args: any[]) => mockNavigateUp(...args),
    refresh: (...args: any[]) => mockRefresh(...args),
    loadMore: (...args: any[]) => mockLoadMore(...args),
    retryLoadMore: (...args: any[]) => mockRetryLoadMore(...args),
    deleteSelected: (...args: any[]) => mockDeleteSelected(...args),
    toggleSelect: (key: string) => selection.toggleSelect(key),
    toggleSelectPrefix: (prefix: string) => selection.toggleSelectPrefix(prefix),
    setSelection: (keys: string[], prefixes: string[]) => selection.setSelection(keys, prefixes),
    uploadFiles: (...args: any[]) => mockUploadFiles(...args),
    selectAll: (...args: any[]) => mockSelectAll(...args),
    clearSelection: () => selection.clearSelection(),
    searchFiles: (q: string) => mockSearchFiles(q),
    fetchStats: (...args: any[]) => mockFetchStats(...args),
    openPreview: (...args: any[]) => mockOpenPreview(...args),
    closePreview: (...args: any[]) => mockClosePreview(...args),
  },
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get preferences() {
      return { workspaceSyncEnabled: mockWorkspaceSyncEnabled };
    },
    get activeSessionId() {
      return mockActiveSessionId;
    },
    get sessions() {
      if (mockSessionMetrics) return Object.keys(mockSessionMetrics()).map(id => ({ id, status: mockStoppedSessionIds.includes(id) ? 'stopped' : 'running' }));
      return mockActiveSessionId
        ? [{ id: mockActiveSessionId, status: 'running' }]
        : [];
    },
    getMetricsForSession: (id: string) => ({ syncStatus: mockSessionMetrics ? mockSessionMetrics()[id] : mockSessionSyncStatus }),
  },
}));

vi.mock('../../api/client', () => ({ getContainerSyncStatus: (...args: unknown[]) => mockReadSyncStatus(...args) }));

vi.mock('../../api/storage', () => ({
  getDownloadUrl: (key: string) => `https://mock.test/storage/download?key=${encodeURIComponent(key)}`,
  getViewUrl: (key: string) => `https://mock.test/storage/download?key=${encodeURIComponent(key)}&disposition=inline`,
}));

vi.mock('../../lib/mobile', async original => {
  // The real helper captures the viewport at module load; allow each jsdom
  // case to set its viewport before mounting the browser.
  const isMobile = () => window.innerWidth <= 640;
  const viewport = () => isMobile() ? 'mobile' : 'desktop';
  return {
    ...await original<typeof import('../../lib/mobile')>(),
    isMobile,
    getTerminalViewportClass: viewport,
    createTerminalViewportClass: () => viewport,
  };
});

const { mockExtractFilesFromDrop } = vi.hoisted(() => ({
  mockExtractFilesFromDrop: vi.fn((): Promise<any[]> => Promise.resolve([])),
}));
vi.mock('../../lib/file-upload', () => ({
  extractFilesFromDrop: mockExtractFilesFromDrop,
}));

import StorageBrowser from '../../components/StorageBrowser';
import StoragePanel from '../../components/StoragePanel';
import StatCards from '../../components/StatCards';
import { githubStore } from '../../stores/github';

describe('StorageBrowser / REQ-STOR-016 (standalone and Dashboard R2 browsing)', () => {
  const enableSelectionMode = () => {
    fireEvent.click(screen.getByTitle('Selection mode'));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockNavigateTo.mockReset();
    // Mock fetch + URL.createObjectURL/revokeObjectURL for triggerDownload
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(['test'])),
    } as unknown as Response);
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock');
    globalThis.URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    // Reset mock state to defaults
    mockObjects = [];
    mockPrefixes = [];
    setMockCurrentPrefix('');
    mockLoading = false;
    mockLoadingMore = false;
    mockLoadMoreError = null;
    mockError = null;
    mockUploads = [];
    selection.clearSelection();
    setMockBreadcrumbs([]);
    mockStats = null;
    mockPreviewFile = null;
    mockWorkspaceSyncEnabled = true;
    mockActiveSessionId = 'test-session';
    mockSessionMetrics = undefined;
    mockStoppedSessionIds = [];
    mockReadSyncStatus.mockReset().mockResolvedValue('success');
    mockDownloadsDisabled = false;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('clears Dashboard selection on disposal but retains standalone selection', async () => {
    for (const standalone of [false, true]) {
      const view = render(() => <StorageBrowser standalone={standalone} />);
      selection.setSelection(['notes.md'], ['reports/']);
      view.unmount();
      await Promise.resolve();
      expect(selection.selectedKeys).toEqual(standalone ? ['notes.md'] : []);
      expect(selection.selectedPrefixes).toEqual(standalone ? ['reports/'] : []);
    }
  });

  it('does not clear a replacement selection after Dashboard disposal', async () => {
    const view = render(() => <StorageBrowser />);
    selection.setSelection(['old.md'], []);
    view.unmount();
    selection.setSelection(['new.md'], ['reports/']);
    await Promise.resolve();
    expect(selection.selectedKeys).toEqual(['new.md']);
    expect(selection.selectedPrefixes).toEqual(['reports/']);
  });

  describe('Rendering', () => {
    it.each([true, false])('REQ-STOR-264 AC4: populated R2 with no sessions and disconnected GitHub (enabled=%s)', enabled => {
      vi.spyOn(githubStore, 'enabled', 'get').mockReturnValue(enabled);
      vi.spyOn(githubStore, 'connected', 'get').mockReturnValue(false);
      mockActiveSessionId = null;
      mockWorkspaceSyncEnabled = false;
      mockPrefixes = ['.hidden/', 'workspace/', 'Reports/'];
      mockStats = {
        bucketName: 'codeflare-reader', maxStorageBytes: 8192, totalFiles: 8, totalFolders: 3, totalSizeBytes: 4096,
        folderTotals: {
          '.hidden/': { count: 3, sizeBytes: 1024 }, 'workspace/': { count: 3, sizeBytes: 1536 },
          'Reports/': { count: 2, sizeBytes: 1536 },
        },
      };
      render(() => <><StatCards stats={mockStats} /><StorageBrowser /></>);
      expect(screen.getByTestId('stat-card-storage')).toHaveTextContent('reader');
      expect(screen.getByTestId('stat-card-files')).toHaveTextContent('8');
      expect(screen.getByTestId('stat-card-size')).toHaveTextContent('4 KB / 8 KB');
      expect(screen.getByTestId('folder-Reports')).toHaveTextContent(/2\s*\|\s*1\.5 KB/);
      expect(screen.getByTestId('folder-Vault')).not.toHaveTextContent(/\||\d/);
      expect(screen.queryByTestId('folder-.hidden')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTitle('Show Hidden Items'));
      expect(screen.getByTestId('folder-.hidden')).toHaveTextContent(/3\s*\|\s*1 KB/);
      expect(screen.queryByTestId('folder-workspace')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('folder-Reports'));
      expect(mockNavigateTo).toHaveBeenCalledWith('Reports/');
    });

    it('renders the storage browser container', () => {
      render(() => <StorageBrowser />);
      expect(screen.getByTestId('storage-browser')).toBeInTheDocument();
    });

    it('checks file list freshness when the panel returns', () => {
      render(() => <StorageBrowser />);
      expect(mockRefreshListingOnReturn).toHaveBeenCalled();
    });

    it('does not render a close button', () => {
      render(() => <StorageBrowser />);
      expect(screen.queryByText('Close')).not.toBeInTheDocument();
    });
  });

  describe('Standalone Storage', () => {
    const photo = 'Screenshot_20261218_112743_Samsung Browser.jpg';
    const note = 'openai-codex-support.txt';
    const labels = ['Sync now', 'Hidden', 'Select', 'New folder', 'Upload', 'Refresh'];

    function openUploads(width: number, onStorageEntry?: () => Promise<boolean>) {
      vi.stubGlobal('innerWidth', width);
      setMockCurrentPrefix('Uploads/');
      setMockBreadcrumbs(['Uploads/']);
      mockPrefixes = ['Uploads/Reports/'];
      mockObjects = [photo, note, '.notes.md'].map((name, i) => ({
        key: `Uploads/${name}`, size: i === 0 ? 298 * 1024 : 903, lastModified: new Date().toISOString(),
      }));
      const [open, setOpen] = createSignal(false);
      let trigger!: HTMLButtonElement;
      render(() => <>
        <button ref={trigger} type="button" onClick={() => setOpen(true)}>Storage</button>
        <StoragePanel anchorRef={trigger} isOpen={open()} onClose={() => setOpen(false)} onStorageEntry={onStorageEntry} />
      </>);
      fireEvent.click(trigger);
      return within(screen.getByRole('dialog', { name: 'Storage Browser' }));
    }

    function expectNoSelection() {
      expect(screen.queryByText(/^\d+ selected$/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(download|delete)\b/i })).not.toBeInTheDocument();
      expect(screen.queryByTitle(/^(download|delete) selected$/i)).not.toBeInTheDocument();
    }

    function selectionActions(count: number) {
      const dialog = within(screen.getByRole('dialog', { name: 'Storage Browser' }));
      const list = dialog.getByTestId('storage-drop-zone');
      const summary = dialog.getByText(`${count} selected`);
      const download = dialog.getByRole('button', { name: /^Download\b/i });
      const remove = dialog.getByRole('button', { name: /^Delete\b/i });
      // Reading order must follow the scrollable files, not the header or a row.
      for (const control of [summary, download, remove]) {
        expect(control).toBeVisible();
        expect(list).not.toContainElement(control);
        expect(list.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(summary.closest('button')).toBeNull();
      expect(summary.compareDocumentPosition(download) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(download.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(download).toHaveTextContent(/^Download$/);
      expect(remove).toHaveTextContent(/^Delete$/);
      expect(remove).toBeEnabled();
      return { download, remove };
    }

    it.each([390, 1280])('REQ-STOR-266/REQ-TERM-052: the listing shares one 90% opaque surface at %s px', width => {
      // Vitest strips CSS imports. Apply both real sheets; the browser smoke
      // measures responsive geometry, which jsdom cannot compute.
      const styles = document.createElement('style');
      styles.textContent = ['workspace-overlay', 'storage-browser', 'storage-panel'].map(name => readFileSync(`src/styles/${name}.css`, 'utf8')).join('\n');
      document.head.append(styles);
      try {
        const panel = openUploads(width);
        const dialog = screen.getByRole('dialog', { name: 'Storage Browser' });
        const surface = getComputedStyle(dialog);
        expect(surface.backgroundColor).toBe('rgba(25, 31, 35, 0.9)');
        expect(Number(surface.opacity || 1)).toBe(1);
        expect(surface.getPropertyValue('backdrop-filter') || 'none').toBe('none');
        for (let region: HTMLElement | null = panel.getByTestId('storage-drop-zone'); region && region !== dialog; region = region.parentElement) {
          const paint = getComputedStyle(region);
          expect(parseFloat(paint.borderLeftWidth) || 0).toBe(0);
          expect(parseFloat(paint.borderRightWidth) || 0).toBe(0);
          // jsdom can serialize a missing shadow with its default color.
          expect(['none', 'currentcolor none']).toContain(paint.boxShadow || 'none');
          expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(paint.backgroundColor);
        }
      } finally { styles.remove(); }
    });

    it.each([390, 820, 1280])('REQ-STOR-266/REQ-STOR-261: shows the current path and six labeled actions without a header X at %s px', width => {
      const panel = openUploads(width);
      expect(panel.getByRole('heading', { name: /^storage browser$/i })).toBeVisible();
      expect(panel.queryByRole('button', { name: /close|dismiss|^[×x]$/i })).not.toBeInTheDocument();
      const path = panel.getByRole('navigation', { name: 'Storage path' });
      const current = within(path).getByRole('button', { name: 'Uploads', current: 'location' });
      expect(current).toHaveAccessibleDescription('Uploads/');
      const up = panel.getByRole('button', { name: /go up/i });
      const list = panel.getByTestId('storage-drop-zone');
      const actions = panel.getAllByRole('button').filter(button => button !== up && !path.contains(button) && !list.contains(button));
      expect(actions.map(button => button.textContent?.trim())).toEqual(labels);
      for (const [index, button] of actions.entries()) {
        expect(button).toBeEnabled();
        expect(button).toHaveAccessibleName(new RegExp(labels[index], 'i'));
        expect(panel.getByText(labels[index])).toBeVisible();
      }
      expect(panel.queryByText('.notes.md')).not.toBeInTheDocument();
      const hidden = panel.getByRole('button', { name: /hidden/i, pressed: false });
      fireEvent.click(hidden);
      expect(hidden).toHaveAttribute('aria-pressed', 'true');
      expect(panel.getByText('.notes.md')).toBeVisible();
      fireEvent.click(panel.getByRole('button', { name: /select/i }));
      expect(panel.getByRole('checkbox', { name: /\.notes\.md/ })).toBeEnabled();
      fireEvent.click(hidden);
      expect(panel.queryByText('.notes.md')).not.toBeInTheDocument();
    });

    it.each([390, 1280])('REQ-STOR-267/REQ-STOR-265: selection adds one live footer after the files, not actions above them (%s px)', width => {
      const panel = openUploads(width);
      const select = panel.getByRole('button', { name: /select/i, pressed: false });
      expect(panel.queryByRole('checkbox')).not.toBeInTheDocument();
      expectNoSelection();
      fireEvent.click(select);
      expect(select).toHaveAttribute('aria-pressed', 'true');
      expectNoSelection();
      const file = within(panel.getByTestId(`file-${photo}`));
      const checkbox = file.getByRole('checkbox', { name: new RegExp(photo, 'i') });
      checkbox.focus();
      expect(checkbox).toHaveFocus();
      fireEvent.click(checkbox);
      expect(checkbox).toBeChecked();
      expect(selectionActions(1).download).toBeEnabled();
      fireEvent.click(panel.getByText(note));
      expect(panel.getByRole('checkbox', { name: /openai-codex-support\.txt/ })).toBeChecked();
      expect(file.getByText(photo)).toBeVisible();
      expect(file.getByText('298 KB')).toBeVisible();
      expect(file.getByText(/just now/)).toBeVisible();
      expect(selectionActions(2).download).toBeEnabled();
      expect(panel.queryByText('1 selected')).not.toBeInTheDocument();
      for (const label of labels) expect(panel.getByText(label)).toBeVisible();
      fireEvent.click(checkbox);
      expect(checkbox).not.toBeChecked();
      selectionActions(1);
      fireEvent.click(panel.getByText(note));
      expectNoSelection();
      expect(select).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(checkbox);
      fireEvent.click(select);
      expectNoSelection();
      expect(panel.queryByRole('checkbox')).not.toBeInTheDocument();
      fireEvent.click(select);
      expectNoSelection();
      expect(panel.queryByRole('checkbox', { checked: true })).not.toBeInTheDocument();
    });

    it('REQ-STOR-007/REQ-STOR-267: folder-only selection allows Delete; a mixed range downloads just its files and restores inline viewing', async () => {
      const opened = vi.fn();
      vi.stubGlobal('open', opened);
      const downloads: string[] = [];
      vi.mocked(HTMLAnchorElement.prototype.click).mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
      const panel = openUploads(390);
      fireEvent.click(panel.getByRole('button', { name: /select/i }));
      const folder = panel.getByRole('checkbox', { name: /Reports/ });
      fireEvent.click(folder);
      expect(folder).toBeChecked();
      expect(selectionActions(1).download).toBeDisabled();
      fireEvent.click(panel.getByText(note), { shiftKey: true });
      expect(panel.getAllByRole('checkbox', { checked: true })).toHaveLength(3);
      expect(opened).not.toHaveBeenCalled();
      const { download } = selectionActions(3);
      expect(download).toBeEnabled();
      fireEvent.click(download);
      await waitFor(() => expect(panel.queryAllByRole('checkbox')).toHaveLength(0));
      expect(downloads).toEqual([photo, note]);
      expect(vi.mocked(globalThis.fetch).mock.calls.map(([url]) => new URL(String(url)).searchParams.get('key')))
        .toEqual([`Uploads/${photo}`, `Uploads/${note}`]);
      expectNoSelection();
      fireEvent.click(panel.getByText(photo));
      const key = encodeURIComponent(`Uploads/${photo}`);
      expect(opened).toHaveBeenCalledWith(`https://mock.test/storage/download?key=${key}&disposition=inline`, '_blank', 'noopener,noreferrer');
      fireEvent.click(panel.getByRole('button', { name: 'Select' }));
      expect(panel.queryAllByRole('checkbox', { checked: true })).toHaveLength(0);
      expectNoSelection();
    });

    it('REQ-STOR-267 AC3: a successful in-flight download preserves a newer selection', async () => {
      let respond!: (response: Response) => void;
      const pending = new Promise<Response>(resolve => { respond = resolve; });
      vi.mocked(globalThis.fetch).mockReturnValueOnce(pending);
      const downloads: string[] = [];
      vi.mocked(HTMLAnchorElement.prototype.click).mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
      const panel = openUploads(390);
      const select = panel.getByRole('button', { name: 'Select' });
      fireEvent.click(select);
      fireEvent.click(panel.getByText(photo));
      fireEvent.click(selectionActions(1).download);
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(
        `https://mock.test/storage/download?key=${encodeURIComponent(`Uploads/${photo}`)}`, expect.anything(),
      ));

      fireEvent.click(panel.getByText(photo));
      fireEvent.click(panel.getByText(note));
      fireEvent.click(panel.getByRole('checkbox', { name: /Reports/ }));
      respond(new Response('photo'));
      await vi.waitFor(() => expect(downloads).toEqual([photo]));

      expect(select).toHaveAttribute('aria-pressed', 'true');
      expect(panel.getByRole('checkbox', { name: /Reports/ })).toBeChecked();
      expect(panel.getByRole('checkbox', { name: /openai-codex-support/ })).toBeChecked();
      expect(panel.getByRole('checkbox', { name: /Screenshot/ })).not.toBeChecked();
      expect(selectionActions(2).download).toBeEnabled();
    });

    it('REQ-ENTERPRISE-019 AC2: dismissing Storage cancels a footer download awaiting policy verification', async () => {
      let verify!: (allowed: boolean) => void;
      const policy = new Promise<boolean>(resolve => { verify = resolve; });
      const panel = openUploads(390, () => policy);
      fireEvent.click(panel.getByRole('button', { name: /select/i }));
      fireEvent.click(panel.getByText(note));
      const { download } = selectionActions(1);
      download.focus();
      expect(download).toHaveFocus();
      fireEvent.click(download);
      expect(globalThis.fetch).not.toHaveBeenCalled();
      fireEvent.keyDown(download, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Storage' })).toHaveFocus();
      verify(true);
      // Let both the entry check and its dependent download continuation settle.
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('REQ-STOR-016: standalone rows use folder and document glyphs with separate special-folder help', () => {
      mockPrefixes = ['Documentation/'];
      mockObjects = [{ key: 'Getting Started.md', size: 4915, lastModified: '2024-01-15T11:00:00Z' }];
      render(() => <StorageBrowser standalone />);
      // The displayed folder and document outlines replace the former coloured dots.
      for (const id of ['folder-Documentation', 'folder-Vault']) {
        expect(screen.getByTestId(id).querySelector('svg path')).toHaveAttribute('d', mdiFolderOutline);
      }
      const file = screen.getByTestId('file-Getting Started.md');
      expect(file.querySelector('svg path')).toHaveAttribute('d', mdiFileDocumentOutline);
      expect(file).toHaveTextContent('4.8 KB');
      const vault = within(screen.getByTestId('folder-Vault'));
      const info = vault.getByRole('button', { name: 'About Vault' });
      fireEvent.click(info);
      expect(info).toHaveAttribute('aria-expanded', 'true');
      expect(vault.getByText('/home/user/Vault')).toBeVisible();
    });
  });

  describe('Breadcrumb Navigation', () => {
    const parent = 'workspace/project-snapshots/';
    const directory = `${parent}quarterly-results/`;
    const ancestorPaths = ['workspace/', parent];

    const showLocation = (prefix: string, breadcrumbs: string[]) => {
      setMockCurrentPrefix(prefix);
      setMockBreadcrumbs(breadcrumbs);
      flush();
    };

    const openOverflowingDirectory = async (width: number, reducedMotion = false) => {
      vi.useFakeTimers();
      vi.stubGlobal('innerWidth', width);
      vi.stubGlobal('matchMedia', (query: string) => {
        const maxWidth = query.match(/max-width:\s*(\d+)px/);
        const minWidth = query.match(/min-width:\s*(\d+)px/);
        return {
          matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion
            : (maxWidth !== null && width <= Number(maxWidth[1]))
              || (minWidth !== null && width >= Number(minWidth[1])),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };
      });
      showLocation(parent, ancestorPaths);
      mockPrefixes = [directory];
      mockNavigateTo.mockImplementationOnce((prefix: string) => showLocation(prefix, [...ancestorPaths, prefix]));
      render(() => <StorageBrowser />);

      const rail = screen.getByTestId('storage-breadcrumbs');
      const scrollTo = vi.fn((options: ScrollToOptions | number) => {
        const left = typeof options === 'number' ? options : options.left ?? rail.scrollLeft;
        // Model the browser clamping horizontal offsets to the available overflow.
        rail.scrollLeft = Math.max(0, Math.min(left, rail.scrollWidth - rail.clientWidth));
      });
      const clientWidth = 240;
      const scrollWidth = 560;
      let contentWidth = clientWidth;
      Object.defineProperties(rail, {
        clientWidth: { value: clientWidth },
        scrollWidth: { get: () => contentWidth },
        scrollTo: { value: scrollTo },
      });
      await vi.advanceTimersByTimeAsync(64);
      expect(rail.scrollLeft).toBe(0);
      expect(scrollTo).not.toHaveBeenCalled();

      contentWidth = scrollWidth;
      fireEvent.click(screen.getByTestId('folder-quarterly-results'));
      await vi.advanceTimersByTimeAsync(64);
      expect(within(rail).getByText('quarterly-results')).toBeInTheDocument();
      return { rail, scrollTo, end: scrollWidth - clientWidth };
    };

    it.each([375, 768, 1280])('REQ-STOR-261: opening an overflowing directory scrolls to the end once at width %s', async width => {
      const { rail, scrollTo, end } = await openOverflowingDirectory(width);
      expect(rail.scrollLeft).toBe(end);
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));

      rail.scrollLeft = 20;
      fireEvent.click(screen.getByTitle('Show Hidden Items'));
      await vi.advanceTimersByTimeAsync(64);
      expect(rail.scrollLeft).toBe(20);
    });

    it.each([375, 768, 1280])('REQ-STOR-261: reduced motion reveals the breadcrumb end without animation at width %s', async width => {
      const { rail, scrollTo, end } = await openOverflowingDirectory(width, true);
      expect(rail.scrollLeft).toBe(end);
      expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }));
    });

    it('REQ-STOR-016: standalone navigation keeps the canonical Workspace path and raw R2 breadcrumb target', () => {
      mockNavigateTo.mockImplementation((prefix: string) => {
        mockPrefixes = prefix === 'workspace/' ? ['workspace/notes/'] : [];
        showLocation(prefix, prefix === 'workspace/' ? [prefix] : ['workspace/', prefix]);
      });
      render(() => <StorageBrowser standalone />);
      fireEvent.click(screen.getByTestId('folder-workspace'));
      const folder = screen.getByTestId('folder-notes');
      expect(folder).toHaveTextContent('~/Workspace/notes');
      fireEvent.click(folder);
      const path = within(screen.getByRole('navigation', { name: 'Storage path' }));
      expect(path.getByRole('button', { name: 'notes' })).toHaveAttribute('title', 'workspace/notes/');
      fireEvent.click(path.getByRole('button', { name: 'Workspace' }));
      expect(path.getByRole('button', { name: 'Workspace' })).toHaveAttribute('title', 'workspace/');
      expect(path.queryByText('notes')).not.toBeInTheDocument();
    });

    it('REQ-STOR-261 AC4: the toolbar shows home at root and keeps canonical segments and raw ancestor targets at depth', () => {
      mockNavigateTo.mockImplementationOnce((prefix: string) => showLocation(prefix, ['workspace/', prefix]));
      render(() => <StorageBrowser />);
      const rail = screen.getByRole('navigation', { name: 'Storage path' });
      expect(rail).toHaveTextContent('~/');
      showLocation('workspace/workspace/notes/', ['workspace/', 'workspace/workspace/', 'workspace/workspace/notes/']);
      expect(rail).toHaveTextContent('~/');
      expect(within(rail).getByRole('button', { name: 'Workspace' })).toBeVisible();
      const ancestor = within(rail).getByRole('button', { name: 'workspace' });
      ancestor.focus();
      expect(ancestor).toHaveFocus();
      fireEvent.click(ancestor);
      expect(within(rail).getByRole('button', { name: 'workspace' })).toHaveAttribute('title', 'workspace/workspace/');
      expect(within(rail).queryByText('notes')).not.toBeInTheDocument();
    });

    it('REQ-STOR-261: the current folder exposes its full path on a focusable crumb and ancestors still navigate', () => {
      showLocation(directory, [...ancestorPaths, directory]);
      mockNavigateTo.mockImplementationOnce((prefix: string) => showLocation(prefix, [prefix]));
      render(() => <StorageBrowser />);

      const breadcrumbs = within(screen.getByTestId('storage-breadcrumbs'));
      const current = breadcrumbs.getByText('quarterly-results').closest<HTMLElement>('[aria-current="location"]');
      expect(current).toHaveAttribute('title', directory);
      expect(current).toHaveAccessibleDescription(expect.stringContaining(directory));
      expect(current!.tabIndex).toBeGreaterThanOrEqual(0);
      current!.focus();
      expect(current).toHaveFocus();

      fireEvent.click(breadcrumbs.getByText('Workspace'));
      expect(mockNavigateTo).toHaveBeenCalledWith('workspace/');
      expect(breadcrumbs.queryByText('quarterly-results')).not.toBeInTheDocument();
    });
  });

  describe('Folders', () => {
    it('renders folders from storageStore.prefixes', () => {
      mockPrefixes = ['workspace/src/', 'workspace/docs/'];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('folder-src')).toBeInTheDocument();
      expect(screen.getByTestId('folder-docs')).toBeInTheDocument();
    });

    it('displays folder names correctly', () => {
      mockPrefixes = ['workspace/src/'];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('folder-src')).toHaveTextContent('src');
    });

    it('clicking a folder calls storageStore.navigateTo', () => {
      mockPrefixes = ['workspace/src/'];
      render(() => <StorageBrowser />);

      fireEvent.click(screen.getByTestId('folder-src'));
      expect(mockNavigateTo).toHaveBeenCalledWith('workspace/src/');
    });

    it('folder checkbox toggles selection via storageStore.toggleSelectPrefix', () => {
      mockPrefixes = ['workspace/src/'];
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const checkbox = screen.getByTestId('folder-src').querySelector('input[type="checkbox"]');
      expect(checkbox).toBeInTheDocument();

      fireEvent.click(checkbox!);
      expect(checkbox).toBeChecked();
      expect(selection.selectedPrefixes).toEqual(['workspace/src/']);
    });
  });

  describe('Files with type icons', () => {
    it('renders files from storageStore.objects', () => {
      mockObjects = [
        { key: 'workspace/readme.md', size: 1024, lastModified: '2024-01-15T10:00:00Z' },
        { key: 'workspace/index.ts', size: 2048, lastModified: '2024-01-15T11:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('file-readme.md')).toBeInTheDocument();
      expect(screen.getByTestId('file-index.ts')).toBeInTheDocument();
    });

    it('displays formatted file size', () => {
      mockObjects = [
        { key: 'workspace/small.txt', size: 512, lastModified: '2024-01-15T10:00:00Z' },
        { key: 'workspace/medium.txt', size: 1536, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('file-small.txt')).toHaveTextContent('512 B');
      expect(screen.getByTestId('file-medium.txt')).toHaveTextContent('1.5 KB');
    });

    it('file checkbox toggles selection via storageStore.toggleSelect', () => {
      mockObjects = [
        { key: 'workspace/test.txt', size: 100, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const checkbox = screen.getByTestId('file-test.txt').querySelector('input[type="checkbox"]');
      expect(checkbox).toBeInTheDocument();

      fireEvent.click(checkbox!);
      expect(checkbox).toBeChecked();
      expect(selection.selectedKeys).toEqual(['workspace/test.txt']);
    });

    it('shift-click selects a range across folders and files', () => {
      mockPrefixes = ['workspace/a/', 'workspace/b/'];
      mockObjects = [
        { key: 'workspace/file1.txt', size: 10, lastModified: '2024-01-15T10:00:00Z' },
        { key: 'workspace/file2.txt', size: 20, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const folderCheckbox = screen.getByTestId('folder-a').querySelector('input[type="checkbox"]');
      const fileCheckbox = screen.getByTestId('file-file2.txt').querySelector('input[type="checkbox"]');

      fireEvent.click(folderCheckbox!);
      fireEvent.click(fileCheckbox!, { shiftKey: true });

      expect(selection.selectedKeys).toEqual(['workspace/file1.txt', 'workspace/file2.txt']);
      expect(selection.selectedPrefixes).toEqual(['workspace/a/', 'workspace/b/']);
    });
  });

  // SEARCH UI DISABLED 2026-05-18 (REQ-STOR-015 D1): the storage-search-toggle
  // button was removed to free the toolbar slot for the Sync-now button.
  // storageStore.searchFiles() and the filter chain remain intact in the
  // real store; coverage for that helper belongs in a stores/storage unit
  // test, not in this component test where the store is fully mocked.
  // If the toggle is restored, re-add toggle-click / input-focus / typed-
  // input tests here that exercise the real component path.
  describe('Search (toolbar toggle removed)', () => {
    it('search toggle button is not in the toolbar', () => {
      render(() => <StorageBrowser />);
      expect(screen.queryByTestId('storage-search-toggle')).toBeNull();
    });
  });

  describe('Hidden items toggle', () => {
    it('hides hidden folders and files by default', () => {
      mockPrefixes = ['workspace/', 'workspace/.claude/'];
      mockObjects = [
        { key: 'workspace/.env', size: 42, lastModified: '2024-01-15T10:00:00Z' },
        { key: 'workspace/readme.md', size: 100, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('folder-workspace')).toBeInTheDocument();
      expect(screen.queryByTestId('folder-.claude')).not.toBeInTheDocument();
      expect(screen.queryByTestId('file-.env')).not.toBeInTheDocument();
      expect(screen.getByTestId('file-readme.md')).toBeInTheDocument();
    });

    it('shows hidden folders and files when "Show Hidden Items" is activated', () => {
      mockPrefixes = ['workspace/', 'workspace/.claude/'];
      mockObjects = [
        { key: 'workspace/.env', size: 42, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      fireEvent.click(screen.getByTestId('storage-hidden-toggle'));

      expect(screen.getByTestId('folder-.claude')).toBeInTheDocument();
      expect(screen.getByTestId('file-.env')).toBeInTheDocument();
    });
  });

  describe('Workspace sync preference', () => {
    it('hides workspace folder and files when workspace sync is disabled', () => {
      mockWorkspaceSyncEnabled = false;
      mockPrefixes = ['workspace/', 'docs/'];
      mockObjects = [
        { key: 'workspace/readme.md', size: 100, lastModified: '2024-01-15T10:00:00Z' },
        { key: 'docs/guide.md', size: 80, lastModified: '2024-01-15T10:00:00Z' },
      ];

      render(() => <StorageBrowser />);

      expect(screen.queryByTestId('folder-workspace')).not.toBeInTheDocument();
      expect(screen.queryByTestId('file-readme.md')).not.toBeInTheDocument();
      expect(screen.getByTestId('folder-docs')).toBeInTheDocument();
      expect(screen.getByTestId('file-guide.md')).toBeInTheDocument();
    });

    it('navigates back to root when current prefix is workspace and sync is disabled', () => {
      mockWorkspaceSyncEnabled = false;
      setMockCurrentPrefix('workspace/');

      render(() => <StorageBrowser />);

      expect(mockNavigateTo).toHaveBeenCalledWith('');
    });
  });

  describe('Workspace folder display', () => {
    it('displays "Workspace" with capital W for workspace folder', () => {
      mockPrefixes = ['workspace/', 'docs/'];
      render(() => <StorageBrowser />);

      const workspaceFolder = screen.getByTestId('folder-workspace');
      expect(workspaceFolder).toHaveTextContent(/^~\/Workspace$/);
    });

    it('shows container sync icon next to Workspace folder', () => {
      mockPrefixes = ['workspace/', 'docs/'];
      render(() => <StorageBrowser />);

      const workspaceFolder = screen.getByTestId('folder-workspace');
      const syncIcon = workspaceFolder.querySelector('[data-testid="special-folder-icon-workspace"]');
      expect(syncIcon).toBeInTheDocument();
    });

    it('does not show container sync icon for non-special folders', () => {
      mockPrefixes = ['docs/'];
      render(() => <StorageBrowser />);

      const docsFolder = screen.getByTestId('folder-docs');
      // No `special-folder-icon-*` should be attached to an ordinary folder.
      const anySpecialIcon = docsFolder.querySelector('[data-testid^="special-folder-icon-"]');
      expect(anySpecialIcon).not.toBeInTheDocument();
    });

    it('shows tooltip text plus container path when workspace icon is clicked', () => {
      mockPrefixes = ['workspace/'];
      render(() => <StorageBrowser />);

      const workspaceFolder = screen.getByTestId('folder-workspace');
      const syncIcon = workspaceFolder.querySelector('[data-testid="special-folder-icon-workspace"]') as HTMLElement;
      expect(syncIcon).toBeInTheDocument();

      // Click the icon to toggle tooltip
      fireEvent.click(syncIcon!);

      // Tooltip body should contain the workspace description and the
      // in-container path the user expects to find their files at.
      const tooltip = workspaceFolder.querySelector(
        '[data-testid="special-folder-tooltip-workspace"]',
      );
      expect(tooltip).toBeInTheDocument();
      // In-container path must live in the dedicated path subspan, not
      // anywhere in the tooltip text, so a regression that drops the
      // path line still fails the assertion.
      const pathLine = tooltip?.querySelector('.workspace-sync-tooltip-path');
      expect(pathLine).toBeInTheDocument();
      expect(pathLine?.textContent).toContain('/home/user/Workspace');
    });

    it('renders Vault, Uploads, Temporary at storage root even when R2 is empty', () => {
      mockPrefixes = [];
      mockObjects = [];
      render(() => <StorageBrowser />);

      // Three always-on special folders the entrypoint auto-creates and
      // bisyncs. They must appear in the storage panel before any user
      // content has landed under them.
      expect(screen.getByTestId('folder-Vault')).toBeInTheDocument();
      expect(screen.getByTestId('folder-Uploads')).toBeInTheDocument();
      expect(screen.getByTestId('folder-Temporary')).toBeInTheDocument();
    });

    it('shows container path in Vault tooltip', () => {
      mockPrefixes = [];
      render(() => <StorageBrowser />);

      const vaultFolder = screen.getByTestId('folder-Vault');
      const icon = vaultFolder.querySelector('[data-testid="special-folder-icon-vault"]') as HTMLElement;
      fireEvent.click(icon);
      const tooltip = vaultFolder.querySelector('[data-testid="special-folder-tooltip-vault"]');
      const pathLine = tooltip?.querySelector('.workspace-sync-tooltip-path');
      expect(pathLine).toBeInTheDocument();
      expect(pathLine?.textContent).toContain('/home/user/Vault');
    });

    it.each([
      {
        folder: 'Uploads',
        id: 'uploads',
        path: '/home/user/Uploads',
        purpose: 'Drag-zone for files you want to keep across sessions. Anything dropped here is available inside the container and on every device.',
      },
      {
        folder: 'Temporary',
        id: 'temporary',
        path: '/home/user/Temporary',
        purpose: 'Scratch space. Files here persist across sessions via R2 sync, but treat the folder as transient: prune freely.',
      },
    ])('REQ-VAULT-001 AC6: $folder tooltip renders its container path and purpose', ({ folder, id, path, purpose }) => {
      render(() => <StorageBrowser />);
      const row = screen.getByTestId(`folder-${folder}`);
      expect(screen.queryByTestId(`special-folder-tooltip-${id}`)).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId(`special-folder-icon-${id}`));

      const tooltip = screen.getByTestId(`special-folder-tooltip-${id}`);
      expect(row).toContainElement(tooltip);
      expect(tooltip).toBeVisible();
      // Intentional user-copy contract: both the path and the purpose must be
      // rendered, rather than merely present in the special-folder registry.
      expect(tooltip).toHaveTextContent(path);
      expect(tooltip).toHaveTextContent(purpose);
    });

    it('opening a second tooltip closes the first (single-open behaviour)', () => {
      mockPrefixes = ['workspace/'];
      render(() => <StorageBrowser />);

      const workspaceFolder = screen.getByTestId('folder-workspace');
      const workspaceIcon = workspaceFolder.querySelector('[data-testid="special-folder-icon-workspace"]') as HTMLElement;
      fireEvent.click(workspaceIcon);
      expect(
        workspaceFolder.querySelector('[data-testid="special-folder-tooltip-workspace"]'),
      ).toBeInTheDocument();

      const uploadsFolder = screen.getByTestId('folder-Uploads');
      const uploadsIcon = uploadsFolder.querySelector('[data-testid="special-folder-icon-uploads"]') as HTMLElement;
      fireEvent.click(uploadsIcon);

      // Uploads tooltip is now open; workspace tooltip must be closed.
      expect(
        uploadsFolder.querySelector('[data-testid="special-folder-tooltip-uploads"]'),
      ).toBeInTheDocument();
      expect(
        workspaceFolder.querySelector('[data-testid="special-folder-tooltip-workspace"]'),
      ).not.toBeInTheDocument();
    });
  });

  describe('File click opens the file in a new browser tab', () => {
    it('clicking a file name opens the inline view URL in a new tab, not an in-app preview', () => {
      const open = vi.fn();
      vi.stubGlobal('open', open);
      mockObjects = [
        { key: 'workspace/readme.md', size: 1024, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      const fileName = screen.getByTestId('file-readme.md').querySelector('.storage-item-name');
      fireEvent.click(fileName!);

      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toContain('disposition=inline');
      expect(open.mock.calls[0][0]).toContain('readme.md');
      expect(open.mock.calls[0][1]).toBe('_blank');
      // The row click views the file; it does not open the in-app preview.
      expect(mockOpenPreview).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });
  });

  describe('File drag support', () => {
    it('file rows have draggable="true"', () => {
      mockObjects = [
        { key: 'workspace/readme.md', size: 1024, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      const fileRow = screen.getByTestId('file-readme.md');
      expect(fileRow.getAttribute('draggable')).toBe('true');
    });

    it('dragStart sets R2 key in dataTransfer', () => {
      mockObjects = [
        { key: 'workspace/readme.md', size: 1024, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);

      const fileRow = screen.getByTestId('file-readme.md');
      const setDataMock = vi.fn();
      fireEvent.dragStart(fileRow, {
        dataTransfer: { setData: setDataMock },
      });

      expect(setDataMock).toHaveBeenCalledWith('application/x-r2-key', 'workspace/readme.md');
    });
  });

  describe('Action Buttons', () => {
    it('clicking Up button calls storageStore.navigateUp', () => {
      setMockCurrentPrefix('workspace/src/');
      render(() => <StorageBrowser />);

      const upBtn = screen.getByTitle('Go up');
      fireEvent.click(upBtn);
      expect(mockNavigateUp).toHaveBeenCalledTimes(1);
    });

    it('shows Delete button when keys are selected', () => {
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const deleteBtn = screen.getByTitle('Delete selected');
      expect(deleteBtn).toBeInTheDocument();
    });

    it('shows Delete button when prefixes are selected', () => {
      selection.setSelection([], ['workspace/src/']);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const deleteBtn = screen.getByTitle('Delete selected');
      expect(deleteBtn).toBeInTheDocument();
    });

    it('clicking Delete button calls storageStore.deleteSelected', () => {
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const deleteBtn = screen.getByTitle('Delete selected');
      fireEvent.click(deleteBtn);
      expect(mockDeleteSelected).toHaveBeenCalledTimes(1);
    });

    it('hides Delete button when no keys selected', () => {
      render(() => <StorageBrowser />);

      expect(screen.queryByTitle('Delete selected')).not.toBeInTheDocument();
    });
  });

  describe('Continuation pagination', () => {
    it('renders the loading footer structurally while a continuation is active', () => {
      mockLoadingMore = true;
      render(() => <StorageBrowser />);
      expect(screen.getByTestId('storage-loading-more')).toBeInTheDocument();
    });

    it('delegates continuation error retry to the store', () => {
      mockLoadMoreError = 'page unavailable';
      render(() => <StorageBrowser />);
      const footer = screen.getByTestId('storage-load-more-error');
      const retry = footer.querySelector('button');
      expect(retry).toBeTruthy();
      fireEvent.click(retry!);
      expect(mockRetryLoadMore).toHaveBeenCalledTimes(1);
    });

  });

  describe('Loading State', () => {
    it('shows a loading indicator when loading', () => {
      mockLoading = true;
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('storage-loading')).toBeInTheDocument();
      expect(screen.getByText('Loading files...')).toBeInTheDocument();
    });

    it('hides content when loading', () => {
      mockLoading = true;
      render(() => <StorageBrowser />);

      expect(screen.queryByTestId('storage-drop-zone')).not.toBeInTheDocument();
    });
  });

  describe('Error State', () => {
    it('shows error message when error exists', () => {
      mockError = 'Failed to load files';
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('storage-error')).toBeInTheDocument();
      expect(screen.getByText('Failed to load files')).toBeInTheDocument();
    });

    it.each([false, true])('shows retry button in error state (standalone: %s)', standalone => {
      mockError = 'Network error';
      render(() => <StorageBrowser standalone={standalone} />);

      const retryBtn = screen.getByText('Retry');
      expect(retryBtn).toBeInTheDocument();

      fireEvent.click(retryBtn);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
    });
  });

  describe('Empty State', () => {
    it('shows empty message when no folders or files inside a sub-prefix', () => {
      // At the storage root the always-on special folders
      // (Vault/Uploads/Temporary) are injected into the listing even
      // when R2 has nothing under them, so the panel is intentionally
      // never empty at root after this change. The empty-state
      // placeholder still has to fire one level down - pick a deep
      // prefix that the special-folders injection ignores.
      mockPrefixes = [];
      mockObjects = [];
      mockWorkspaceSyncEnabled = false;
      setMockCurrentPrefix('some-folder/');
      mockStats = { totalFiles: 9, totalFolders: 3, totalSizeBytes: 2048, bucketName: 'codeflare-reader' };
      render(() => <><StatCards stats={mockStats} /><StorageBrowser /></>);

      expect(screen.getByTestId('stat-card-files')).toHaveTextContent('9');
      expect(screen.getByTestId('stat-card-size')).toHaveTextContent('2 KB');

      expect(screen.getByTestId('storage-empty')).toBeInTheDocument();
      expect(screen.getByText(/No files found/)).toBeInTheDocument();
    });

    it('does NOT show the empty placeholder at root because special folders inject', () => {
      // Reverse of the above: confirm the root contract. If a future
      // change reintroduces an empty root, this test will catch it.
      mockPrefixes = [];
      mockObjects = [];
      mockWorkspaceSyncEnabled = false;
      setMockCurrentPrefix('');
      render(() => <StorageBrowser />);

      expect(screen.queryByTestId('storage-empty')).not.toBeInTheDocument();
      // The three always-on prefixes are visible.
      expect(screen.getByTestId('folder-Vault')).toBeInTheDocument();
      expect(screen.getByTestId('folder-Uploads')).toBeInTheDocument();
      expect(screen.getByTestId('folder-Temporary')).toBeInTheDocument();
    });
  });

  describe('Drop Zone', () => {
    it('renders the drop zone', () => {
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('storage-drop-zone')).toBeInTheDocument();
    });

    it('handles dragOver event', () => {
      render(() => <StorageBrowser />);

      const dropZone = screen.getByTestId('storage-drop-zone');
      fireEvent.dragOver(dropZone);

      expect(dropZone.classList.contains('storage-drop-zone--active')).toBe(true);
    });

    it('handles dragLeave event', () => {
      render(() => <StorageBrowser />);

      const dropZone = screen.getByTestId('storage-drop-zone');
      fireEvent.dragOver(dropZone);
      expect(dropZone.classList.contains('storage-drop-zone--active')).toBe(true);

      fireEvent.dragLeave(dropZone);
      expect(dropZone.classList.contains('storage-drop-zone--active')).toBe(false);
    });

    it('handles drop event and calls extractFilesFromDrop', async () => {
      const mockFiles = [{ file: new File(['test'], 'test.txt'), relativePath: 'test.txt' }];
      mockExtractFilesFromDrop.mockResolvedValueOnce(mockFiles);

      render(() => <StorageBrowser />);

      const dropZone = screen.getByTestId('storage-drop-zone');

      const dataTransfer = { items: [], files: [] };
      fireEvent.drop(dropZone, { dataTransfer });

      expect(mockExtractFilesFromDrop).toHaveBeenCalled();
    });
  });

  describe('Refresh button', () => {
    it('renders refresh button with correct data-testid', () => {
      render(() => <StorageBrowser />);
      expect(screen.getByTestId('storage-sync-btn')).toBeInTheDocument();
    });

    it('should use mdiSync icon for refresh button', () => {
      render(() => <StorageBrowser />);
      const syncBtn = screen.getByTestId('storage-sync-btn');
      const svgPath = syncBtn.querySelector('svg path');
      expect(svgPath).toBeInTheDocument();
      expect(svgPath?.getAttribute('d')).toBe(mdiSync);
    });
  });

  describe('Up button visibility', () => {
    it('shows up button when in a subfolder', () => {
      setMockCurrentPrefix('workspace/src/');
      render(() => <StorageBrowser />);
      expect(screen.getByTestId('storage-up-btn')).toBeInTheDocument();
    });

    it('hides up button at root', () => {
      setMockCurrentPrefix('');
      render(() => <StorageBrowser />);
      expect(screen.queryByTestId('storage-up-btn')).not.toBeInTheDocument();
    });
  });

  describe('Toolbar separators', () => {
    it('renders toolbar separators', () => {
      render(() => <StorageBrowser />);
      const browser = screen.getByTestId('storage-browser');
      const separators = browser.querySelectorAll('.storage-toolbar-separator');
      expect(separators.length).toBeGreaterThan(0);
    });
  });

  describe('Selection Mode Click Interception', () => {
    it('clicking folder row in select mode toggles selection instead of navigating', () => {
      mockPrefixes = ['workspace/src/'];
      render(() => <StorageBrowser />);
      enableSelectionMode();

      // Click the folder ROW (not the checkbox)
      fireEvent.click(screen.getByTestId('folder-src'));

      // Should toggle selection, NOT navigate
      expect(selection.selectedPrefixes).toEqual(['workspace/src/']);
      expect(mockNavigateTo).not.toHaveBeenCalled();
    });

    it('clicking file row in select mode toggles selection instead of downloading', () => {
      mockObjects = [
        { key: 'workspace/readme.md', size: 100, lastModified: '2024-01-15T10:00:00Z' },
      ];
      render(() => <StorageBrowser />);
      enableSelectionMode();

      // Click the file name (which normally triggers download)
      const fileName = screen.getByTestId('file-readme.md').querySelector('.storage-item-name');
      fireEvent.click(fileName!);

      // Should toggle selection, NOT download
      expect(selection.selectedKeys).toEqual(['workspace/readme.md']);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('clicking folder row without select mode still navigates normally', () => {
      mockPrefixes = ['workspace/src/'];
      render(() => <StorageBrowser />);

      fireEvent.click(screen.getByTestId('folder-src'));

      expect(mockNavigateTo).toHaveBeenCalledWith('workspace/src/');
      expect(selection.selectedPrefixes).toEqual([]);
    });

    it('deactivates select mode after delete action', () => {
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const deleteBtn = screen.getByTitle('Delete selected');
      fireEvent.click(deleteBtn);

      // Selection mode should be deactivated - checkbox should disappear
      // The select mode button should no longer be active
      const selectBtn = screen.getByTitle('Selection mode');
      expect(selectBtn.classList.contains('storage-icon-btn--active')).toBe(false);
    });

    it('deactivates select mode after download action', async () => {
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const downloadBtn = screen.getByTitle('Download selected');
      fireEvent.click(downloadBtn);

      await waitFor(() => {
        const selectBtn = screen.getByTitle('Selection mode');
        expect(selectBtn.classList.contains('storage-icon-btn--active')).toBe(false);
      });
    });
  });

  describe('REQ-ENTERPRISE-019: view-only storage download guard', () => {
    it('renders the download control blocked (visible, not the disabled attribute) when downloads are disabled', () => {
      mockDownloadsDisabled = true;
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const btn = screen.getByTestId('storage-download-selected');
      expect(btn).toBeInTheDocument();
      expect(btn.classList.contains('storage-action-btn--blocked')).toBe(true);
      // Must stay clickable (not the `disabled` attribute) so the tap handler can
      // raise the notice on touch devices, where a tooltip would never show.
      expect((btn as HTMLButtonElement).disabled).toBe(false);
    });

    it('clicking the blocked download control opens the notice and never hits the server (no 403, no console error)', () => {
      mockDownloadsDisabled = true;
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      fireEvent.click(screen.getByTestId('storage-download-selected'));

      expect(mockShowDownloadsNotice).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    // REQ-ENTERPRISE-019 AC2 baseline: with downloads enabled the control is not
    // blocked and behaves exactly as before — clicking it performs the download.
    it('with downloads enabled, the download control is not blocked and clicking it triggers the download', async () => {
      mockDownloadsDisabled = false;
      selection.setSelection(['workspace/test.txt'], []);
      render(() => <StorageBrowser />);
      enableSelectionMode();

      const btn = screen.getByTestId('storage-download-selected');
      expect(btn.classList.contains('storage-action-btn--blocked')).toBe(false);

      fireEvent.click(btn);

      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
      expect(mockShowDownloadsNotice).not.toHaveBeenCalled();
    });
  });

  describe('Upload Queue', () => {
    it('shows upload queue when uploads exist', () => {
      mockUploads = [
        { id: 'upload-1', fileName: 'test.txt', relativePath: 'test.txt', progress: 50, status: 'uploading' },
      ];
      render(() => <StorageBrowser />);

      expect(screen.getByTestId('storage-upload-queue')).toBeInTheDocument();
      expect(screen.getByText('test.txt')).toBeInTheDocument();
    });

    it('hides upload queue when no uploads', () => {
      mockUploads = [];
      render(() => <StorageBrowser />);

      expect(screen.queryByTestId('storage-upload-queue')).not.toBeInTheDocument();
    });
  });

  describe('Sync-now fan-out button (REQ-STOR-015 AC6)', () => {
    beforeEach(() => {
      mockSyncing = false;
      mockSessionSyncStatus = undefined;
      mockSyncNow.mockReset();
    });

    it('renders the fan-out button with the storage-sync-now-btn testid', () => {
      render(() => <StorageBrowser />);
      expect(screen.getByTestId('storage-sync-now-btn')).toBeInTheDocument();
    });

    it('is enabled and clickable when no fan-out is in flight', () => {
      mockSyncing = false;
      render(() => <StorageBrowser />);
      const btn = screen.getByTestId('storage-sync-now-btn');
      expect(btn).not.toBeDisabled();
      fireEvent.click(btn);
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it('is disabled while storageStore.syncing is true', () => {
      mockSyncing = true;
      render(() => <StorageBrowser />);
      const btn = screen.getByTestId('storage-sync-now-btn');
      expect(btn).toBeDisabled();
    });

    it('REQ-STOR-015 AC6: stays disabled after the first session settles and enables only after the last', async () => {
      vi.useFakeTimers();
      mockSessionMetrics = () => ({ first: 'success', last: 'success' });
      const live: Record<string, string> = { first: 'syncing', last: 'syncing' };
      mockReadSyncStatus.mockImplementation(async (id: string) => live[id]);
      render(() => <StorageBrowser />);
      const button = screen.getByTestId('storage-sync-now-btn');
      await vi.advanceTimersByTimeAsync(0);
      expect(button).toBeDisabled();
      live.first = 'success';
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeDisabled();
      live.last = 'failed';
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeEnabled();
    });

    it('REQ-STOR-015 AC6: a stopped session with stale syncing does not block a manual sync', async () => {
      vi.useFakeTimers();
      mockSessionMetrics = () => ({ stopped: 'syncing', running: 'success' });
      mockStoppedSessionIds = ['stopped'];
      mockReadSyncStatus.mockImplementation(async (id: string) => id === 'stopped' ? 'syncing' : 'success');
      render(() => <StorageBrowser />);
      await vi.advanceTimersByTimeAsync(0);
      const button = screen.getByTestId('storage-sync-now-btn');
      expect(button).toBeEnabled();
      await fireEvent.click(button);
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it.each(['success', 'failed', 'timeout'])('REQ-STOR-015 AC6: detects live sync despite idle metrics and unlocks on %s after an unavailable read', async (outcome) => {
      vi.useFakeTimers();
      mockSessionMetrics = () => ({ running: 'success' });
      mockReadSyncStatus.mockResolvedValueOnce('success').mockResolvedValueOnce('syncing')
        .mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce('pending').mockResolvedValue(outcome);
      render(() => <StorageBrowser />);
      const button = screen.getByTestId('storage-sync-now-btn');
      await vi.advanceTimersByTimeAsync(0);
      expect(button).toBeEnabled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeDisabled();
      button.click();
      expect(mockSyncNow).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeDisabled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeDisabled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeEnabled();
      await fireEvent.click(button);
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it('REQ-STOR-015 AC6: releases a confirmed sync lock when its workload stops', async () => {
      vi.useFakeTimers();
      const [metrics, setMetrics] = createSignal<Record<string, string>>({ running: 'syncing' });
      mockSessionMetrics = metrics;
      mockReadSyncStatus.mockResolvedValue('syncing');
      render(() => <StorageBrowser />);
      await vi.advanceTimersByTimeAsync(0);
      const button = screen.getByTestId('storage-sync-now-btn');
      expect(button).toBeDisabled();
      mockStoppedSessionIds = ['running'];
      flush(() => setMetrics({ running: 'syncing' }));
      expect(button).toBeEnabled();
      button.click();
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it('REQ-STOR-015 AC6: reopening Storage does not lock on a settled historical sync sample', async () => {
      vi.useFakeTimers();
      const [hidden, setHidden] = createSignal(false);
      mockSessionMetrics = () => ({ running: 'syncing' });
      mockReadSyncStatus.mockResolvedValueOnce('syncing').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue('success');
      render(() => <StorageBrowser hidden={hidden()} />);
      await vi.advanceTimersByTimeAsync(0);
      const button = screen.getByTestId('storage-sync-now-btn');
      expect(button).toBeDisabled();
      mockReadSyncStatus.mockClear();
      flush(() => setHidden(true));
      expect(screen.getByTestId('storage-browser')).not.toBeVisible();
      await vi.advanceTimersByTimeAsync(5000);
      expect(mockReadSyncStatus).not.toHaveBeenCalled();
      setHidden(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockReadSyncStatus).toHaveBeenCalledWith('running', expect.any(AbortSignal));
      expect(button).toBeDisabled(); // No settlement observed; the first read on return was unavailable.
      await vi.advanceTimersByTimeAsync(2000);
      expect(button).toBeEnabled();
      flush(() => setHidden(true));
      flush(() => setHidden(false));
      expect(button).toBeEnabled();
      button.click();
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it('keeps standalone files and Sync available alongside a running session failure', () => {
      mockSessionSyncStatus = 'failed';
      mockObjects = [{ key: 'notes.md', size: 1024, lastModified: '2024-01-15T11:00:00Z' }];
      render(() => <StorageBrowser standalone />);
      const notice = screen.getByText(/If local disk is full, free local space/);
      expect(notice).toBeVisible();
      // The short-pane browser check bounds this scroll region independently of files.
      expect(screen.getByTestId('storage-sync-now-btn').closest('.storage-browser-header')).toContainElement(notice);
      expect(screen.getByTestId('storage-sync-now-btn')).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: /select/i }));
      const checkbox = within(screen.getByTestId('file-notes.md')).getByRole('checkbox');
      expect(checkbox).toBeEnabled();
      fireEvent.click(checkbox);
      expect(screen.getByText('1 selected')).toBeVisible();
      expect(screen.getByRole('button', { name: /^Download\b/i })).toBeEnabled();
      expect(screen.getByRole('button', { name: /^Delete\b/i })).toBeEnabled();
      expect(notice).toBeVisible();
    });

    it('shows a recovery notice and leaves the cloud button usable after sync failure', () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
      mockSessionSyncStatus = 'failed';
      render(() => <StorageBrowser />);
      const notice = screen.getByText(/If local disk is full, free local space/);
      expect(notice).toBeInTheDocument();
      const button = screen.getByTestId('storage-sync-now-btn');
      expect(button.closest('.storage-browser-header')).not.toContainElement(notice);
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(mockSyncNow).toHaveBeenCalledTimes(1);
    });

    it('shows the breathing animation class while syncing', () => {
      mockSyncing = true;
      render(() => <StorageBrowser />);
      const btn = screen.getByTestId('storage-sync-now-btn');
      // Class is bound to the icon element, not the button container.
      // Look for any descendant with the breathing class.
      expect(btn.querySelector('.storage-sync-breathing')).toBeInTheDocument();
    });

    it('does NOT show the breathing animation class when idle', () => {
      mockSyncing = false;
      render(() => <StorageBrowser />);
      const btn = screen.getByTestId('storage-sync-now-btn');
      expect(btn.querySelector('.storage-sync-breathing')).not.toBeInTheDocument();
    });
  });
});
