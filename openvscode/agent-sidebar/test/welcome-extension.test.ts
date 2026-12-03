import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import type { Pseudoterminal } from 'vscode';

const persistence = vi.hoisted(() => ({
  activations: 0,
  deactivations: 0,
  pending: undefined as Promise<(() => Promise<void>) | undefined> | undefined,
}));

const host = vi.hoisted(() => ({
  commandHandler: undefined as (() => void) | undefined,
  messageHandler: undefined as ((message: unknown) => Promise<void>) | undefined,
  disposeHandler: undefined as (() => void) | undefined,
  created: 0,
  revealed: 0,
  executed: [] as Array<{ command: string; arguments: unknown[] }>,
  html: '',
  webviewOutput: [] as Array<Record<string, unknown>>,
  panel: undefined as { iconPath?: { fsPath: string } } | undefined,
  terminalCreates: [] as Array<{ name: string; pty?: Pseudoterminal }>,
  terminals: [] as Array<{ name: string; show(preserveFocus?: boolean): void }>,
  terminalShows: [] as Array<{ name: string; preserveFocus?: boolean }>,
  terminalClaims: new Set<string>(),
}));

vi.mock('node:crypto', () => ({
  randomBytes: () => ({ toString: () => 'fixed-nonce-value' }),
}));

vi.mock('node:fs', () => ({
  openSync: (path: string) => {
    if (host.terminalClaims.has(path)) {
      const error = new Error('claimed') as NodeJS.ErrnoException;
      error.code = 'EEXIST';
      throw error;
    }
    host.terminalClaims.add(path);
    return 1;
  },
  closeSync: () => undefined,
  unlinkSync: (path: string) => { host.terminalClaims.delete(path); },
}));

vi.mock('../src/extension-persistence.ts', () => ({
  activateExtensionPersistence: () => {
    persistence.activations += 1;
    return persistence.pending ?? Promise.resolve(async () => { persistence.deactivations += 1; });
  },
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  EventEmitter: class {
    private listener: ((value: string) => void) | undefined;
    event = (listener: (value: string) => void) => { this.listener = listener; return { dispose() {} }; };
    fire(value: string) { this.listener?.(value); }
    dispose() { this.listener = undefined; }
  },
  Uri: {
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
      fsPath: [base.fsPath, ...parts].join('/'),
    }),
  },
  commands: {
    registerCommand: (_id: string, handler: () => void) => {
      host.commandHandler = handler;
      return { dispose() {} };
    },
    executeCommand: async (command: string, ...args: unknown[]) => {
      host.executed.push({ command, arguments: args });
    },
  },
  window: {
    get terminals() { return host.terminals; },
    createTerminal: (options: { name: string; pty?: Pseudoterminal }) => {
      host.terminalCreates.push(options);
      const terminal = {
        name: options.name,
        dispose() { options.pty?.close(); },
        show: (preserveFocus?: boolean) => {
          host.terminalShows.push({ name: options.name, preserveFocus });
        },
      };
      host.terminals.push(terminal);
      return terminal;
    },
    createWebviewPanel: () => {
      host.created += 1;
      const webview = {
        // Built-in web extensions can receive the extension CDN source and the
        // generic webview source as one CSP source-list. The welcome owns no
        // external resources, so that host value must never leave the panel blank.
        cspSource: 'https://codeflare.example/extensions/codeflare-welcome/ vscode-webview://codeflare',
        get html() { return host.html; },
        set html(value: string) { host.html = value; },
        postMessage: (message: Record<string, unknown>) => { host.webviewOutput.push(message); return Promise.resolve(true); },
        onDidReceiveMessage: (handler: (message: unknown) => Promise<void>) => {
          host.messageHandler = handler;
          return { dispose() { host.messageHandler = undefined; } };
        },
      };
      const panel = {
        webview,
        iconPath: undefined as { fsPath: string } | undefined,
        reveal: () => { host.revealed += 1; },
        dispose: () => host.disposeHandler?.(),
        onDidDispose: (handler: () => void) => {
          host.disposeHandler = handler;
          return { dispose() {} };
        },
      };
      host.panel = panel;
      return panel;
    },
  },
}));

import { activate, deactivate } from '../src/welcome-extension.ts';

afterEach(() => {
  vi.useRealTimers();
  delete process.env.CODEFLARE_SIDEBAR_AGENT;
  delete process.env.CODEFLARE_SESSION_WORKSPACE;
  delete process.env.CODEFLARE_OPENVSCODE_GENERATION;
  delete process.env.CODEFLARE_RUNTIME_ROOT;
  host.commandHandler = undefined;
  host.messageHandler = undefined;
  host.disposeHandler = undefined;
  host.created = 0;
  host.revealed = 0;
  host.executed = [];
  host.html = '';
  host.webviewOutput = [];
  host.panel = undefined;
  host.terminalCreates = [];
  host.terminals = [];
  host.terminalShows = [];
  host.terminalClaims.clear();
  persistence.activations = 0;
  persistence.deactivations = 0;
  persistence.pending = undefined;
});

test('REQ-IDE-016 AC3: welcome activation starts lazy extension persistence', () => {
  vi.useFakeTimers();
  const subscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);

  assert.equal(persistence.activations, 1);
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-042 AC2 + REQ-IDE-045 AC2: company reconciliation stays lazy and cannot delay the ready workbench', async () => {
  vi.useFakeTimers();
  persistence.pending = new Promise(() => undefined);
  const subscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
  await vi.runOnlyPendingTimersAsync();

  assert.equal(persistence.activations, 1);
  assert.equal(host.created, 1);
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-036 AC5: welcome deactivation flushes extension persistence', async () => {
  const subscriptions: Array<{ dispose(): void }> = [];
  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
  await deactivate();

  assert.equal(persistence.deactivations, 1);
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-048 AC4: VS Code activation reuses and focuses a surviving session-agent terminal', () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SESSION_WORKSPACE = 'vscode';
  host.terminals.push({
    name: 'Codeflare Session Agent',
    show: (preserveFocus?: boolean) => {
      host.terminalShows.push({ name: 'Codeflare Session Agent', preserveFocus });
    },
  });
  const subscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
  vi.runAllTimers();

  assert.deepEqual(host.terminalCreates, []);
  assert.deepEqual(host.terminalShows, [{
    name: 'Codeflare Session Agent',
    preserveFocus: false,
  }]);
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-048 AC4: restored terminal hydration wins before activation creates a replacement', () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SESSION_WORKSPACE = 'vscode';
  const subscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
  host.terminals.push({
    name: 'Codeflare Session Agent',
    show: (preserveFocus?: boolean) => {
      host.terminalShows.push({ name: 'Codeflare Session Agent', preserveFocus });
    },
  });
  vi.runAllTimers();

  assert.deepEqual(host.terminalCreates, []);
  assert.deepEqual(host.terminalShows, [{
    name: 'Codeflare Session Agent',
    preserveFocus: false,
  }]);
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-048 AC4: reconnect creates exactly one managed session-agent terminal', () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SESSION_WORKSPACE = 'vscode';
  const firstSubscriptions: Array<{ dispose(): void }> = [];
  const reconnectSubscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions: firstSubscriptions } as never);
  activate({ extensionUri: { fsPath: '/extension' }, subscriptions: reconnectSubscriptions } as never);
  vi.runAllTimers();

  assert.deepEqual(host.terminalCreates, [{ name: 'Codeflare Session Agent' }]);
  assert.deepEqual(host.terminalShows, [
    { name: 'Codeflare Session Agent', preserveFocus: false },
    { name: 'Codeflare Session Agent', preserveFocus: false },
  ]);
  for (const subscription of [...firstSubscriptions, ...reconnectSubscriptions]) subscription.dispose();
});

test('REQ-IDE-048 AC4: separate browser windows and server generations share one container-scoped terminal claim', () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SESSION_WORKSPACE = 'vscode';
  process.env.CODEFLARE_OPENVSCODE_GENERATION = '11111111-1111-4111-8111-111111111111';
  const firstSubscriptions: Array<{ dispose(): void }> = [];
  const secondSubscriptions: Array<{ dispose(): void }> = [];

  activate({ extensionUri: { fsPath: '/extension' }, subscriptions: firstSubscriptions } as never);
  vi.runAllTimers();
  host.terminals = [];
  process.env.CODEFLARE_OPENVSCODE_GENERATION = '22222222-2222-4222-8222-222222222222';
  activate({ extensionUri: { fsPath: '/extension' }, subscriptions: secondSubscriptions } as never);
  vi.runAllTimers();

  assert.deepEqual(host.terminalCreates, [{ name: 'Codeflare Session Agent' }]);
  for (const subscription of [...firstSubscriptions, ...secondSubscriptions]) subscription.dispose();
});

test('REQ-IDE-048 AC6: non-VS Code workspaces never create or focus an agent terminal', () => {
  vi.useFakeTimers();

  for (const workspace of [undefined, 'terminal', 'unknown']) {
    if (workspace === undefined) delete process.env.CODEFLARE_SESSION_WORKSPACE;
    else process.env.CODEFLARE_SESSION_WORKSPACE = workspace;
    const subscriptions: Array<{ dispose(): void }> = [];
    activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
    vi.runAllTimers();
    assert.deepEqual(host.terminalCreates, []);
    assert.deepEqual(host.terminalShows, []);
    for (const subscription of subscriptions) subscription.dispose();
  }
});

test('REQ-IDE-039 AC3: welcome panel uses the Codeflare brand icon', async () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SIDEBAR_AGENT = 'pi';
  const subscriptions: Array<{ dispose(): void }> = [];
  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);

  await vi.runOnlyPendingTimersAsync();
  assert.deepEqual(host.panel?.iconPath, { fsPath: '/extension/media/agent.svg' });
  for (const subscription of subscriptions) subscription.dispose();
});

test('REQ-IDE-024 AC1+AC4: every inventory opens one welcome editor with its fixed primary action', async () => {
  vi.useFakeTimers();
  const cases = [
    {
      kind: 'pi',
      command: 'workbench.action.chat.open',
      arguments: [{ query: '@codeflare ', isPartialQuery: true }],
    },
    { kind: 'claude', command: 'claude-vscode.sidebar.open', arguments: [] },
    { kind: 'none', command: 'workbench.view.explorer', arguments: [] },
  ];

  for (const expected of cases) {
    process.env.CODEFLARE_SIDEBAR_AGENT = expected.kind;
    const subscriptions: Array<{ dispose(): void }> = [];
    activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);

    assert.equal(host.created, 0);
    await vi.runOnlyPendingTimersAsync();
    assert.equal(host.created, 1);
    assert.match(host.html, /Codeflare/);
    const handleMessage = host.messageHandler;
    assert.ok(handleMessage);

    await handleMessage({ type: 'ignored' });
    assert.deepEqual(host.executed, []);
    await handleMessage({ type: 'primary' });
    assert.deepEqual(host.executed, [{
      command: expected.command,
      arguments: expected.arguments,
    }]);

    host.commandHandler?.();
    assert.equal(host.created, 1);
    assert.equal(host.revealed, 1);
    for (const subscription of subscriptions) subscription.dispose();
    host.commandHandler = undefined;
    host.messageHandler = undefined;
    host.disposeHandler = undefined;
    host.created = 0;
    host.revealed = 0;
    host.executed = [];
    host.html = '';
  }
});


test('REQ-IDE-065: Live Code terminal relays shared output and detaches on close', async () => {
  vi.useFakeTimers();
  process.env.CODEFLARE_SIDEBAR_AGENT = 'pi';
  process.env.CODEFLARE_SESSION_WORKSPACE = 'terminal';
  const subscriptions: Array<{ dispose(): void }> = [];
  activate({ extensionUri: { fsPath: '/extension' }, subscriptions } as never);
  try {
    await vi.runOnlyPendingTimersAsync();
    const receive = host.messageHandler!;
    await receive({ type: 'live-code-select', generation: 7 });
    const terminal = host.terminalCreates.find(item => item.name === 'Live Code Pi');
    assert.ok(terminal?.pty);
    const received: string[] = [];
    terminal.pty.onDidWrite(data => received.push(data));
    terminal.pty.open({ columns: 80, rows: 24 });
    const start = host.webviewOutput.pop();
    assert.equal(start?.type, 'live-code-start');
    assert.equal(start?.generation, 7);
    await receive({ type: 'live-code-output', token: start!.token, data: 'existing scrollback' });
    assert.deepEqual(received, ['existing scrollback']);
    terminal.pty.handleInput?.('new prompt\r');
    assert.deepEqual(host.webviewOutput.pop(), { type: 'live-code-input', bridge: 'fixed-nonce-value', token: start!.token, data: 'new prompt\r' });
    terminal.pty.close();
    assert.deepEqual(host.webviewOutput.pop(), { type: 'live-code-stop', bridge: 'fixed-nonce-value', token: start!.token });
    await receive({ type: 'live-code-output', token: start!.token, data: 'late output' });
    assert.deepEqual(received, ['existing scrollback']);
  } finally { for (const subscription of subscriptions) subscription.dispose(); }
});
