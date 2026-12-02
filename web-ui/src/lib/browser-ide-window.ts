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

    const retainedWindow = retainedWindows.get(sessionId);
    if (retainedWindow && !retainedWindow.closed) {
      try {
        const location = retainedWindow.location;
        if (hash && location.pathname === path) {
          if (location.hash !== hash) location.hash = hash;
          else retainedWindow.postMessage({ type: 'codeflare:reattach-pi', intent: hash }, location.origin);
        }
      } catch { /* An editor window navigating through authentication cannot accept the intent yet. */ }
      retainedWindow.focus();
      return 'focused';
    }

    const openedWindow = openWindow(
      `${path}${hash}`,
      `codeflare-vscode-${sessionId}`,
    );
    if (!openedWindow) return 'blocked';

    openedWindow.opener = null;
    retainedWindows.set(sessionId, openedWindow);
    openedWindow.focus();
    return 'opened';
  };
}
