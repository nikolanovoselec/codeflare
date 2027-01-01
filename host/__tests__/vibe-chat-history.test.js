import assert from 'node:assert/strict';
import test from 'node:test';
import { historyBackfill } from '../../image/pi-web/codeflare-chrome/browser/index.js';

// Stock renders the button before updated() clears its non-reactive pending flag.
// A page with no visible replies need not cause any more renders of its own.
function fixture(start = 1966, pending = {}) {
  const requests = [];
  let hidden = true;
  const controllers = new Set();
  const host = { sessionId: 'A', historyReady: true, onLoadMore() {}, messageStart: start, hasMore: true, ...pending,
    addController(c) { controllers.add(c); }, removeController(c) { controllers.delete(c); },
    requestLoadMore() {
      if (host.loadMoreRequested || host.loadingMore || !host.hasMore) return;
      requests.push(host.messageStart);
      host.loadMoreRequested = host.loadingMore = true;
    },
    requestUpdate() { button.disabled = host.loadMoreRequested; } };
  const chat = { clientHeight: 640, scrollHeight: 640, children: [],
    querySelectorAll: () => chat.children.flatMap(row => row.parts) };
  const doc = Object.assign(new EventTarget(), { hidden: false, documentElement: { hasAttribute: () => hidden }, defaultView: new EventTarget() });
  const button = { disabled: false, click() {
    if (this.disabled) return;
    root.dispatchEvent(Object.assign(new Event('click'), { button: 0 }));
    host.requestLoadMore();
  } };
  const root = Object.assign(new EventTarget(), { host, ownerDocument: doc,
    closest: selector => selector === '.history-load-button' ? button : null,
    querySelector: s => s === '.chat' ? chat : s.includes(':enabled') && button.disabled ? null : button });
  const fill = historyBackfill(root, () => fill());
  const update = () => { for (const controller of controllers) controller.hostUpdate?.(); };
  function nativeRequest(loading) {
    host.loadMoreRequested = true;
    host.loadingMore = loading;
    update(); // Lit commits the loading boundary without any click or fill frame.
  }
  function render(cursor, lines, { stale = false, records = 100, replies = 5, padding = 0 } = {}) {
    host.messageStart = cursor;
    host.hasMore = cursor > 0;
    host.loadingMore = false;
    update();
    button.disabled = stale;
    host.loadMoreRequested = false;
    chat.children = Array.from({ length: records }, (_, i) => {
      const height = i < replies ? lines * 20 / replies : 0;
      const part = { offsetHeight: height, shadowRoot: { querySelector: () => ({ offsetHeight: height }) } };
      return { matches: () => true, offsetHeight: height ? height + padding : 0, parts: [part] };
    });
    chat.scrollHeight = Math.max(640, 100 + lines * 20 + replies * padding);
    fill();
    // The disabled attribute change wakes the next layout pass, without user input.
    if (stale && !button.disabled) fill();
  }
  function background(value) {
    doc.hidden = value;
    doc.dispatchEvent(new Event('visibilitychange'));
  }
  return { host, chat, button, requests, fill, render, nativeRequest, background, window: doc.defaultView, showEvents(value) { hidden = !value; } };
}

test('REQ-AGENT-323 AC5: a suspended read cannot strand a sparse foreground tail at the same cursor', () => {
  for (const settleHidden of [true, false]) {
    const h = fixture(301);
    h.render(301, 3);
    h.background(true);
    if (settleHidden) h.render(301, 3, { stale: true });
    assert.deepEqual(h.requests, [301], 'no work in a hidden tab');
    h.background(false);
    if (!settleHidden) {
      assert.deepEqual(h.requests, [301], 'do not race an earlier request');
      h.render(301, 3, { stale: true });
    }
    assert.deepEqual(h.requests, [301, 301], 'same layout, no gesture or further render');
    h.render(201, 3, { records: 200, replies: 3 });
    h.render(101, 3, { records: 300, replies: 3 });
    h.render(1, 50, { records: 400 });
    assert.deepEqual(h.requests, [301, 301, 201, 101]);
    assert.ok(h.chat.scrollHeight > h.chat.clientHeight);
  }
});

test('REQ-AGENT-323 AC5: a refreshed bounded tail can reuse a previously successful cursor', () => {
  const h = fixture(301);
  h.render(301, 3);
  h.render(201, 60); // A prepend filled the viewport; no further request.
  h.background(true);
  h.render(301, 3); // A replacement snapshot discarded the older range.
  h.background(false);
  assert.deepEqual(h.requests, [301, 301]);
  h.render(201, 60);
  h.fill();
  assert.equal(h.requests.length, 2);
});

test('REQ-AGENT-323 AC5: visibility and page restoration remeasure the settled scrollport without retrying a real stall', () => {
  for (const restore of ['visibility', 'pageshow']) {
    const h = fixture();
    h.render(1966, 48);
    if (restore === 'visibility') h.background(true);
    h.chat.scrollHeight = h.chat.clientHeight;
    const resume = () => restore === 'visibility' ? h.background(false)
      : h.window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    resume();
    assert.deepEqual(h.requests, [1966]);
    h.render(1966, 3, { stale: true });
    h.background(true); resume(); h.background(false); h.fill();
    assert.deepEqual(h.requests, [1966], 'a settled failed page still needs manual retry');
    h.button.click();
    assert.deepEqual(h.requests, [1966, 1966]);
    h.fill.dispose();
    h.host.sessionId = 'other';
    h.host.loadingMore = h.host.loadMoreRequested = false;
    resume();
    assert.equal(h.requests.length, 2);
  }
});

test('REQ-AGENT-323 AC5: pre-ready or hidden native paging cannot consume the visible cursor', () => {
  for (const hidden of [true, false]) {
    const h = fixture();
    if (hidden) h.background(true);
    else h.host.historyReady = false;
    h.nativeRequest(true);
    h.render(1966, 4, { stale: true });
    assert.deepEqual(h.requests, []);
    h.host.historyReady = true;
    if (hidden) h.background(false);
    h.fill();
    assert.deepEqual(h.requests, [1966]);
    h.render(1966, 4, { stale: true });
    h.fill();
    assert.deepEqual(h.requests, [1966]);
  }
});

test('REQ-AGENT-323 AC5: a settled sparse page starts the next read on its first fill frame', () => {
  const h = fixture();
  h.render(1966, 25);
  h.host.messageStart = 1866;
  h.host.loadMoreRequested = h.host.loadingMore = false;
  h.button.disabled = true; // Last rendered before the native request settled.
  h.fill();
  assert.deepEqual(h.requests, [1966, 1866]);
  h.fill();
  assert.deepEqual(h.requests, [1966, 1866]);
  h.render(1866, 25, { stale: true });
  assert.equal(h.button.disabled, false);
  assert.deepEqual(h.requests, [1966, 1866], 'stalled cursor waits for manual retry');
});

test('REQ-AGENT-323 AC5: sparse history fills without scrolling', () => {
  const h = fixture(5305);
  h.render(5305, 6);
  h.fill();
  assert.deepEqual(h.requests, [5305]);
  h.render(5205, 12, { stale: true, records: 200, replies: 3 });
  assert.equal(h.chat.scrollHeight, h.chat.clientHeight);
  assert.deepEqual(h.requests, [5305, 5205]);
  h.render(5105, 12, { stale: true }); // all events on the earlier page
  h.render(5005, 104, { stale: true });
  assert.deepEqual(h.requests, [5305, 5205, 5105]);
  assert.equal(h.button.disabled, false, 'manual paging still works once scrollable');
});

test('REQ-AGENT-323 AC5: a scrollable opening needs no automatic request until resized', () => {
  const h = fixture();
  h.render(1966, 28);
  assert.deepEqual(h.requests, []);
  h.chat.clientHeight = h.chat.scrollHeight;
  h.fill();
  assert.deepEqual(h.requests, [1966]);
});

test('REQ-AGENT-323 AC5: stop at the beginning, on no progress, or with a full tail', () => {
  const short = fixture(12);
  short.render(12, 4); short.render(0, 9); short.fill();
  assert.deepEqual(short.requests, [12]);
  const failed = fixture();
  failed.render(1966, 3); failed.render(1966, 3, { stale: true }); failed.fill();
  assert.deepEqual(failed.requests, [1966]);
  failed.button.click(); // manual retry succeeds
  failed.render(1866, 9, { stale: true });
  assert.deepEqual(failed.requests, [1966, 1966, 1866]);
  const full = fixture();
  full.render(1966, 100);
  assert.deepEqual(full.requests, []);
  full.chat.clientHeight = full.chat.scrollHeight;
  full.fill();
  assert.deepEqual(full.requests, [1966]);
});

test('REQ-AGENT-323 AC5: showing Events during backfill keeps manual retry available', () => {
  const h = fixture();
  h.render(1966, 15);
  h.showEvents(true);
  h.render(1966, 15, { stale: true }); // request failed after the toggle
  assert.deepEqual(h.requests, [1966]);
  h.button.click();
  assert.deepEqual(h.requests, [1966, 1966]);
  h.render(1866, 18, { stale: true });
  assert.equal(h.button.disabled, false);
  assert.deepEqual(h.requests, [1966, 1966], 'no automatic prepend while Events are shown');
  h.showEvents(false);
  h.fill();
  assert.deepEqual(h.requests, [1966, 1966, 1866]);
});

test('REQ-AGENT-323 AC5: hiding Events never retries a stalled manual page at a new cursor', () => {
  const h = fixture();
  h.render(1966, 8);
  h.showEvents(true);
  h.render(1866, 10);
  h.button.click();
  h.render(1866, 10, { stale: true });
  h.showEvents(false);
  h.fill();
  assert.deepEqual(h.requests, [1966, 1866]);
  h.button.click();
  h.render(1766, 20);
  assert.deepEqual(h.requests, [1966, 1866, 1866, 1766]);
});

test('REQ-AGENT-323 AC5: only page a ready visible conversation with Events hidden', () => {
  const h = fixture();
  h.showEvents(true); h.render(1966, 5);
  h.showEvents(false); h.host.historyReady = false; h.fill();
  h.host.historyReady = true; h.chat.clientHeight = 0; h.fill();
  assert.deepEqual(h.requests, []);
  h.chat.clientHeight = 720; h.fill();
  h.host.sessionId = 'B'; h.render(1966, 10);
  assert.deepEqual(h.requests, [1966, 1966]);
});

test('REQ-AGENT-323 AC5: an in-flight native request that stalls needs manual retry even if its click was missed', () => {
  for (const flag of ['loadMoreRequested', 'loadingMore']) for (const onAttach of [true, false]) {
    const h = fixture(1966, { [flag]: onAttach });
    if (!onAttach) {
      h.showEvents(true);
      h.host[flag] = true;
      h.fill();
      h.showEvents(false);
    }
    h.render(1966, 6, { stale: true });
    h.fill();
    assert.deepEqual(h.requests, [], `${flag}, onAttach=${onAttach}`);
    h.button.click();
    assert.deepEqual(h.requests, [1966]);
    h.render(1866, 6, { stale: true });
    assert.deepEqual(h.requests, [1966, 1866], 'progress unblocks automatic paging');
  }
});

test('REQ-AGENT-323 AC5: native paging can start and settle between fill frames', () => {
  for (const loading of [false, true]) for (const shown of [false, true]) for (const progressed of [false, true]) {
    const h = fixture();
    h.showEvents(shown);
    h.nativeRequest(loading);
    h.render(progressed ? 1866 : 1966, 8, { stale: true });
    h.showEvents(false);
    h.fill();
    assert.deepEqual(h.requests, progressed ? [1866] : [], `loading=${loading}, Events=${shown}, progressed=${progressed}`);
    if (!progressed) {
      h.button.click();
      assert.deepEqual(h.requests, [1966], 'manual retry remains available');
    }
    h.fill.dispose();
  }
});

test('REQ-AGENT-323 AC5: prepend retains the current prompt and partial reply outside the raw history cache', async () => {
  const { clientFragment } = await import('../__fixtures__/pi-web-patches.mjs');
  const merge = clientFragment(`(function(a,r){try{let i=this.transcripts.mergeHistory(a,r);this.setState(i)}catch(e){this.reportSessionError(t,n,e,r)}})`,
    { location: { pathname: '/api/pi-web/fixture/' }, Kf: messages => messages });
  const messages = ['loaded reply', 'new prompt', 'streaming reply'];
  const current = { messagePageStart: 10, messagePageEnd: 11, messages };
  let result;
  const view = { getState: () => current, setState: next => { result = next; },
    transcripts: { mergeHistory: (_, page) => page } };
  merge.call(view, null, { messagePageStart: 9, messagePageEnd: 11, messages: ['earlier', 'loaded reply'] });
  assert.deepEqual(Array.from(result.messages), ['earlier', ...messages]);
  merge.call(view, null, { messagePageStart: 10, messagePageEnd: 11, messages: ['loaded reply'] });
  assert.deepEqual(Array.from(result.messages), messages);
  merge.call(view, null, { messagePageStart: 9, messagePageEnd: 10, messages: ['different range'] });
  assert.deepEqual(Array.from(result.messages), ['different range']);
});

test('REQ-AGENT-298 AC2: saving a reply during tool activity never paints its Markdown source', async () => {
  const { clientFragment } = await import('../__fixtures__/pi-web-patches.mjs');
  // Exercise the first paint, before the stock visibility queue can enhance it.
  const location = new URL('https://example.test/api/pi-web/chat/');
  const Text = clientFragment(`(class {
    willUpdate(e){(this.replacing=!this.text.startsWith(this.displayedText)||e.has(\`intentKey\`),this.preserveDeferredLayout=this.content===void 0||this.replacing||!e.has(\`text\`))}connectedCallback(){}
    closest(selector){return selector.includes(this.role)}
    formatMarkdown(){this.phase='preview';if(this.content===undefined)this.showMarkdown()}
    showMarkdown(){this.displayedText=this.text;this.content=this.text.replaceAll('**','');this.replacing=false}
    paint(){return this.replacing ? this.text : this.content}
  })`, { location });
  for (const role of ['user', 'assistant', 'codeflare-workflow-result']) {
    const initial = Object.assign(new Text(), { role, displayedText: '', text: '**First frame**' });
    initial.willUpdate(new Set(['intentKey', 'text']));
    assert.equal(initial.paint(), 'First frame', 'first visible ' + role + ' message');
    const part = Object.assign(new Text(), { role, displayedText: '**Saved** reply', text: '**Saved** reply', content: 'Saved reply' });
    part.willUpdate(new Set(['intentKey']));
    assert.equal(part.paint(), 'Saved reply', role);
    if (role === 'assistant') {
      // A stream can still have unenhanced trailing text at the save boundary.
      part.text += ' ends **here**';
      part.willUpdate(new Set(['intentKey', 'text']));
      assert.equal(part.paint(), 'Saved reply ends here');
    }
    part.text = '**Corrected** in place';
    part.willUpdate(new Set(['text']));
    assert.equal(part.paint(), 'Corrected in place', 'non-prefix change on the same part');
    part.text = 'Different reply';
    part.willUpdate(new Set(['intentKey', 'text']));
    assert.equal(part.paint(), 'Different reply');
  }
  const event = Object.assign(new Text(), { role: 'system', displayedText: '', text: '**Deferred**' });
  event.willUpdate(new Set(['intentKey', 'text']));
  assert.equal(event.paint(), '**Deferred**');
  location.pathname = '/';
  const standalone = Object.assign(new Text(), { role: 'assistant', displayedText: '**Stock**', text: '**Stock**', content: 'Stock' });
  standalone.willUpdate(new Set(['intentKey']));
  assert.equal(standalone.paint(), '**Stock**');
});

test('REQ-AGENT-323 AC5: a coalesced load releases the pager even without a loading render', async () => {
  const { clientFragment } = await import('../__fixtures__/pi-web-patches.mjs');
  const View = clientFragment('(class {requestLoadMore(){this.loadMoreRequested||!this.hasMore||this.loadingMore||this.onLoadMore===void 0||(this.loadMoreRequested=!0,this.onLoadMore())}})',
    { location: { pathname: '/api/pi-web/chat/' }, Event });
  const view = new View();
  const requests = [];
  const ready = [];
  Object.assign(view, { sessionId: 'large', messageStart: 9211, hasMore: true,
    requestUpdate() {}, dispatchEvent(e) { ready.push(e.type); },
    async onLoadMore() { requests.push(this.messageStart); this.messageStart -= 100; } });
  view.requestLoadMore();
  view.requestLoadMore();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, [9211]);
  assert.equal(view.loadMoreRequested, false);
  assert.ok(ready.includes('codeflare-transcript-readiness'));
  view.requestLoadMore();
  view.sessionId = 'other';
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.loadMoreRequested, true, 'old completion must not unlock the next session');
});

test('REQ-AGENT-323 AC5: progress while still loading does not mark the next cursor stalled', () => {
  const h = fixture(9211);
  h.render(9211, 5);
  h.host.messageStart = 9111;
  h.nativeRequest(true);
  h.fill();
  h.render(9111, 5, { stale: true });
  h.render(9011, 15, { stale: true });
  h.render(8911, 1200, { stale: true });
  assert.deepEqual(h.requests, [9211, 9111, 9011]);
  assert.equal(h.button.disabled, false);
});

test('REQ-AGENT-323 AC5: readiness before the pager callback does not consume the first cursor', () => {
  const h = fixture(9211, { onLoadMore: undefined });
  h.render(9211, 5);
  assert.deepEqual(h.requests, []);
  h.host.onLoadMore = () => {};
  h.fill();
  assert.deepEqual(h.requests, [9211]);
});
