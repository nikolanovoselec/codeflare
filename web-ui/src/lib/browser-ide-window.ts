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
    try {
      if (hash) window.localStorage.setItem(key, `${hash}:${Date.now()}:${crypto.randomUUID()}`);
      else window.localStorage.removeItem(key);
    } catch { /* The editor remains usable when browser storage is unavailable. */ }

    const retainedWindow = retainedWindows.get(sessionId);
    if (retainedWindow && !retainedWindow.closed) {
      retainedWindow.focus();
      return 'focused';
    }

    const openedWindow = openWindow(
      path,
      `codeflare-vscode-${sessionId}`,
    );
    if (!openedWindow) {
      try { window.localStorage.removeItem(key); } catch { /* Storage is optional. */ }
      return 'blocked';
    }

    openedWindow.opener = null;
    retainedWindows.set(sessionId, openedWindow);
    openedWindow.focus();
    return 'opened';
  };
}
