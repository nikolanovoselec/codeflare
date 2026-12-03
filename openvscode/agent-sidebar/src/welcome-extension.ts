import { randomBytes } from 'node:crypto';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import {
  EventEmitter,
  Uri,
  ViewColumn,
  commands,
  window,
  type ExtensionContext,
  type WebviewPanel,
  type Terminal,
  type Pseudoterminal,
} from 'vscode';

import {
  buildWelcomePresentation,
  normalizeIdeAgentKind,
  renderWelcomeHtml,
} from './welcome.ts';
import { activateExtensionPersistence } from './extension-persistence.ts';

export { activateExtensionPersistence } from './extension-persistence.ts';

const OPEN_WELCOME_COMMAND = 'codeflare.welcome.open';
const OPEN_DELAY_MS = 250;
const SESSION_AGENT_TERMINAL = 'Codeflare Session Agent';
let persistenceActivation: Promise<(() => Promise<void>) | undefined> = Promise.resolve(undefined);

export function activate(context: ExtensionContext): void {
  const getSessionAgentTerminal = () => {
    if (process.env.CODEFLARE_SESSION_WORKSPACE !== 'vscode') return undefined;
    const existing = window.terminals.find(({ name }) => name === SESSION_AGENT_TERMINAL);
    if (existing) return existing;
    const claim = claimSessionAgentTerminal();
    if (!claim) return undefined;
    try {
      return window.createTerminal({ name: SESSION_AGENT_TERMINAL });
    } catch (error) {
      unlinkSync(claim);
      throw error;
    }
  };
  persistenceActivation = activateExtensionPersistence(context).catch(() => undefined);
  const presentation = buildWelcomePresentation(
    normalizeIdeAgentKind(process.env.CODEFLARE_SIDEBAR_AGENT),
  );
  let panel: WebviewPanel | undefined;

  const openWelcome = () => {
    if (panel) {
      panel.reveal(ViewColumn.One);
      return;
    }
    panel = window.createWebviewPanel(
      'codeflare.welcome',
      'Welcome to Codeflare',
      ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );
    panel.iconPath = Uri.joinPath(context.extensionUri, 'media', 'agent.svg');
    const livePi = presentation.agentKind === 'pi' && process.env.CODEFLARE_SESSION_WORKSPACE === 'terminal';
    const nonce = randomBytes(18).toString('base64url');
    const code = livePi ? liveCodeTerminal(panel, nonce) : undefined;
    const messages = panel.webview.onDidReceiveMessage(async (message: unknown) => {
      if (code?.receive(message) || !isPrimaryAction(message)) return;
      await commands.executeCommand(
        presentation.action.command,
        ...presentation.action.arguments,
      );
    });
    panel.webview.html = renderWelcomeHtml(
      presentation,
      nonce,
      livePi ? process.env.SESSION_ID : undefined,
    );
    panel.onDidDispose(() => {
      messages.dispose();
      code?.dispose();
      panel = undefined;
    });
  };

  const startupTimer = setTimeout(() => {
    openWelcome();
    getSessionAgentTerminal()?.show(false);
  }, OPEN_DELAY_MS);
  context.subscriptions.push(
    commands.registerCommand(OPEN_WELCOME_COMMAND, openWelcome),
    { dispose: () => clearTimeout(startupTimer) },
    { dispose: () => panel?.dispose() },
  );
}

// The browser webview owns the authenticated socket. The extension host only
// bridges the terminal UI; it receives no cookies, credentials, or socket URL.
function liveCodeTerminal(panel: WebviewPanel, bridge: string) {
  let sequence = 0;
  type Connection = { token: number; generation: number; terminal?: Terminal; write: EventEmitter<string>; close(): void };
  let active: Connection | undefined;
  const send = (message: object) => { void Promise.resolve(panel.webview.postMessage({ ...message, bridge })).catch(() => {}); };
  const dispose = () => {
    const previous = active;
    if (!previous) return;
    previous.close();
    previous.terminal?.dispose();
  };
  return {
    dispose,
    receive(value: unknown): boolean {
      if (!value || typeof value !== 'object') return false;
      const message = value as Record<string, unknown>;
      if (message.type === 'live-code-select') {
        const generation = message.generation;
        if (generation === null) { dispose(); return true; }
        if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0) return true;
        if (active?.generation === generation) return true;
        dispose();
        const token = ++sequence;
        const write = new EventEmitter<string>();
        const close = () => {
          if (active?.token !== token) return;
          active = undefined;
          send({ type: 'live-code-stop', token });
          write.dispose();
        };
        const connection: Connection = { token, generation, write, close };
        active = connection;
        try {
          const pty: Pseudoterminal = {
            onDidWrite: write.event,
            open(dimensions) {
              if (active?.token !== token) return;
              send({ type: 'live-code-start', token, generation,
                dimensions: dimensions && { cols: dimensions.columns, rows: dimensions.rows } });
            },
            close,
            handleInput(data) {
              if (active?.token === token) send({ type: 'live-code-input', token, data });
            },
            setDimensions({ columns, rows }) {
              if (active?.token === token) send({ type: 'live-code-resize', token, cols: columns, rows });
            },
          };
          connection.terminal = window.createTerminal({ name: 'Live Code Pi', pty });
          connection.terminal.show(false);
        } catch { close(); }
        return true;
      }
      if (message.type !== 'live-code-output' && message.type !== 'live-code-ended') return false;
      const connection = active;
      if (!connection || message.token !== connection.token) return true;
      if (message.type === 'live-code-ended') dispose();
      else if (typeof message.data === 'string' && message.data.length <= 32000) connection.write.fire(message.data);
      return true;
    },
  };
}

function claimSessionAgentTerminal(): string | undefined {
  const runtimeRoot = process.env.CODEFLARE_RUNTIME_ROOT || '/run/codeflare';
  const claim = `${runtimeRoot}/openvscode/session-agent.claimed`;
  try {
    const descriptor = openSync(claim, 'wx', 0o600);
    closeSync(descriptor);
    return claim;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return undefined;
    throw error;
  }
}

export async function deactivate(): Promise<void> {
  const flush = await persistenceActivation;
  persistenceActivation = Promise.resolve(undefined);
  await flush?.();
}

function isPrimaryAction(value: unknown): value is { readonly type: 'primary' } {
  return typeof value === 'object'
    && value !== null
    && 'type' in value
    && value.type === 'primary';
}
