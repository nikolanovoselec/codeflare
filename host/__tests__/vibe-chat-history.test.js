import assert from 'node:assert/strict';
import test from 'node:test';
import { historyBackfill } from '../../image/pi-web/codeflare-chrome/browser/index.js';

// Stock renders the button before updated() clears its non-reactive pending flag.
// A page with no visible replies need not cause any more renders of its own.
function fixture(start = 1966) {
  const requests = [];
  let hidden = true;
  const host = { sessionId: 'A', historyReady: true, messageStart: start, hasMore: true,
    requestUpdate() { button.disabled = host.loadMoreRequested; } };
  const chat = { clientHeight: 640, scrollHeight: 640, children: [],
    querySelectorAll: () => chat.children.flatMap(row => row.parts) };
  const doc = { documentElement: { hasAttribute: () => hidden }, defaultView: { getComputedStyle: () => ({ lineHeight: '20px', paddingTop: '0px', paddingBottom: '0px' }) } };
  const button = { disabled: false, click() {
    if (this.disabled) return;
    requests.push(host.messageStart);
    host.loadMoreRequested = true;
    host.loadingMore = true;
  } };
  const root = { host, ownerDocument: doc, querySelector: s => s === '.chat' ? chat : s.includes(':enabled') && button.disabled ? null : button };
  const fill = historyBackfill(root);
  function render(cursor, lines, { stale = false, records = 100, replies = 5, padding = 0 } = {}) {
    host.messageStart = cursor;
    host.hasMore = cursor > 0;
    host.loadingMore = false;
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
  return { host, chat, button, requests, fill, render, showEvents(value) { hidden = !value; } };
}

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
  h.render(4905, 1999, { stale: true });
  h.render(4805, 2000, { stale: true });
  assert.deepEqual(h.requests, [5305, 5205, 5105, 5005, 4905]);
  assert.equal(h.button.disabled, false, 'manual paging still works at the target');
});

test('REQ-AGENT-323 AC5: count visible text, not message padding or hidden events', () => {
  const h = fixture();
  h.render(1966, 1990, { records: 2200, replies: 20, padding: 24 });
  assert.deepEqual(h.requests, [1966]);
  h.render(1866, 2001);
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
  full.render(1966, 2000);
  assert.deepEqual(full.requests, []);
  full.chat.clientHeight = full.chat.scrollHeight;
  full.fill();
  assert.deepEqual(full.requests, [1966]);
});

test('REQ-AGENT-323 AC5: showing Events during backfill keeps manual retry available', () => {
  const h = fixture();
  h.render(1966, 150);
  h.showEvents(true);
  h.render(1966, 150, { stale: true }); // request failed after the toggle
  assert.deepEqual(h.requests, [1966]);
  h.button.click();
  assert.deepEqual(h.requests, [1966, 1966]);
  h.render(1866, 180, { stale: true });
  assert.equal(h.button.disabled, false);
  assert.deepEqual(h.requests, [1966, 1966], 'no automatic prepend while Events are shown');
  h.showEvents(false);
  h.fill();
  assert.deepEqual(h.requests, [1966, 1966, 1866]);
});

test('REQ-AGENT-323 AC5: only page a ready visible conversation with Events hidden', () => {
  const h = fixture();
  h.showEvents(true); h.render(1966, 5);
  h.showEvents(false); h.host.historyReady = false; h.fill();
  h.host.historyReady = true; h.chat.clientHeight = 0; h.fill();
  h.chat.clientHeight = 720; h.host.loadMoreRequested = true; h.fill();
  h.host.loadMoreRequested = false; h.host.loadingMore = true; h.fill();
  assert.deepEqual(h.requests, []);
  h.host.loadingMore = false; h.fill();
  h.host.sessionId = 'B'; h.render(1966, 10);
  assert.deepEqual(h.requests, [1966, 1966]);
});
