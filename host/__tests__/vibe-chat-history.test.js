import assert from 'node:assert/strict';
import test from 'node:test';
import { historyBackfill } from '../../image/pi-web/codeflare-chrome/browser/index.js';

// Model the stock pager, not an alternative history store. Every page includes
// hidden events; only the rendered height should count towards the target.
function fixture(start = 1966) {
  const requests = [];
  const messages = [];
  let hidden = true;
  const host = { sessionId: 'A', historyReady: true, messageStart: start, hasMore: true };
  const chat = { clientHeight: 640, scrollTop: 0, scrollHeight: 640, children: [] };
  const doc = { documentElement: { hasAttribute: () => hidden }, defaultView: { getComputedStyle: () => ({ lineHeight: '20px' }) } };
  const button = { click() { requests.push(host.messageStart); host.loadingMore = true; } };
  const root = { host, ownerDocument: doc, querySelector: s => s === '.chat' ? chat : button };
  const fill = historyBackfill(root);
  function render(cursor, lines) {
    host.messageStart = cursor;
    host.hasMore = cursor > 0;
    host.loadingMore = false;
    chat.children = Array.from({ length: 100 }, (_, i) => ({ matches: () => true, offsetHeight: i < 5 ? lines * 4 : 0 }));
    chat.scrollHeight = Math.max(640, 100 + lines * 20);
    messages.unshift(cursor);
    fill();
  }
  return { host, chat, messages, requests, fill, render, showEvents(value) { hidden = !value; } };
}

test('REQ-AGENT-323 AC5: sparse history fills without scrolling', () => {
  const h = fixture();
  h.render(1966, 21);
  h.fill();
  assert.deepEqual(h.requests, [1966]);
  h.render(1866, 21); // all events on the earlier page
  h.chat.scrollTop = 42;
  h.render(1766, 83);
  h.render(1666, 104);
  assert.deepEqual(h.requests, [1966, 1866, 1766]);
  assert.deepEqual(h.messages, [1666, 1766, 1866, 1966]);
  assert.equal(h.chat.scrollTop, 42);
});

test('REQ-AGENT-323 AC5: stop at the beginning, on no progress, or with a full tail', () => {
  const short = fixture(12);
  short.render(12, 4); short.render(0, 9); short.fill();
  assert.deepEqual(short.requests, [12]);
  const failed = fixture();
  failed.render(1966, 3); failed.host.loadingMore = false; failed.fill();
  assert.deepEqual(failed.requests, [1966]);
  const full = fixture();
  full.render(1966, 100);
  assert.deepEqual(full.requests, []);
  full.chat.clientHeight = full.chat.scrollHeight;
  full.fill();
  assert.deepEqual(full.requests, [1966]);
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
