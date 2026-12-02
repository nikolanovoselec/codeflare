import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildWelcomePresentation, renderWelcomeHtml } from '../../openvscode/agent-sidebar/src/welcome.ts';

const session = 'workspace1';
const origin = 'https://codeflare.example';
const deepLink = `/api/pi-web/${session}/g/7/a/1e073b0b-f12e-4555-a38b-ef7553585cb4/?session=live`;

async function open({ status, hash = '#cf-pi=chat:7', managed = true }) {
  const html = renderWelcomeHtml(buildWelcomePresentation('pi'), 'test-nonce', managed ? session : undefined);
  const top = new EventTarget();
  top.location = new URL(`${origin}/api/vscode/${session}/${hash}`);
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
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const frame = { hidden: true, src: '', removeAttribute() { this.src = ''; } };
  const elements = { primary: new EventTarget(), 'live-vibe': frame, 'live-pi-status': { hidden: true }, 'welcome-content': { hidden: false } };
  document.getElementById = id => elements[id];
  const window = Object.assign(new EventTarget(), { top, parent: null, location: new URL(origin) });
  const fetch = async (path, options) => {
    requests.push({ path, method: options?.method ?? 'GET' });
    return { ok: true, json: async () => status };
  };
  for (const script of html.matchAll(/<script nonce="test-nonce">([\s\S]*?)<\/script>/g)) {
    runInNewContext(script[1], { window, document, fetch, URL, AbortController, AbortSignal, WebSocket, acquireVsCodeApi: () => ({ postMessage: value => messages.push(JSON.parse(JSON.stringify(value))) }) });
  }
  await new Promise(resolve => setImmediate(resolve));
  return { frame, requests, top, window, messages, sockets };
}

test('REQ-IDE-066: IDE renders the current stock Vibe attachment without switching or starting Pi', async () => {
  const { frame, requests, top } = await open({ status: { phase: 'active', surface: 'chat', chatUrl: deepLink } });
  assert.deepEqual(requests, [{ path: `${origin}/api/pi-web/${session}/_switch?generation=7`, method: 'GET' }]);
  assert.equal(new URL(frame.src, origin).href, origin + deepLink);
  assert.equal(frame.hidden, false);
  top.location.hash = '#cf-pi=terminal:7';
  top.dispatchEvent(new Event('hashchange'));
  assert.equal(frame.src, '');
  assert.equal(frame.hidden, true);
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


test('REQ-IDE-065: browser relays existing PTY restore, output, and input for the selected Code terminal', async () => {
  const { requests, top, window, messages, sockets } = await open({ status: {}, hash: '#cf-pi=terminal:7' });
  const deliver = data => window.dispatchEvent(new MessageEvent('message', { data, origin }));
  assert.deepEqual(messages, [{ type: 'live-code-select', generation: 7 }]);
  deliver({ type: 'live-code-start', token: 1, generation: 6 });
  assert.equal(sockets.length, 0);
  deliver({ type: 'live-code-start', token: 2, generation: 7 });
  assert.equal(sockets[0]?.url, 'wss://codeflare.example/api/terminal/workspace1-1/ws?attachGeneration=7');
  sockets[0].onmessage({ data: '{"type":"restore","state":"old scrollback"}' });
  sockets[0].onmessage({ data: 'live output' });
  assert.deepEqual(messages.slice(1), [
    { type: 'live-code-output', token: 2, data: 'old scrollback' },
    { type: 'live-code-output', token: 2, data: 'live output' },
  ]);
  deliver({ type: 'live-code-input', token: 2, data: 'prompt\r' });
  assert.deepEqual(sockets[0].sent, [{ type: 'data', data: 'prompt\r' }]);
  sockets[0].close();
  const retry = eventOrigin => top.dispatchEvent(new MessageEvent('message', {
    origin: eventOrigin, data: { type: 'codeflare:reattach-pi', intent: top.location.hash },
  }));
  retry('https://unrelated.example');
  assert.equal(messages.filter(message => message.type === 'live-code-select').length, 1);
  retry(origin);
  assert.equal(messages.filter(message => message.type === 'live-code-select').length, 2);
  deliver({ type: 'live-code-start', token: 3, generation: 7 });
  assert.equal(sockets.length, 2);
  top.location.hash = '';
  top.dispatchEvent(new Event('hashchange'));
  assert.equal(sockets[1].readyState, 3);
  assert.deepEqual(requests, []);
});
