import { describe, expect, it, vi } from 'vitest';
import { createBrowserIdeWindowOpener } from '../../lib/browser-ide-window';

function browserWindow(onStorage?: (key: string, value: string | null) => void) {
  const storage = new Map<string, string>();
  const location = { href: 'about:blank', pathname: '', replace(url: string) {
    this.href = url;
    this.pathname = new URL(url).pathname;
  } };
  return {
    location,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem(key: string, value: string) {
        if (storage.get(key) === value) return;
        storage.set(key, value);
        onStorage?.(key, value);
      },
      removeItem(key: string) {
        if (storage.delete(key)) onStorage?.(key, null);
      },
    },
    closed: false,
    opener: {},
    focus: vi.fn(),
  } as unknown as Window;
}

describe('browser IDE window ownership', () => {
  it('REQ-IDE-050 AC4: opens every explicit gesture synchronously', () => {
    const handle = browserWindow();
    let insideGesture = false;
    const openWindow = vi.fn((_url?: string | URL, _target?: string) => {
      expect(insideGesture).toBe(true);
      return handle;
    });
    const openBrowserIdeWindow = createBrowserIdeWindowOpener(openWindow);

    insideGesture = true;
    const result = openBrowserIdeWindow('abcdef0123456789');
    insideGesture = false;

    expect(result).toBe('opened');
    expect(openWindow).toHaveBeenCalledWith(
      '/api/vscode/abcdef0123456789/',
      'codeflare-vscode-abcdef0123456789',
    );
    expect(handle.opener).toBeNull();
  });

  it('delivers launch and reattach only to the selected editor and leaves both editors unchanged when blocked', () => {
    const selected = browserWindow();
    const other = browserWindow();
    const launch = createBrowserIdeWindowOpener(vi.fn(() => selected));
    const separateLaunch = createBrowserIdeWindowOpener(vi.fn(() => other));
    const id = 'abcdef0123456789';
    const key = `codeflare:ide-pi:${id}`;
    expect(separateLaunch(id, { surface: 'chat', generation: 7 })).toBe('opened');
    expect(launch(id, { surface: 'terminal', generation: 7 })).toBe('opened');
    expect(selected.location.pathname).toBe(`/api/vscode/${id}/`);
    expect(selected.sessionStorage.getItem(key)).toMatch(/^#cf-pi=terminal:7:/);
    const background = other.sessionStorage.getItem(key);
    expect(background).toMatch(/^#cf-pi=chat:7:/);
    const first = selected.sessionStorage.getItem(key);
    expect(launch(id, { surface: 'terminal', generation: 7 })).toBe('focused');
    const retry = selected.sessionStorage.getItem(key);
    expect(retry).not.toBe(first);
    expect(other.sessionStorage.getItem(key)).toBe(background);
    const blocked = createBrowserIdeWindowOpener(() => null);
    expect(blocked(id, { surface: 'chat', generation: 8 })).toBe('blocked');
    expect(selected.sessionStorage.getItem(key)).toBe(retry);
    expect(other.sessionStorage.getItem(key)).toBe(background);
  });

  it('clears the previous Pi selection when a fresh opener reuses the named editor without intent', () => {
    const editor = browserWindow();
    const open = vi.fn(() => editor);
    const id = 'abcdef0123456789';
    const key = `codeflare:ide-pi:${id}`;
    createBrowserIdeWindowOpener(open)(id, { surface: 'chat', generation: 7 });
    expect(editor.sessionStorage.getItem(key)).toMatch(/^#cf-pi=chat:7:/);
    // The named tab is still at its previous document when open() returns.
    editor.location.replace(new URL('/settings', window.location.origin).href);
    expect(createBrowserIdeWindowOpener(open)(id)).toBe('opened');
    expect(open).toHaveBeenLastCalledWith(`/api/vscode/${id}/`, `codeflare-vscode-${id}`);
    expect(editor.sessionStorage.getItem(key)).toBeNull();
  });

  it('opens the editor even when it cannot deliver the live attachment selection', () => {
    const editor = browserWindow();
    Object.defineProperty(editor, 'sessionStorage', { get() { throw new DOMException('Unavailable', 'SecurityError'); } });
    const result = createBrowserIdeWindowOpener(() => editor)('abcdef0123456789', { surface: 'chat', generation: 7 });
    expect(result).toBe('opened');
    expect(editor.location.pathname).toBe('/api/vscode/abcdef0123456789/');
    expect(editor.focus).toHaveBeenCalledOnce();
  });

  it('does not leave a readable previous selection when a replacement write fails', () => {
    const editor = browserWindow();
    const open = vi.fn(() => editor);
    const id = 'abcdef0123456789';
    const key = `codeflare:ide-pi:${id}`;
    createBrowserIdeWindowOpener(open)(id, { surface: 'chat', generation: 7 });
    expect(editor.sessionStorage.getItem(key)).toMatch(/^#cf-pi=chat:7:/);
    vi.spyOn(editor.sessionStorage, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    expect(createBrowserIdeWindowOpener(open)(id, { surface: 'terminal', generation: 7 })).toBe('opened');
    expect(editor.location.pathname).toBe(`/api/vscode/${id}/`);
    expect(editor.sessionStorage.getItem(key)).toBeNull();
  });

  it('returns a retained window that navigated away to the editor without reusing Pi intent', () => {
    const editor = browserWindow();
    const open = vi.fn(() => editor);
    const launch = createBrowserIdeWindowOpener(open);
    const id = 'abcdef0123456789';
    const key = `codeflare:ide-pi:${id}`;
    launch(id, { surface: 'chat', generation: 7 });
    editor.location.replace(new URL('/settings', window.location.origin).href);
    expect(launch(id, { surface: 'terminal', generation: 7 })).toBe('focused');
    expect(editor.location.pathname).toBe(`/api/vscode/${id}/`);
    expect(editor.sessionStorage.getItem(key)).toBeNull();
    expect(open).toHaveBeenCalledOnce();
  });

  it('returns a cross-origin retained tab through standalone recovery before the editor can read old intent', () => {
    const editor = browserWindow();
    const open = vi.fn(() => editor);
    const launch = createBrowserIdeWindowOpener(open);
    const id = 'abcdef0123456789';
    launch(id, { surface: 'chat', generation: 7 });
    expect(editor.sessionStorage.getItem(`codeflare:ide-pi:${id}`)).toMatch(/^#cf-pi=chat:7:/);
    const replace = vi.fn();
    Object.defineProperty(editor, 'location', { value: {
      get pathname() { throw new DOMException('Cross-origin', 'SecurityError'); }, replace,
    } });
    expect(launch(id)).toBe('focused');
    expect(replace).toHaveBeenCalledWith(new URL(`/api/vscode/${id}/_codeflare-standalone`, window.location.origin).href);
    expect(open).toHaveBeenCalledOnce();
  });

  it('publishes one attachment selection notification when Vibe reattaches', () => {
    const notifications: Array<string | null> = [];
    const editor = browserWindow((_key, value) => notifications.push(value));
    const launch = createBrowserIdeWindowOpener(() => editor);
    const id = 'abcdef0123456789';
    launch(id, { surface: 'chat', generation: 7 });
    notifications.length = 0;
    expect(launch(id, { surface: 'chat', generation: 7 })).toBe('focused');
    expect(notifications).toEqual([expect.stringMatching(/^#cf-pi=chat:7:/)]);
  });

  it('REQ-IDE-050 AC2: focuses a live retained handle without navigation or a second open', () => {
    const retainedHandle = browserWindow();
    retainedHandle.location.replace(new URL('/api/vscode/abcdef0123456789/', window.location.origin).href);
    const navigate = vi.spyOn(retainedHandle.location, 'replace');
    const openWindow = vi.fn().mockReturnValue(retainedHandle);
    const openBrowserIdeWindow = createBrowserIdeWindowOpener(openWindow);

    expect(openBrowserIdeWindow('abcdef0123456789')).toBe('opened');
    expect(openBrowserIdeWindow('abcdef0123456789')).toBe('focused');

    expect(openWindow).toHaveBeenCalledOnce();
    expect(retainedHandle.focus).toHaveBeenCalledTimes(2);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('REQ-IDE-050 AC2: uses independent named targets and retained handles for different sessions', () => {
    const firstHandle = browserWindow();
    const secondHandle = browserWindow();
    const openWindow = vi.fn()
      .mockReturnValueOnce(firstHandle)
      .mockReturnValueOnce(secondHandle);
    const openBrowserIdeWindow = createBrowserIdeWindowOpener(openWindow);

    openBrowserIdeWindow('abcdef0123456789');
    openBrowserIdeWindow('fedcba9876543210');

    expect(openWindow.mock.calls.map((call) => call[1])).toEqual([
      'codeflare-vscode-abcdef0123456789',
      'codeflare-vscode-fedcba9876543210',
    ]);
    expect(firstHandle.focus).toHaveBeenCalledOnce();
    expect(secondHandle.focus).toHaveBeenCalledOnce();
  });

  it('rejects invalid session IDs before constructing a URL or target', () => {
    const openWindow = vi.fn(() => browserWindow());
    const openBrowserIdeWindow = createBrowserIdeWindowOpener(openWindow);

    for (const sessionId of ['', 'short', 'UPPERCASE', 'has/slash', 'x'.repeat(25)]) {
      expect(openBrowserIdeWindow(sessionId)).toBe('invalid-session');
    }
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('REQ-IDE-050 AC3: reports a null window.open result as popup blocked', () => {
    const openWindow = vi.fn(() => null);
    const openBrowserIdeWindow = createBrowserIdeWindowOpener(openWindow);

    expect(openBrowserIdeWindow('abcdef0123456789')).toBe('blocked');
    expect(openWindow).toHaveBeenCalledOnce();
  });
});
