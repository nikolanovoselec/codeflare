const SESSION_ID_PATTERN = /^[a-z0-9]{8,24}$/;

export type BrowserIdeWindowResult = 'opened' | 'focused' | 'blocked' | 'invalid-session';

type OpenWindow = (url: string, target: string) => Window | null;
export type BrowserIdePiIntent = { surface: 'chat' | 'terminal'; generation: number };

export function createBrowserIdeWindowOpener(
  openWindow: OpenWindow = (url, target) => window.open(url, target),
): (sessionId: string, intent?: BrowserIdePiIntent) => BrowserIdeWindowResult {
  const retainedWindows = new Map<string, Window>();

  return (sessionId, intent) => {
    if (!SESSION_ID_PATTERN.test(sessionId)) return 'invalid-session';
    const path = `/api/vscode/${sessionId}/`;
    const hash = intent && Number.isSafeInteger(intent.generation) && intent.generation > 0
      && (intent.surface === 'chat' || intent.surface === 'terminal')
      ? `#cf-pi=${intent.surface}:${intent.generation}` : '';

    const key = `codeflare:ide-pi:${sessionId}`;
    const prepareEditor = (target: Window, opening: boolean) => {
      let atEditor: boolean;
      let isBlank: boolean;
      try {
        atEditor = target.location.pathname === path;
        isBlank = opening && target.location.href === 'about:blank';
      } catch {
        // Clear this tab's old intent after returning to the editor origin.
        target.location.replace(new URL(`${path}_codeflare-standalone`, window.location.origin).href);
        return;
      }
      try {
        const storage = target.sessionStorage;
        if (hash && (atEditor || isBlank)) {
          try { storage.setItem(key, `${hash}:${Date.now()}:${crypto.randomUUID()}`); }
          catch { storage.removeItem(key); }
        } else {
          storage.removeItem(key);
        }
      } catch { /* The editor remains usable when its storage is inaccessible. */ }
      // A standalone open already schedules the ordinary route. Otherwise
      // restore it only when the selected window is not there already.
      if (!atEditor && (!opening || hash)) target.location.replace(new URL(path, window.location.origin).href);
    };

    const retainedWindow = retainedWindows.get(sessionId);
    if (retainedWindow && !retainedWindow.closed) {
      prepareEditor(retainedWindow, false);
      retainedWindow.focus();
      return 'focused';
    }

    // Seed only the selected browsing context before navigating the new window.
    // An empty URL also preserves a named editor that already exists.
    const openedWindow = openWindow(hash ? '' : path, `codeflare-vscode-${sessionId}`);
    if (!openedWindow) return 'blocked';

    openedWindow.opener = null;
    prepareEditor(openedWindow, true);
    retainedWindows.set(sessionId, openedWindow);
    openedWindow.focus();
    return 'opened';
  };
}
