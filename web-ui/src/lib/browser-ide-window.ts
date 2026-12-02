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
    const deliver = (target: Window) => {
      try {
        const storage = target.sessionStorage;
        // Clear before attempting a replacement so a failed write cannot replay it.
        storage.removeItem(key);
        if (hash && (target.location.href === 'about:blank' || target.location.pathname === path)) {
          storage.setItem(key, `${hash}:${Date.now()}:${crypto.randomUUID()}`);
        }
      } catch { /* The editor remains usable when its storage is inaccessible. */ }
    };

    const retainedWindow = retainedWindows.get(sessionId);
    if (retainedWindow && !retainedWindow.closed) {
      deliver(retainedWindow);
      retainedWindow.focus();
      return 'focused';
    }

    // Seed only the selected browsing context before navigating the new window.
    // An empty URL also preserves a named editor that already exists.
    const openedWindow = openWindow(hash ? '' : path, `codeflare-vscode-${sessionId}`);
    if (!openedWindow) return 'blocked';

    openedWindow.opener = null;
    deliver(openedWindow);
    if (hash) {
      let atEditor = false;
      try { atEditor = openedWindow.location.pathname === path; } catch { /* An existing auth page can be cross-origin. */ }
      if (!atEditor) openedWindow.location.replace(new URL(path, window.location.origin).href);
    }
    retainedWindows.set(sessionId, openedWindow);
    openedWindow.focus();
    return 'opened';
  };
}
