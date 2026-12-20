import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import chrome, { changeEventsVisibility, observeHistoryPosition } from '../../image/pi-web/codeflare-chrome/browser/index.js';

// Model the scrollport, not a particular font or a fixed-height loading label.
// The mounted Chromium cases exercise the pinned Lit view and scroll controller.
function conversation({ following = false, headerHeight = 70, saved = true, Native, mount } = {}) {
  let content = 2000, top = following ? 1500 : 400, events = 0, tail = 0, header, controller;
  const chat = {
    clientHeight: 500,
    get scrollHeight() { return Math.max(this.clientHeight, content + events + tail + header.getBoundingClientRect().height - headerHeight); },
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.round(Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value))); },
    getBoundingClientRect: () => ({ top: 100, bottom: 600 }),
    querySelector: () => saved ? rows[0] : null,
    querySelectorAll: () => rows,
  };
  function boundary(height) {
    return { style: {}, getBoundingClientRect: () => ({ height: Math.max(height, parseFloat(header.style.minHeight) || 0) }) };
  }
  header = boundary(headerHeight);
  const rows = [0, 385, 600, 1500].map((y, i) => ({
    isConnected: true,
    dataset: saved ? { scrollAnchorId: String(i) } : {},
    getBoundingClientRect() {
      const at = 100 + y + (i ? events : 0) + content - 2000 + header.getBoundingClientRect().height - headerHeight - top;
      return { top: at, bottom: at + 175, height: 175 };
    },
  }));
  const offset = () => rows[1].getBoundingClientRect().top - 100;
  const gap = () => chat.scrollHeight - top - chat.clientHeight;
  const frames = new Set();
  const flush = () => {
    for (const frame of [...frames]) if (frames.delete(frame)) frame();
  };
  const flow = Native ? new Native({
    getScroller: () => chat, getScopeKey: () => host.sessionId, getAnchors: () => rows,
    getBehaviors: () => ({ anchorPrepends: true, followTail: true }), getOpenForm: () => undefined,
  }, { request(frame) { frames.add(frame); return frame; }, cancel(frame) { frames.delete(frame); } }) : {
    followingLive: following,
    tail: { recordScrollBaseline() {} },
    commitViewport(change) {
      if (change.kind === 'layout') chat.scrollTop = change.top;
      else if (change.kind === 'tail') chat.scrollTop = chat.scrollHeight;
      else throw Error('unexpected navigation');
    },
    beforeRender({ prepend }) {
      if (prepend && saved) this.prepend = { mode: 'anchor', anchorId: '1', offset: offset() };
    },
    afterRender() { if (this.prepend || this.follow) frames.add(this.frame); },
    frame: () => flow.flushViewport(),
    onUpIntent() { this.followingLive = false; this.follow = this.prepend = undefined; this.cancelFrame(); },
    cancelFrame() { frames.delete(this.frame); },
    scheduleFollow() { if (this.followingLive) this.follow = { form: false }; },
    flushViewport() {
      if (this.prepend) chat.scrollTop += offset() - this.prepend.offset;
      else if (this.follow && this.followingLive) chat.scrollTop = chat.scrollHeight;
      this.prepend = this.follow = undefined;
    },
  };
  let host = { scrollFlows: flow, sessionId: 'session', machineId: 'local', historyReady: true, messages: Array(50),
    loadingMore: false, messageStart: 400, hasMore: true, behaviors: { anchorPrepends: true },
    addController(c) { controller = c; }, removeController(c) { if (controller === c) controller = undefined; } };
  const root = Object.assign(new EventTarget(), { host, querySelector: s => s === '.chat' ? chat : header });
  const stop = mount ? mount(root, height => { events = height; }) : observeHistoryPosition(root);
  host = root.host;
  if (Native) {
    flow.afterRender({ sessionChanged: true });
    flush();
    if (!following) { flow.onUpIntent(); chat.scrollTop = 400; flow.onScroll(); }
  }
  async function render(loading, inserted = 0, streamed = 0, beforeCommit, advanced = inserted > 0) {
    host.loadingMore = loading;
    if (advanced) {
      host.messageStart -= 100;
      host.messages = [...Array(100), ...host.messages];
    }
    controller?.hostUpdate();
    flow.beforeRender({ sessionChanged: false, prepend: advanced });
    header = boundary(loading ? 47 : headerHeight);
    content += inserted;
    tail += streamed;
    controller?.hostUpdated();
    flow.afterRender({ sessionChanged: false, contentChanged: advanced, historyChanged: true, openedForm: false });
    beforeCommit?.();
    await Promise.resolve();
  }
  function reveal(height) {
    changeEventsVisibility(root, () => { events = height; chat.scrollTop = chat.scrollTop; });
  }
  return { chat, flow, render, reveal, offset, gap, host, stop, flush, scroll: () => root.dispatchEvent(new Event('scroll')) };
}

// The image has the real Pi Web 1.202612.4 client. Its controller is not an
// exported module. Load just that isolated class group, never the app entry or
// a user session. On bare Host runners the mounted client lives in Chromium CI.
const assets = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/client/assets/';
if (existsSync(assets)) {
  test('REQ-AGENT-323 AC5: embedded plugin and installed Pi Web scroll owner honor input, live turns, navigation and disposal', async t => {
    const bundle = readFileSync(assets + readdirSync(assets).find(name => /^main-.*\.js$/.test(name)), 'utf8');
    const start = bundle.indexOf('var g9=`pi-web:chat-scroll:');
    const end = bundle.indexOf(',z9=class{constructor(){this.previous=', start);
    if (start < 0 || end < 0) throw Error('Review the pinned Pi Web scroll fixture');
    const Native = runInNewContext(bundle.slice(start, end) + ';R9', {}, { timeout: 500 });
    const { parseHTML } = await import('/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');
    const { document, MutationObserver } = parseHTML('<html><body><pi-web-app></pi-web-app></body></html>');
    const lifetime = new AbortController();
    const globals = { document, MutationObserver, window: new EventTarget(), location: new URL('https://example.test/api/pi-web/'),
      ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} };
    globals.window.location = globals.location;
    const original = Object.getOwnPropertyDescriptors(globalThis);
    Object.assign(globalThis, globals);
    t.after(() => {
      lifetime.abort();
      for (const key of Object.keys(globals)) {
        if (original[key]) Object.defineProperty(globalThis, key, original[key]);
        else delete globalThis[key];
      }
    });
    const shell = document.querySelector('pi-web-app').attachShadow({ mode: 'open' });
    shell.innerHTML = '<main><app-mobile-main-tabs></app-mobile-main-tabs><chat-view></chat-view></main>';
    const tabs = shell.querySelector('app-mobile-main-tabs').attachShadow({ mode: 'open' });
    tabs.innerHTML = '<div class="mobile-tabs-frame"><div class="mobile-tabs"></div></div>';
    const h = conversation({ Native, mount(root, resizeEvents) {
      const view = Object.assign(shell.querySelector('chat-view'), root.host);
      root.host = view;
      const shadow = view.attachShadow({ mode: 'open' });
      shadow.querySelector = root.querySelector;
      root.querySelector('.chat').children = [];
      const page = document.documentElement;
      const toggle = page.toggleAttribute.bind(page);
      page.toggleAttribute = (name, value) => {
        if (name === 'data-codeflare-events-hidden') resizeEvents(value ? 0 : 116);
        return toggle(name, value);
      };
      chrome.activate({ lifetimeSignal: lifetime.signal });
      return () => lifetime.abort();
    } });
    const initial = h.offset();
    await h.render(true);
    assert.equal(h.offset(), initial);
    // Start the gesture with the request still in flight, then continue it
    // in the first input task after insertion but before the paint callback.
    h.flow.onUpIntent();
    h.chat.scrollTop -= 12;
    h.flow.onScroll();
    await h.render(false, 300);
    assert.equal(h.offset(), initial + 12);
    h.flow.onUpIntent();
    h.chat.scrollTop -= 24;
    h.flow.onScroll();
    h.flush();
    assert.equal(h.offset(), initial + 36);
    const events = tabs.querySelector('[aria-label="Events"]');
    events.click();
    assert.equal(events.getAttribute('aria-pressed'), 'true');
    assert.equal(h.offset(), initial + 36);
    events.click();
    assert.equal(h.offset(), initial + 36);
    // A synchronous input callback can also interrupt the pending adjustment
    // before Lit yields, not only after the microtask checkpoint.
    await h.render(false, 175, 0, () => {
      h.flow.onUpIntent();
      h.chat.scrollTop -= 25;
      h.flow.onScroll();
    });
    h.flush();
    assert.equal(h.offset(), initial + 61);
    await h.render(false, 150, 0, () => h.flow.jumpToTop());
    assert.equal(h.chat.scrollTop, 0);
    await h.render(false, 150, 0, () => h.flow.jumpToEnd());
    h.flush();
    assert.equal(h.gap(), 0);
    const turn = [{ role: 'user', parts: [{ type: 'text', text: 'Prompt' }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'Streaming reply' }] }];
    h.host.messages.push(...structuredClone(turn));
    await h.render(false, 120, 55);
    assert.equal(h.gap(), 0, 'same microtask, before animation frames');
    assert.deepEqual(h.host.messages.filter(Boolean), turn);
    h.flush();
    assert.equal(h.gap(), 0);
    h.flow.onUpIntent();
    h.chat.scrollTop -= 50;
    h.flow.onScroll();
    await h.render(false, 200, 0, () => h.flow.dispose());
    h.flush();
    assert.equal(h.gap(), 250, 'a retired view cannot apply delayed scroll work');
  });
}

test('REQ-AGENT-292 AC6: keyboard reopen restores only browser-clamped distance, not stale reading positions', async t => {
  const original = globalThis.ResizeObserver;
  const listeners = new Set();
  globalThis.ResizeObserver = class {
    constructor(notify) { this.notify = notify; }
    observe() { listeners.add(this.notify); }
    disconnect() { listeners.delete(this.notify); }
  };
  t.after(() => {
    if (original) globalThis.ResizeObserver = original;
    else delete globalThis.ResizeObserver;
  });
  for (const action of ['reopen', 'scroll', 'new chat', 'restore', 'follow', 'dispose', 'fits entirely', 'live append', 'backfill', 'events', 'events below', 'events between', 'zero height']) {
    const h = conversation();
    const resize = height => {
      h.chat.clientHeight = height;
      h.chat.scrollTop = h.chat.scrollTop; // The browser clamps to the shorter range before observation.
      for (const notify of listeners) notify([]);
    };
    if (action === 'events between') {
      h.reveal(116);
      resize(1500);
      resize(2000);
      assert.equal(h.chat.scrollTop, 116);
      h.reveal(0);
      h.scroll();
      resize(1500);
      assert.equal(h.chat.scrollTop, 400, 'restore the original article even when another now starts the viewport');
      h.stop();
      continue;
    }
    if (action === 'events below') {
      // Put activity after the first visible article. Removing it changes the
      // available range, not the article's absolute position in the text.
      h.chat.scrollTop = 100;
      h.reveal(116);
      resize(1950);
      resize(2050);
      assert.equal(h.chat.scrollTop, 66);
      h.reveal(0);
      assert.equal(h.chat.scrollTop, 0);
      h.scroll();
      resize(1700);
      assert.equal(h.chat.scrollTop, 100, 'do not mistake a second clamp for text displacement');
      h.stop();
      continue;
    }
    if (action === 'fits entirely') {
      h.chat.scrollTop = 160;
      resize(1700);
      resize(2080);
      assert.equal(h.chat.scrollTop, 0);
      resize(2010);
      resize(1900);
      assert.equal(h.chat.scrollTop, 100, 'restore to the available range after overflow returns');
      resize(1700);
      assert.equal(h.chat.scrollTop, 160, 'recover the original position, not the end');
      h.stop();
      continue;
    }
    h.chat.scrollTop = 1370;
    resize(500);
    resize(690);
    resize(820);
    assert.equal(h.chat.scrollTop, 1180);
    if (action === 'zero height') {
      resize(0);
      resize(500);
      assert.equal(h.chat.scrollTop, 1370, 'transient zero height must not discard the paused reader');
      h.stop();
      continue;
    }
    if (action === 'backfill' || action === 'events') {
      if (action === 'backfill') {
        await h.render(true);
        await h.render(false, 300);
        h.flush();
      } else h.reveal(116);
      h.scroll(); // Layout adjustments also produce a native scroll event.
      resize(500);
      assert.equal(h.chat.scrollTop, 1370 + (action === 'backfill' ? 300 : 116), 'the same text survives a layout change');
      assert.equal(h.flow.followingLive, false);
      h.stop();
      continue;
    }
    if (action === 'live append') {
      await h.render(false, 0, 40);
      assert.equal(h.chat.scrollTop, 1180, 'a stream must not move the clamped reader');
      resize(710);
      assert.equal(h.chat.scrollTop, 1330, 'use the new range without following');
      resize(500);
      assert.equal(h.chat.scrollTop, 1370);
      assert.equal(h.flow.followingLive, false);
      h.stop();
      continue;
    }
    if (action === 'scroll') h.chat.scrollTop -= 60;
    if (action === 'new chat') h.host.sessionId = 'new';
    if (action === 'restore') h.flow.restoration = {};
    if (action === 'follow') h.flow.followingLive = true;
    if (action === 'dispose') h.stop();
    resize(710);
    if (action === 'reopen') assert.equal(h.chat.scrollTop, 1290, 'use only the range available so far');
    resize(500);
    assert.equal(h.chat.scrollTop, action === 'reopen' ? 1370 : action === 'scroll' ? 1120 : 1180, action);
    h.stop();
  }
});

test('REQ-AGENT-323 AC5: thirteen hands-off pages keep the original text at every loading and settled frame', async () => {
  for (const headerHeight of [70, 114.5]) for (const hiddenOnly of [true, false]) {
    const h = conversation({ headerHeight });
    h.host.messageStart = 1400;
    const initial = h.offset();
    const stable = phase => {
      assert.ok(Math.abs(h.offset() - initial) <= 1, `${phase}: ${h.offset() - initial}px drift`);
      assert.equal(h.flow.followingLive, false);
    };
    for (let page = 1; page <= 13; page++) {
      await h.render(true);
      stable('loading ' + page);
      await h.render(false, hiddenOnly || page % 3 === 0 ? 0 : 78.4375, page === 10 ? 45 : 0, undefined, true);
      stable('arrival ' + page);
      h.flush();
      stable('settled ' + page);
    }
    assert.equal(h.host.messageStart, 100);
    h.stop();
  }
});

test('REQ-AGENT-323 AC5: repeated loading and stalled retries preserve the same text before a page arrives', async () => {
  for (const headerHeight of [70, 114.5]) {
    const h = conversation({ headerHeight });
    const initial = h.offset();
    for (const inserted of [0, 300, 300]) {
      await h.render(true);
      assert.equal(h.offset(), initial, 'the loading phase must not move existing text');
      await h.render(false, inserted);
      h.flush();
      assert.equal(h.offset(), initial);
    }
  }
});

test('REQ-AGENT-323 AC5: fractional page heights do not accumulate drift with or without a saved anchor ID', async () => {
  for (const saved of [true, false]) {
    const h = conversation({ saved });
    const initial = h.offset();
    for (let i = 0; i < 4; i++) {
      await h.render(true);
      await h.render(false, 300.4375);
      h.flush();
      assert.ok(Math.abs(h.offset() - initial) <= 1, `page ${i + 1}, saved=${saved}: ${h.offset() - initial}px drift`);
    }
  }
});

test('REQ-AGENT-323 AC5: scrolling after insertion but before the next animation frame keeps only the gesture', async () => {
  const h = conversation();
  const initial = h.offset();
  await h.render(false, 300);
  h.flow.onUpIntent();
  h.chat.scrollTop -= 36;
  h.flush();
  assert.equal(h.offset(), initial + 36);
});

test('REQ-AGENT-323 AC5: before the prepend settles, a gesture moves an unsaved reader by only the requested distance', async () => {
  const h = conversation({ saved: false });
  const initial = h.offset();
  await h.render(false, 175, 0, () => {
    h.flow.onUpIntent();
    h.chat.scrollTop -= 25;
  });
  h.flush();
  assert.equal(h.offset(), initial + 25);
});

test('REQ-AGENT-323 AC5: consecutive gestures travel the requested distance through fractional prepends', async () => {
  const h = conversation();
  const initial = h.offset();
  for (let i = 1; i <= 4; i++) {
    await h.render(false, 300.4375);
    h.chat.scrollTop += 12;
    assert.ok(Math.abs(h.offset() - initial + i * 12) <= 1, `gesture ${i}`);
  }
});

test('REQ-AGENT-323 AC5: earlier history and a simultaneous streamed reply keep the live tail aligned', async () => {
  const h = conversation({ following: true });
  await h.render(true);
  await h.render(false, 300, 80);
  h.flush();
  assert.equal(h.gap(), 0);
});

test('REQ-AGENT-325 AC1: revealing and hiding Events preserves a surviving message, not the old scrollTop', () => {
  const h = conversation();
  const initial = h.offset();
  h.reveal(116);
  assert.equal(h.offset(), initial);
  h.chat.scrollTop += 45;
  h.reveal(0);
  assert.equal(h.offset(), initial - 45);
});

test('REQ-AGENT-325 AC1: Events keep a following reader at the end but never override upward intent', () => {
  const h = conversation({ following: true });
  h.reveal(116);
  assert.equal(h.gap(), 0);
  h.flow.followingLive = false;
  h.chat.scrollTop -= 300;
  h.reveal(0);
  assert.equal(h.gap(), 300);
});

test('REQ-AGENT-323 AC5: session restore owns its viewport and a detached controller cannot reposition a new view', async () => {
  const h = conversation();
  h.flow.restoration = { scopeKey: 'session' };
  h.reveal(116);
  assert.equal(h.chat.scrollTop, 400);
  h.stop();
  await h.render(true);
  assert.equal(h.chat.scrollTop, 400);
});
