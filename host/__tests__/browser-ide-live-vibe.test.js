import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildWelcomePresentation, renderWelcomeHtml } from '../../openvscode/agent-sidebar/src/welcome.ts';
import { renderVscodeStandaloneRecovery } from '../../src/lib/vscode-standalone-recovery.ts';

const session = 'workspace1';
const origin = 'https://codeflare.example';
const key = `codeflare:ide-pi:${session}`;
const deepLink = `/api/pi-web/${session}/g/7/a/1e073b0b-f12e-4555-a38b-ef7553585cb4/?session=live`;

async function open({ status, hash = '#cf-pi=chat:7', managed = true, storageAvailable = true }) {
  const html = renderWelcomeHtml(buildWelcomePresentation('pi'), 'test-nonce', managed ? session : undefined);
  let stored = hash ? `${hash}:${Date.now()}` : null;
  const sessionStorage = { getItem(name) {
    if (!storageAvailable) throw new DOMException('Unavailable', 'SecurityError');
    return name === key ? stored : null;
  } };
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const requests = [];
  const messages = [];
  const sockets = [];
  class WebSocket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url) { this.url = url.href; sockets.push(this); }
    send(data) { this.sent.push(typeof data === 'string' ? JSON.parse(data) : new TextDecoder().decode(data)); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  let src = '';
  const frame = { hidden: true, sourceChanges: [],
    get src() { return src; },
    set src(value) { this.sourceChanges.push(value); src = value; },
    removeAttribute() { this.src = ''; },
  };
  const elements = { primary: new EventTarget(), 'live-vibe': frame, 'live-pi-status': { hidden: true }, 'welcome-content': { hidden: false } };
  document.getElementById = id => elements[id];
  const window = Object.assign(new EventTarget(), { origin, location: new URL('about:srcdoc') });
  window.top = window;
  window.parent = window;
  let revision = 0;
  const select = hash => {
    stored = hash ? `${hash}:${Date.now()}:${++revision}` : null;
    window.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: sessionStorage }));
  };
  const fetch = async (path, options) => {
    requests.push({ path, method: options?.method ?? 'GET' });
    return { ok: true, json: async () => status };
  };
  for (const script of html.matchAll(/<script nonce="test-nonce">([\s\S]*?)<\/script>/g)) {
    runInNewContext(script[1], { window, document, fetch, URL, AbortController, AbortSignal, DOMException, WebSocket, sessionStorage, TextEncoder, TextDecoder, ArrayBuffer, acquireVsCodeApi: () => ({ postMessage: value => messages.push(JSON.parse(JSON.stringify(value))) }) });
  }
  await new Promise(resolve => setImmediate(resolve));
  return { frame, requests, select, window, messages, sockets, welcome: elements['welcome-content'] };
}

test('REQ-IDE-066: IDE renders the current stock Vibe attachment without switching or starting Pi', async () => {
  const { frame, requests, select } = await open({ status: { phase: 'active', surface: 'chat', chatUrl: deepLink } });
  assert.deepEqual(requests, [{ path: `${origin}/api/pi-web/${session}/_switch?generation=7`, method: 'GET' }]);
  assert.equal(new URL(frame.src, origin).href, origin + deepLink);
  assert.equal(frame.hidden, false);
  select('#cf-pi=terminal:7');
  assert.equal(frame.src, '');
  assert.equal(frame.hidden, true);
});

test('a replaced Vibe selection refreshes once without remounting the existing attachment', async () => {
  const { frame, requests, select } = await open({ status: { phase: 'active', surface: 'chat', chatUrl: deepLink } });
  assert.equal(requests.length, 1);
  select('#cf-pi=chat:7');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2);
  assert.deepEqual(frame.sourceChanges, [origin + deepLink]);
  assert.equal(frame.src, origin + deepLink);
  assert.equal(frame.hidden, false);
});

test('REQ-IDE-066: refuses mismatched attachments and leaves dedicated IDE launches alone', async () => {
  for (const status of [
    { phase: 'active', surface: 'terminal', chatUrl: deepLink },
    { phase: 'opening', surface: 'chat', chatUrl: deepLink },
    { phase: 'complete', surface: 'chat', chatUrl: deepLink.replace('/g/7/', '/g/8/') },
    { phase: 'complete', surface: 'chat', chatUrl: 'https://unrelated.example' + deepLink },
  ]) {
    const { frame } = await open({ status });
    assert.equal(frame.hidden, true);
    assert.equal(frame.src, '');
  }
  const { requests } = await open({ status: {}, managed: false });
  assert.deepEqual(requests, []);
});


test('standalone recovery clears only the selected session before Welcome can read it', async () => {
  const sameTab = new Map([[key, '#cf-pi=chat:7'], ['codeflare:ide-pi:workspace2', '#cf-pi=terminal:7']]);
  const html = renderVscodeStandaloneRecovery(session, 'recovery-nonce');
  let workbench;
  runInNewContext(html.match(/<script nonce="recovery-nonce">([\s\S]*?)<\/script>/)[1], {
    sessionStorage: { removeItem: name => sameTab.delete(name) },
    location: { replace(path) {
      assert.equal(path, `/api/vscode/${session}/`);
      workbench = open({ status: { phase: 'active', surface: 'chat', chatUrl: deepLink }, hash: sameTab.get(key) ?? '' });
    } },
  });
  const { requests, frame, sockets } = await workbench;
  assert.deepEqual(requests, []);
  assert.equal(frame.hidden, true);
  assert.deepEqual(sockets, []);
  assert.equal(sameTab.get('codeflare:ide-pi:workspace2'), '#cf-pi=terminal:7');
});

test('leaves the ordinary editor welcome usable when attachment selection is unavailable', async () => {
  for (const options of [{ storageAvailable: false }, { hash: '' }]) {
    const { frame, requests, messages, sockets, welcome } = await open({ status: {}, ...options });
    assert.equal(welcome.hidden, false);
    assert.equal(frame.hidden, true);
    assert.deepEqual(requests, []);
    assert.deepEqual(messages, []);
    assert.deepEqual(sockets, []);
  }
});

test('REQ-IDE-065: browser relays existing PTY restore, output, and input for the selected Code terminal', async () => {
  const { requests, select, window, messages, sockets } = await open({ status: {}, hash: '#cf-pi=terminal:7' });
  const deliver = (data, originOverride = origin) => window.dispatchEvent(new MessageEvent('message', { data: { bridge: 'test-nonce', ...data }, origin: originOverride }));
  assert.deepEqual(messages, [{ type: 'live-code-select', generation: 7 }]);
  deliver({ type: 'live-code-start', token: 1, generation: 6 });
  deliver({ type: 'live-code-start', token: 1, generation: 7 }, 'https://unrelated.example');
  deliver({ type: 'live-code-start', token: 1, generation: 7, bridge: 'wrong' });
  assert.equal(sockets.length, 0);
  deliver({ type: 'live-code-start', token: 2, generation: 7 });
  assert.equal(sockets[0]?.url, 'wss://codeflare.example/api/terminal/workspace1-1/ws?attachGeneration=7');
  sockets[0].onmessage({ data: '{"type":"restore","state":"old scrollback"}' });
  const jsonOutput = '{"type":"progress","value":42}';
  sockets[0].onmessage({ data: new TextEncoder().encode(jsonOutput).buffer });
  sockets[0].onmessage({ data: '{"type":"unknown-control","data":"must not display"}' });
  sockets[0].onmessage({ data: 'unknown plain text must not display' });
  assert.deepEqual(messages.slice(1), [
    { type: 'live-code-output', token: 2, data: 'old scrollback' },
    { type: 'live-code-output', token: 2, data: jsonOutput },
  ]);
  const paste = 'quoted "long" text Ω\r'.repeat(100);
  deliver({ type: 'live-code-input', token: 2, data: paste });
  assert.deepEqual(sockets[0].sent, [paste]);
  sockets[0].close();
  select('#cf-pi=terminal:7');
  assert.equal(messages.filter(message => message.type === 'live-code-select').length, 2);
  deliver({ type: 'live-code-start', token: 3, generation: 7 });
  assert.equal(sockets.length, 2);
  select('');
  assert.equal(sockets[1].readyState, 3);
  assert.deepEqual(requests, []);
});
