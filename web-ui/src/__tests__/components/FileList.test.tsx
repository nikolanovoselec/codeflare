import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, within } from '@solidjs/testing-library';
import { createSignal, flush, type ComponentProps } from 'solid-js';
import FileList from '../../components/storage/FileList';
import { getViewUrl } from '../../api/storage';
import * as storageApi from '../../api/storage';
import { _resetForTests, storageStore } from '../../stores/storage';

// REQ-STOR-016: file browser presentation — file-click opens a view tab; special
// folders surface their container path.

afterEach(() => {
  cleanup();
  _resetForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Items = {
  objects: Array<{ key: string; size: number; lastModified: string }>;
  prefixes: string[];
};

function makeProps(items: Items): ComponentProps<typeof FileList> {
  return {
    displayedItems: () => items,
    isDragOver: () => false,
    selectionModeEnabled: () => false,
    selectedKeySet: () => new Set<string>(),
    selectedPrefixSet: () => new Set<string>(),
    openSpecialTooltip: () => null,
    setOpenSpecialTooltip: () => {},
    applySelection: () => {},
    handleDragOver: () => {},
    handleDragLeave: () => {},
    handleDrop: () => {},
    handleFileDragStart: () => {},
  };
}

describe('Storage Browser row content', () => {
  it('REQ-STOR-264 AC1: Dashboard folders show the home-relative path once without a purpose subtitle', () => {
    const folders = ['Documentation', 'Examples', 'Temporary', 'Uploads', 'Vault', 'Other', 'vault'];
    const { getByTestId } = render(() => <FileList {...makeProps({
      objects: [], prefixes: folders.map(name => `${name}/`),
    })} />);
    for (const name of folders) {
      expect(getByTestId(`folder-${name}`).textContent?.trim()).toBe(`~/${name}`);
    }
  });

  it('REQ-STOR-016 AC6: canonical root mapping at depth never changes the R2 identity or implies a root purpose', async () => {
    const stats = {
      bucketName: 'owner', totalFiles: 3, totalFolders: 3, totalSizeBytes: 1500,
      folderTotals: {
        'workspace/': { count: 3, sizeBytes: 1500 }, 'workspace/Vault/': { count: 2, sizeBytes: 1280 },
        'workspace/workspace/': { count: 1, sizeBytes: 220 },
      },
    };
    vi.spyOn(storageApi, 'getStats').mockResolvedValueOnce(stats);
    await storageStore.fetchStats();
    const { getByTestId } = render(() => <FileList {...makeProps({
      objects: [], prefixes: ['workspace/Vault/', 'workspace/workspace/'],
    })} />);
    expect(getByTestId('folder-Vault')).toHaveTextContent(/^~\/Workspace\/Vault\s*2\s*\|\s*1\.25 KB$/);
    expect(getByTestId('folder-workspace')).toHaveTextContent(/^~\/Workspace\/workspace\s*1\s*\|\s*220 B$/);
  });

  it.each([false, true])('REQ-STOR-264 AC2: only an exact complete prefix shows count and size, including a confirmed empty folder (standalone=%s)', async standalone => {
    const stats = {
      bucketName: 'owner', totalFiles: 6, totalFolders: 3, totalSizeBytes: 1024 ** 3,
      folderTotals: {
        'docs/': { count: 5, sizeBytes: 1024 ** 3 }, 'Docs/': { count: 1, sizeBytes: 0 },
        'empty/': { count: 0, sizeBytes: 0 },
      },
    };
    vi.spyOn(storageApi, 'getStats').mockResolvedValueOnce(stats);
    const { getByTestId, getByTitle, queryByRole } = render(() => <FileList standalone={standalone} {...makeProps({
      objects: [], prefixes: ['docs/', 'Docs/', 'doc/', 'empty/'],
    })} />);
    expect(getByTestId('folder-docs')).not.toHaveTextContent(/\||\d/);
    await storageStore.fetchStats();
    expect(getByTestId('folder-docs')).toHaveTextContent(/5\s*\|\s*1 GB$/);
    expect(getByTestId('folder-Docs')).toHaveTextContent(/1\s*\|\s*0 B$/);
    expect(getByTitle('5 files including subfolders; 1 GB stored')).toBeVisible();
    if (standalone) expect(getByTestId('folder-docs')).toHaveTextContent(/^~\/docs\s*5\s*\|\s*1 GB$/);
    else expect(queryByRole('button')).not.toBeInTheDocument();
    expect(getByTestId('folder-empty')).toHaveTextContent(/^~\/empty\s*0\s*\|\s*0 B$/);
    expect(getByTestId('folder-doc')).toHaveTextContent(/^~\/doc$/);
  });

  it.each([
    ['notes.MD', 0, '0 B'], ['manual.markdown', 1023, '1023 B'],
    ['cover.PNG', 1024, '1 KB'], ['photo.jpeg', 1500, '1.46 KB'],
    ['backup.tar.gz', 1024 ** 2, '1 MB'], ['backup.zip', 1.25 * 1024 ** 2, '1.25 MB'],
    ['paper.pdf', 1024 ** 3, '1 GB'], ['hello.txt', 1024 ** 4, '1 TB'],
    ['unknown.zzz', 12, '12 B'], ['LICENSE', 17, '17 B'],
  ] as const)('REQ-STOR-264 AC3: %s shows modification time before size on Dashboard', (name, size, label) => {
    const lastModified = new Date(Date.now() - 28 * 86_400_000).toISOString();
    const { getByTestId } = render(() => <FileList {...makeProps({
      objects: [{ key: `folder/${name}`, size, lastModified }], prefixes: [],
    })} />);
    expect(getByTestId(`file-${name}`).textContent?.replace(/\s/g, '')).toBe(`${name}4w ago | ${label}`.replace(/\s/g, ''));
  });

  it.each([false, true])('omits the separator for unavailable modification times (standalone=%s)', standalone => {
    const { getByTestId } = render(() => <FileList standalone={standalone} {...makeProps({
      objects: [{ key: 'empty.txt', size: 0, lastModified: '' }, { key: 'bad.txt', size: 12, lastModified: 'invalid' }],
      prefixes: [],
    })} />);
    expect(getByTestId('file-empty.txt')).toHaveTextContent(/^empty\.txt\s*0 B$/);
    expect(getByTestId('file-bad.txt')).toHaveTextContent(/^bad\.txt\s*12 B$/);
  });

  it('keeps standalone paths, one-decimal file sizes and modification times', () => {
    const { getByTestId } = render(() => <FileList standalone {...makeProps({
      objects: [{ key: 'photo.jpeg', size: 1500, lastModified: new Date().toISOString() }],
      prefixes: ['Documentation/'],
    })} />);
    expect(getByTestId('folder-Documentation')).toHaveTextContent(/^~\/Documentation$/);
    expect(getByTestId('file-photo.jpeg')).toHaveTextContent(/^photo\.jpeg\s*just now\s*\|\s*1\.5 KB$/);
  });

  it('REQ-STOR-267: standalone file and folder checkboxes follow their labels and metadata in reading order', () => {
    const name = 'Screenshot_20261218_112743_Samsung Browser.jpg';
    const props = makeProps({
      prefixes: ['Uploads/Reports/'],
      objects: [{ key: `Uploads/${name}`, size: 298 * 1024, lastModified: new Date().toISOString() }],
    });
    const { getByTestId } = render(() => <FileList {...props} standalone selectionModeEnabled={() => true} />);
    const file = within(getByTestId(`file-${name}`));
    const folder = within(getByTestId('folder-Reports'));
    const fileBox = file.getByRole('checkbox', { name: /Screenshot_20261218_112743_Samsung Browser\.jpg/ });
    const folderBox = folder.getByRole('checkbox', { name: /Reports/ });
    for (const [box, content] of [
      [fileBox, [file.getByText(name), file.getByText('298 KB'), file.getByText(/just now/)]],
      [folderBox, [folder.getByText('~/Uploads/Reports')]],
    ] as const) {
      expect(box).toBeEnabled();
      expect(box).not.toBeChecked();
      for (const label of content) {
        expect(label).toBeVisible();
        expect(label.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    }
  });
});

describe('FileList pagination', () => {
  it('REQ-STOR-018 AC2: requests the next page only at the scroll boundary', async () => {
    const pageOne = {
      objects: [{ key: 'Notes/a.md', size: 1, lastModified: '2026-07-14T00:00:00Z' }],
      prefixes: [],
      isTruncated: true,
      nextContinuationToken: 'token-1',
    };
    const pageTwo = {
      objects: [{ key: 'Notes/b.md', size: 2, lastModified: '2026-07-14T00:01:00Z' }],
      prefixes: [],
      isTruncated: false,
    };
    const browseSpy = vi.spyOn(storageApi, 'browseStorage').mockResolvedValueOnce(pageOne).mockResolvedValueOnce(pageTwo);
    await storageStore.browse('Notes/');
    const { getByTestId } = render(() => <FileList {...makeProps(pageOne)} />);
    const dropZone = getByTestId('storage-drop-zone');
    Object.defineProperties(dropZone, {
      scrollTop: { configurable: true, value: 40 },
      clientHeight: { configurable: true, value: 50 },
      scrollHeight: { configurable: true, value: 100 },
    });

    fireEvent.scroll(dropZone);
    // loadMore is async, so the objects assertion alone could pass even if an
    // erroneous request were in flight — the call count is the real negative.
    expect(browseSpy).toHaveBeenCalledTimes(1);
    expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md']);

    Object.defineProperty(dropZone, 'scrollTop', { configurable: true, value: 49 });
    fireEvent.scroll(dropZone);
    await waitFor(() => {
      expect(storageStore.objects.map((object) => object.key)).toEqual(['Notes/a.md', 'Notes/b.md']);
    });
  });

  it('REQ-STOR-018 AC1: exposes continuation when the first page cannot scroll', () => {
    vi.spyOn(storageStore, 'isTruncated', 'get').mockReturnValue(true);
    vi.spyOn(storageStore, 'loadingMore', 'get').mockReturnValue(false);
    vi.spyOn(storageStore, 'loadMoreError', 'get').mockReturnValue(null);
    const { getByTestId } = render(() => (
      <FileList {...makeProps({
        objects: [{ key: 'Notes/a.md', size: 1, lastModified: '2026-07-14T00:00:00Z' }],
        prefixes: [],
      })} />
    ));

    const control = getByTestId('storage-load-more');
    expect(control.querySelector('button')).toBeTruthy();
  });
});

describe('FileList — clicking a file opens it in a new tab (not download)', () => {
  it('calls window.open with the inline view URL and a new-tab target', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    const key = 'docs/readme.md';

    const { container } = render(() => (
      <FileList {...makeProps({ objects: [{ key, size: 12, lastModified: '2026-01-01T00:00:00Z' }], prefixes: [] })} />
    ));

    const name = container.querySelector('.storage-item--file .storage-item-name') as HTMLElement;
    expect(name).toBeTruthy();
    fireEvent.click(name);

    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(getViewUrl(key));
    expect(open.mock.calls[0][1]).toBe('_blank');
  });
});

describe('FileList — special folder surfaces its container path on the row', () => {
  it('REQ-STOR-016 AC6: lowercase workspace prefix uses the canonical ~/Workspace mapping', () => {
    const { getByTestId } = render(() => <FileList {...makeProps({ objects: [], prefixes: ['workspace/'] })} />);
    expect(getByTestId('special-folder-path-workspace')).toHaveTextContent('~/Workspace');
  });

  it('renders the shortened ~/ container path for a special folder', () => {
    const { container } = render(() => (
      <FileList {...makeProps({ objects: [], prefixes: ['Vault/'] })} />
    ));

    const meta = container.querySelector('[data-testid="special-folder-path-vault"]') as HTMLElement;
    expect(meta).toBeTruthy();
    expect(meta.textContent?.trim()).toBe('~/Vault');
  });
});

describe('FileList — every folder surfaces its ~/ container path (REQ-STOR-016)', () => {
  it('renders ~/<prefix> for a regular root folder', () => {
    const { container } = render(() => (
      <FileList {...makeProps({ objects: [], prefixes: ['Documentation/'] })} />
    ));
    const meta = container.querySelector('[data-testid="folder-path-Documentation"]') as HTMLElement;
    expect(meta).toBeTruthy();
    expect(meta.textContent?.trim()).toBe('~/Documentation');
  });

  it('renders the full path for a nested subfolder (carries its whole prefix)', () => {
    const { container } = render(() => (
      <FileList {...makeProps({ objects: [], prefixes: ['Documentation/guides/'] })} />
    ));
    const meta = container.querySelector('[data-testid="folder-path-guides"]') as HTMLElement;
    expect(meta).toBeTruthy();
    expect(meta.textContent?.trim()).toBe('~/Documentation/guides');
  });

  it('renders the path for a dotfolder', () => {
    const { container } = render(() => (
      <FileList {...makeProps({ objects: [], prefixes: ['.claude/'] })} />
    ));
    const meta = container.querySelector('[data-testid="folder-path-.claude"]') as HTMLElement;
    expect(meta).toBeTruthy();
    expect(meta.textContent?.trim()).toBe('~/.claude');
  });

  it('does not render the generic path meta for a special folder (keeps its exact containerPath only)', () => {
    const { container } = render(() => (
      <FileList {...makeProps({ objects: [], prefixes: ['Vault/'] })} />
    ));
    expect(container.querySelector('[data-testid="folder-path-Vault"]')).toBeNull();
    expect(container.querySelector('[data-testid="special-folder-path-vault"]')).toBeTruthy();
  });
});


function mockLabelVisibility() {
  type VisibilityCallback = (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting' | 'intersectionRatio'>[]) => void;
  const observers = new Map<Element, VisibilityCallback>();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: VisibilityCallback) {}
    observe(target: Element) { observers.set(target, this.callback); }
    unobserve(target: Element) { observers.delete(target); }
    disconnect() { observers.clear(); }
  });
  return (target: HTMLElement, visible = true) => {
    observers.get(target)?.([{ target, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]);
  };
}

it.each([false, true])('REQ-STOR-016: only visible overflowing filenames and paths scroll (standalone=%s)', async standalone => {
  vi.useFakeTimers();
  try {
    const show = mockLabelVisibility();
    const [active, setActive] = createSignal(false);
    const props = makeProps({
      prefixes: ['projects/long/'],
      objects: ['long-name.md', 'fit.md'].map(key => ({ key, size: 12, lastModified: '2026-01-01' })),
    });
    const { getByTestId, getByText } = render(() => <FileList {...props} standalone={standalone} active={active()} />);
    const path = getByTestId('folder-path-long');
    const file = getByText('long-name.md');
    const fit = getByText('fit.md');
    for (const label of [path, file, fit]) {
      Object.defineProperties(label, {
        clientWidth: { value: 100 }, scrollWidth: { value: label === fit ? 100 : 350 },
        scrollTo: { value: ({ left, behavior }: ScrollToOptions) => {
          label.scrollLeft = left!;
          label.dataset.motion = behavior;
        } },
      });
    }
    await vi.advanceTimersByTimeAsync(3000);
    expect([file.scrollLeft, path.scrollLeft]).toEqual([0, 0]);
    flush(() => setActive(true));
    show(path);
    show(fit);
    await vi.advanceTimersByTimeAsync(2000);
    expect([path.scrollLeft, file.scrollLeft, fit.scrollLeft]).toEqual([250, 0, 0]);
    expect(fit.dataset.motion).toBeUndefined();
    show(file);
    await vi.advanceTimersByTimeAsync(1999);
    expect(file.scrollLeft).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(file.scrollLeft).toBe(250);
    expect(file.dataset.motion).toBe('smooth');
    flush(() => setActive(false));
    flush(() => setActive(true));
    show(file);
    expect(file.scrollLeft).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    show(file, false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(file.scrollLeft).toBe(0);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    show(file);
    await vi.advanceTimersByTimeAsync(2000);
    expect(file.scrollLeft).toBe(250);
    expect(file.dataset.motion).toBe('auto');
  } finally { vi.useRealTimers(); }
});

async function verifySelectionOverflow(standalone: boolean) {
  vi.useFakeTimers();
  try {
    const show = mockLabelVisibility();
    type ResizeCallback = (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
    const resizes = new Map<Element, ResizeCallback>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeCallback) {}
      observe(target: Element) { resizes.set(target, this.callback); }
      unobserve(target: Element) { resizes.delete(target); }
    });
    const [selecting, setSelecting] = createSignal(false);
    const name = 'Quarterly-review-and-results.md';
    const props = makeProps({ prefixes: [], objects: [{ key: name, size: 12, lastModified: '2026-01-01' }] });
    const { getByText, getByRole } = render(() => <FileList {...props} standalone={standalone} selectionModeEnabled={selecting} />);
    const file = getByText(name);
    Object.defineProperties(file, {
      clientWidth: { get: () => selecting() ? 80 : 110 },
      scrollWidth: { value: 110 },
      scrollTo: { value: ({ left = 0 }: ScrollToOptions) => { file.scrollLeft = left; } },
    });
    show(file);
    await vi.advanceTimersByTimeAsync(2000);
    expect(file.scrollLeft).toBe(0);
    flush(() => setSelecting(true));
    resizes.get(file)?.([{ target: file }]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(file.scrollLeft).toBe(0);
    // An unchanged width notification must not restart the delay.
    resizes.get(file)?.([{ target: file }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(file.scrollLeft).toBe(30);
    expect(getByText('12 B').scrollLeft).toBe(0);
    expect(getByRole('checkbox')).toBeVisible();
    flush(() => setSelecting(false));
    resizes.get(file)?.([{ target: file }]);
    expect(file.scrollLeft).toBe(0);
  } finally { vi.useRealTimers(); }
}

it('REQ-STOR-016 AC7: a visible filename reveals its end when selection narrows the row', () => verifySelectionOverflow(false));
it('REQ-STOR-016 AC7: standalone selection reveals overflow without scrolling the file size', () => verifySelectionOverflow(true));

it('REQ-STOR-016: long folder paths reveal their end two seconds after appearing', async () => {
  vi.useFakeTimers();
  const show = mockLabelVisibility();
  try {
    const [prefixes, setPrefixes] = createSignal(['first/long/', 'first/short/']);
    const props = { ...makeProps({ objects: [], prefixes: [] }), displayedItems: () => ({ objects: [], prefixes: prefixes() }) };
    const { getByTestId } = render(() => <FileList {...props} />);
    const setup = (name: string, width: number) => {
      const row = getByTestId(`folder-path-${name}`);
      const scrollTo = vi.fn();
      Object.defineProperties(row, { scrollWidth: { value: width }, clientWidth: { value: 120 }, scrollTo: { value: scrollTo } });
      show(row);
      return scrollTo;
    };
    const long = setup('long', 420);
    const short = setup('short', 110);
    await vi.advanceTimersByTimeAsync(1999);
    expect(long).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(long).toHaveBeenCalledWith({ left: 300, behavior: 'smooth' });
    expect(short).not.toHaveBeenCalled();
    flush(() => setPrefixes(['second/removed/']));
    const abandoned = setup('removed', 420);
    await vi.advanceTimersByTimeAsync(1000);
    flush(() => setPrefixes(['third/current/']));
    const current = setup('current', 500);
    await vi.advanceTimersByTimeAsync(1000);
    expect(abandoned).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(current).toHaveBeenCalledWith({ left: 380, behavior: 'smooth' });
  } finally { vi.useRealTimers(); }
});
