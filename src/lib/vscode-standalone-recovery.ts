/** Render only after the IDE route has validated the session and its owner. */
export function renderVscodeStandaloneRecovery(sessionId: string, nonce: string): string {
  const key = JSON.stringify(`codeflare:ide-pi:${sessionId}`);
  const destination = JSON.stringify(`/api/vscode/${sessionId}/`);
  return `<!doctype html><meta charset="utf-8"><title>Opening VS Code</title><script nonce="${nonce}">try { sessionStorage.removeItem(${key}); } catch {} location.replace(${destination});</script>`;
}
