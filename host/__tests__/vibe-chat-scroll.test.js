import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import chrome, { changeEventsVisibility, historyBackfill, observeHistoryPosition } from '../../image/pi-web/codeflare-chrome/browser/index.js';

// Model the scrollport, not a particular font or a fixed-height loading label.
// The mounted Chromium cases exercise the pinned Lit view and scroll controller.
function conversation({ following = false, headerHeight = 70, saved = true, Native, mount, position } = {}) {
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
    getBehaviors: () => ({ anchorPrepends: true, anchorEnhancements: true, followTail: true, rememberPosition: !!position }), getOpenForm: () => undefined,
  }, { request(frame) { frames.add(frame); return frame; }, cancel(frame) { frames.delete(frame); } }, {
    storage: { getItem: () => JSON.stringify(position) },
    saveScheduler: { setTimeout() {}, clearTimeout() {} },
  }) : {
    followingLive: following,
    tail: { recordScrollBaseline() {} },
    commitViewport(change) {
      if (change.kind === 'layout') chat.scrollTop = change.top;
      else if (change.kind === 'tail') chat.scrollTop = chat.scrollHeight;
      else throw Error('unexpected navigation');
    },
    beforeRender({ prepend }) {
      if (prepend && saved && chat.clientHeight) this.prepend = { mode: 'anchor', anchorId: '1', offset: offset() };
    },
    afterRender() { if (this.prepend || this.follow) frames.add(this.frame); },
    frame: () => flow.flushViewport(),
    onUpIntent() { this.followingLive = false; this.follow = this.prepend = undefined; this.cancelFrame(); },
    cancelFrame() { frames.delete(this.frame); },
    scheduleFollow() { if (this.followingLive) this.follow = { form: false }; },
    flushViewport() {
      if (this.prepend && chat.clientHeight) chat.scrollTop += offset() - this.prepend.offset;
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
    if (!position && !following) { flow.onUpIntent(); chat.scrollTop = 400; flow.onScroll(); }
  }
  async function render(loading, inserted = 0, streamed = 0, beforeCommit, advanced = inserted > 0, childHeight = 0) {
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
    if (childHeight) Promise.resolve().then(() => { content += childHeight; });
    controller?.hostUpdated();
    flow.afterRender({ sessionChanged: false, contentChanged: advanced, historyChanged: true, openedForm: false });
    beforeCommit?.();
    await Promise.resolve();
  }
  function reveal(height) {
    changeEventsVisibility(root, () => { events = height; chat.scrollTop = chat.scrollTop; });
  }
  // The pinned client drains live updates inside an animation frame. A
  // follow scheduled for the *next* frame leaves the current paint exposed.
  async function live(parts, above, below, interrupt) {
    host.messages = [...host.messages, ...parts];
    controller.hostUpdate();
    flow.beforeRender({ sessionChanged: false, prepend: false });
    content += above;
    tail += below;
    chat.scrollTop = Math.min(top, chat.scrollHeight - chat.clientHeight); // Browser clamp.
    controller.hostUpdated();
    flow.afterRender({ sessionChanged: false, contentChanged: true, historyChanged: true, openedForm: false });
    interrupt?.();
    await Promise.resolve();
  }
  const settle = (above, below) => { events += above; tail += below; };
  return { chat, flow, render, live, settle, reveal, offset, gap, host, stop, flush, scroll: () => root.dispatchEvent(new Event('scroll')) };
}

test('REQ-AGENT-357 AC3: live batches settle before paint without stealing a paused reader', async () => {
  const tool = { role: 'tool', parts: [{ type: 'toolExecution', toolName: 'read', status: 'running' }] };
  const image = { role: 'tool', parts: [{ type: 'image', mimeType: 'image/png', mediaId: 'a'.repeat(64) }] };
  const reply = textRow('A new line', 'assistant');
  for (const Native of existsSync(assets) ? [undefined, pinnedScrollOwner()] : [undefined]) {
    for (const following of [true, false]) {
      const h = conversation({ Native, following });
      const initial = h.offset();
      const stable = () => {
        assert.equal(h.flow.followingLive, following);
        assert.ok(Math.abs(following ? h.gap() : h.offset() - initial) <= 1,
          `following=${following}: gap ${h.gap()}, drift ${h.offset() - initial}`);
      };
      for (let i = 0; i < 4; i++) {
        for (const [part, above, below] of [[tool, 0, 0], [image, 0, 156], [reply, 20.375, 22], [tool, -12, 0]]) {
          await h.live([part], above, below);
          stable();
          h.flush();
          stable();
        }
      }
      const before = h.chat.scrollTop;
      await h.live([image], 0, 96, () => { h.flow.onUpIntent(); h.chat.scrollTop -= 35; });
      h.flush();
      assert.equal(h.flow.followingLive, false);
      assert.equal(h.chat.scrollTop, before - 35);
      h.stop();
    }
  }
});

test('REQ-AGENT-357 AC3: a nested image reaches its final size before the live frame paints', async () => {
  const picture = { role: 'user', parts: [{ type: 'image', mimeType: 'image/png', width: 1080, height: 620 }] };
  for (const following of [true, false]) for (const interrupt of [false, true]) {
    const h = conversation({ following });
    const initial = h.chat.scrollTop;
    // The transcript image mounts its own presentation in a child Lit update.
    // No ResizeObserver delivery or next animation frame is needed to follow it.
    await h.live([picture], 0, 44, () => queueMicrotask(() => {
      h.settle(0, 276);
      if (interrupt) { h.flow.onUpIntent(); h.chat.scrollTop -= 35; }
    }));
    assert.equal(h.chat.scrollTop, initial + (interrupt ? -35 : following ? 320 : 0));
    h.flush();
    assert.equal(h.chat.scrollTop, initial + (interrupt ? -35 : following ? 320 : 0));
    h.stop();
  }
});

test('REQ-AGENT-357 AC4: late row sizes keep the current image or live edge through successive tool updates', async t => {
  const original = globalThis.ResizeObserver;
  const observers = new Set();
  globalThis.ResizeObserver = class {
    targets = new Set();
    constructor(notify) { this.notify = notify; observers.add(this); }
    observe(target) { this.targets.add(target); }
    disconnect() { observers.delete(this); }
  };
  t.after(() => {
    if (original) globalThis.ResizeObserver = original;
    else delete globalThis.ResizeObserver;
  });
  const local = new URL('../../preseed/agents/pi/node_modules/linkedom/esm/index.js', import.meta.url);
  const { parseHTML } = await import(existsSync(local) ? local.href : '/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');
  for (const following of [false, true]) for (const markdown of [false, true]) {
    const { document } = parseHTML('<html><body><div class="chat"><article data-speaker="assistant"></article>'
      + '<article data-speaker="assistant"><pi-web-transcript-image></pi-web-transcript-image></article><article data-speaker="user"></article>'
      + '<article data-speaker="assistant"></article></div></body></html>');
    const list = document.querySelector('.chat');
    const [above, landmark, below, tail] = list.children;
    if (markdown) {
      landmark.className = 'msg assistant';
      landmark.dataset.speaker = 'assistant';
    }
    let aboveHeight = 175, rowHeight = 175, transcript;
    const h = conversation({ following, Native: existsSync(assets) ? pinnedScrollOwner() : undefined, mount(root) {
      transcript = root;
      const chat = root.querySelector('.chat');
      const boxes = chat.querySelectorAll();
      for (const [i, row] of [...list.children].entries()) {
        row.dataset.scrollAnchorId = String(i);
        row.getBoundingClientRect = () => {
          const box = boxes[i].getBoundingClientRect();
          const top = box.top + (i > 1 ? rowHeight - 175 : 0);
          const height = i === 0 ? aboveHeight : i === 1 ? rowHeight : box.height;
          return { top, bottom: top + height, height };
        };
      }
      Object.assign(chat, { children: list.children, querySelectorAll: selector => list.querySelectorAll(selector) });
      root.querySelector = s => s === '.chat' ? chat : null;
      return observeHistoryPosition(root);
    } });
    h.scroll();
    const start = landmark.getBoundingClientRect().top;
    const notify = (...rows) => {
      for (const observer of observers) {
        const changed = rows.filter(row => observer.targets.has(row));
        if (changed.length) observer.notify(changed.map(target => ({ target })));
      }
    };
    for (const [before, inside, after] of [[24, 0, 22], [0, 96, 0], [-16, 0, 18], [36, -96, 120]]) {
      if (before) h.flow.onContentLayoutChanging?.(above);
      if (markdown && inside) h.flow.onContentLayoutChanging?.(landmark);
      aboveHeight += before;
      rowHeight += inside;
      h.settle(before, inside + after);
      if (before || inside) h.flow.onViewportResize?.();
      // A Markdown update can schedule the native layout adjustment before
      // the browser delivers the corresponding resize observations.
      if (markdown) {
        transcript.dispatchEvent(new Event('content-layout-changed'));
        if (following) assert.equal(h.gap(), 0, 'a streaming paragraph settles before the native follow frame');
        h.flush();
      }
      notify(above, landmark, below, tail);
      assert.equal(following ? h.gap() : landmark.getBoundingClientRect().top - start, 0, `before paint: ${[following, before, inside, after]}`);
      h.flush();
      assert.equal(following ? h.gap() : landmark.getBoundingClientRect().top - start, 0);
    }
    h.flow.onUpIntent();
    h.chat.scrollTop -= 35;
    const moved = h.chat.scrollTop;
    h.settle(0, 96);
    notify(tail);
    h.flush();
    assert.equal(h.chat.scrollTop, moved, 'delayed sizing respects a gesture before scroll delivery');
    h.stop();
    const top = h.chat.scrollTop;
    h.settle(40, 100);
    notify(above, tail);
    assert.equal(h.chat.scrollTop, top);
  }
});

test('REQ-AGENT-357 AC4: a shrinking row above the reader can clamp scrollTop before scroll or resize delivery', async t => {
  const original = globalThis.ResizeObserver;
  let resize;
  globalThis.ResizeObserver = class {
    constructor(notify) { resize = () => notify([{ target: {} }]); }
    observe() {}
    disconnect() {}
  };
  t.after(() => { if (original) globalThis.ResizeObserver = original; else delete globalThis.ResizeObserver; });
  for (const scrollFirst of [true, false]) for (const gesture of [0, 25]) {
    const h = conversation();
    h.chat.scrollTop = 1490;
    h.scroll();
    const row = h.chat.querySelectorAll().at(-1);
    const before = row.getBoundingClientRect().top;
    h.settle(-300, 0);
    h.chat.scrollTop = h.chat.scrollTop; // The browser clamps first.
    if (gesture) h.chat.scrollTop -= gesture;
    if (scrollFirst) h.scroll();
    resize();
    h.scroll();
    h.flush();
    if (gesture) assert.equal(h.chat.scrollTop, 1200 - gesture);
    else assert.equal(row.getBoundingClientRect().top, before);
    assert.equal(h.flow.followingLive, false);
    h.stop();
  }
});

test('REQ-AGENT-297 AC4: a delayed next question never clamps the reader or bounces the live tail', async () => {
  for (const following of [false, true]) for (const end of ['next', 'result', 'session', 'interrupted', 'cancel']) {
    const h = conversation({ following, Native: existsSync(assets) ? pinnedScrollOwner() : undefined });
    const { host, chat, flow } = h;
    const dialog = { dialogId: 'native', codeflareQuestionId: 'managed', kind: 'select' };
    const card = { dialog, getBoundingClientRect: () => ({ height: 236 }),
      shadowRoot: { querySelector: () => ({ textContent: 'Pick a color' }) } };
    let open = card, slot;
    const find = chat.querySelector;
    chat.querySelector = selector => selector.includes('open-dialog-card') ? open : find(selector);
    chat.ownerDocument = { defaultView: { getComputedStyle: () => ({ marginBottom: '14px' }) },
      createElement: () => ({ style: {}, remove() { slot = undefined; } }) };
    chat.append = element => { slot = element; };
    const height = Object.getOwnPropertyDescriptor(chat, 'scrollHeight').get.bind(chat);
    Object.defineProperty(chat, 'scrollHeight', { get: () => height() + (open ? 250 : 0)
      + (slot ? parseFloat(slot.style.height) + parseFloat(slot.style.marginBottom) : 0) });
    host.status = { isStreaming: true };
    host.pendingDialogs = [dialog];
    host.closedDialogs = [];
    await h.render(false);
    chat.scrollTop = following ? 1750 : 1680;
    flow.onScroll?.();
    const before = chat.scrollTop;
    host.pendingDialogs = [];
    host.closedDialogs = [{ dialog, reason: end === 'cancel' ? 'cancelled' : 'answered' }];
    // The browser clamps immediately on the render without the old card.
    await h.render(false, 0, 0, () => { open = undefined; chat.scrollTop = Math.min(before, chat.scrollHeight - chat.clientHeight); });
    h.flush();
    if (end === 'cancel') assert.equal(chat.scrollHeight, 2000);
    else {
      assert.equal(chat.scrollTop, before, end + ': first paint without the old controls');
      host.closedDialogs = [];
      await h.render(false);
      h.flush();
      assert.equal(chat.scrollTop, before, end + ': dismissal callback before the next response');
      if (end === 'next') {
        host.pendingDialogs = [{ ...dialog, dialogId: 'next', kind: 'input' }];
        await h.render(false, 0, 0, () => { open = card; });
      } else if (end === 'result') {
        host.messages = [{ parts: [{ codeflareQuestionnaire: true, codeflareDialogIds: ['managed'] }] }];
        await h.render(false, 0, 250);
      } else if (end === 'session') {
        host.sessionId = 'new';
        await h.render(false);
      } else {
        host.status = { isStreaming: false };
        await h.render(false);
      }
      h.flush();
      if (end === 'next' || end === 'result') {
        assert.equal(chat.scrollTop, before);
        assert.equal(flow.followingLive, following);
        assert.equal(chat.scrollHeight, 2250, 'replacement occupies the slot once');
      } else assert.equal(chat.scrollHeight, 2000, 'no stale space after ' + end);
    }
    h.stop();
  }
});

// The image has the real Pi Web 1.202612.4 client. Its controller is not an
// exported module. Load just that isolated class group, never the app entry or
// a user session. On bare Host runners the mounted client lives in Chromium CI.
const assets = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/client/assets/';
function pinnedScrollOwner() {
  const bundle = readFileSync(assets + readdirSync(assets).find(name => /^main-.*\.js$/.test(name)), 'utf8');
  const start = bundle.indexOf('var g9=`pi-web:chat-scroll:');
  const end = bundle.indexOf(',z9=class{constructor(){this.previous=', start);
  if (start < 0 || end < 0) throw Error('Review the pinned Pi Web scroll fixture');
  return runInNewContext(bundle.slice(start, end) + ';R9', {}, { timeout: 500 });
}
if (existsSync(assets)) {
  test('REQ-AGENT-323 AC5: stock top paging cannot rearm on a short resumed page without embedded fill', () => {
    const Native = pinnedScrollOwner();
    const frames = new Set();
    const schedule = callback => { frames.add(callback); return callback; };
    const flush = () => {
      const current = [...frames];
      for (const callback of current) if (frames.delete(callback)) callback();
    };
    const chat = { scrollHeight: 640, clientHeight: 640, scrollTop: 0 };
    const doc = Object.assign(new EventTarget(), { defaultView: new EventTarget(), documentElement: { hasAttribute: () => true } });
    const reads = [];
    const host = { sessionId: 'foreground', machineId: 'local', historyReady: true, messageStart: 301, hasMore: true,
      addController() {}, removeController() {}, onLoadMore() {}, requestLoadMore() { reads.push(host.messageStart); host.loadingMore = true; } };
    const root = Object.assign(new EventTarget(), { host, ownerDocument: doc, querySelector: s => s === '.chat' ? chat : {} });
    const flow = new Native({ getScroller: () => chat, getBehaviors: () => ({ automaticHistory: true }), getScopeKey: () => host.sessionId,
      isLoadingMore: () => host.loadingMore, hasMore: () => host.hasMore, canRequestEarlier: () => true,
      requestEarlier: () => host.requestLoadMore() }, { request: schedule, cancel: frame => frames.delete(frame) });
    flow.afterRender({ sessionChanged: true }); flush();
    assert.deepEqual(reads, [301]);
    const fill = historyBackfill(root, () => schedule(fill));
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    host.loadingMore = false;
    flow.afterRender({ historyChanged: true }); flow.onViewportResize(); flush();
    assert.deepEqual(reads, [301], 'native rendering and resizing alone did not request another page');
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    flush();
    assert.deepEqual(reads, [301, 301]);
    fill.dispose(); flow.dispose();
  });

  test('REQ-AGENT-357 AC1: embedded plugin and installed Pi Web scroll owner honor input, live turns, navigation and disposal', async t => {
    const Native = pinnedScrollOwner();
    // Label the comparison with the current reading contracts; the assertions
    // below measure browser behavior and are independent of their wording.
    const spec = new URL('../../sdd/spec/agents.md', import.meta.url);
    if (existsSync(spec)) {
      const sections = readFileSync(spec, 'utf8').split('### REQ-AGENT-');
      for (const [id, ac] of [[292, 6], [357, 1], [357, 2], [325, 1]]) {
        const section = sections.find(text => text.startsWith(`${id}:`));
        const clause = section?.split('\n').find(line => line.startsWith(`${ac}. `));
        if (clause) t.diagnostic(`REQ-AGENT-${id} AC${clause.split('<!--')[0].trim()}`);
      }
    }
    // REQ-AGENT-357 AC1. Removing just the microtask (synchronous commit)
    // moved the 390px mounted landmark 24.375px before Lit children settled.
    // Individual removals on 1.202612.4: no native flush or no fractional
    // carry each drifted 1.3125px by page 3; no follow left an 80px gap;
    // no residual adjustment turned a 25px gesture into 325px. Recheck these
    // independently on upgrades. No frame cancellation or pending writes.
    // Compare the installed owner with only the measured loading reservation
    // and the remaining adjustments at identical geometry, one case at a time.
    const reserveHeader = root => {
      let height;
      const boundary = () => root.querySelector('.history-boundary');
      const controller = {
        hostUpdate() { height = root.host.loadingMore ? boundary().getBoundingClientRect().height : 0; },
        hostUpdated() { if (height) boundary().style.minHeight = height + 'px'; },
      };
      root.host.addController(controller);
      return () => root.host.removeController(controller);
    };
    for (const headerOnly of [true, false]) {
      const setup = { Native, headerHeight: 114.5, mount: headerOnly ? reserveHeader : undefined };
      const peaks = [];
      const probe = async (label, { saved = true, following = false, pages = 1, height = 300, streamed = 0, gesture = 0 }) => {
        const h = conversation({ ...setup, saved, following });
        const initial = h.offset();
        let peak = 0;
        for (let page = 1; page <= pages; page++) {
          await h.render(true);
          assert.ok(Math.abs(following ? h.gap() : h.offset() - initial) <= Math.max(peak, 1), 'loading header alone stays still');
          await h.render(false, height, streamed);
          if (gesture) {
            h.flow.onUpIntent();
            h.chat.scrollTop -= gesture;
            h.flow.onScroll();
          }
          h.flush();
          peak = Math.max(peak, Math.abs(following ? h.gap() : h.offset() - initial - gesture));
        }
        peaks.push(`${label} ${peak}px`);
        if (!headerOnly) assert.ok(peak <= 1, label);
        h.stop();
      };
      await probe('stationary', {});
      await probe('before-frame gesture', { gesture: 12 });
      await probe('concurrent output gap', { following: true, streamed: 80 });
      await probe('unsaved', { saved: false });
      await probe('fractional', { height: 300.4375, pages: 4 });
      t.diagnostic(`${headerOnly ? 'measured header only' : 'plugin'}: ${peaks.join(', ')}`);
    }
    // Leave the scheduled native frame intact in both runs. Suppress only
    // the early flush: the same residual and fractional corrections still run.
    const flushDrifts = [];
    for (const early of [false, true]) {
      const h = conversation({ Native });
      const initial = h.offset();
      let peak = 0;
      for (let i = 0; i < 4; i++) {
        await h.render(true);
        const control = !early && t.mock.method(h.flow, 'flushViewport', () => {});
        try { await h.render(false, 300.4375); }
        finally { if (control) control.mock.restore(); }
        h.flush();
        peak = Math.max(peak, Math.abs(h.offset() - initial));
      }
      flushDrifts.push(peak);
      if (early) assert.ok(peak <= 1);
      h.stop();
    }
    t.diagnostic(`Native prepend flush frame only/before paint: ${flushDrifts.join('/')}px`);
    // If the first native scroll event after a layout change comes from the
    // user reaching the end, stock must recognize it as deliberate follow.
    for (const change of ['events', 'keyboard']) {
      const follows = [];
      for (const withoutBaseline of [true, false]) {
        let resize;
        const original = globalThis.ResizeObserver;
        globalThis.ResizeObserver = class {
          constructor(cb) { resize = cb; }
          observe() {}
          disconnect() {}
        };
        let h;
        try { h = conversation({ Native, saved: false }); }
        finally {
          if (original) globalThis.ResizeObserver = original;
          else delete globalThis.ResizeObserver;
        }
        if (change === 'keyboard') {
          h.chat.scrollTop = 1370;
          h.flow.onScroll(); resize();
          h.chat.clientHeight = 820;
          h.chat.scrollTop = h.chat.scrollTop;
          h.flow.onScroll(); resize();
          h.chat.clientHeight = 500;
        }
        const control = withoutBaseline && t.mock.method(h.flow.tail, 'recordScrollBaseline', () => {});
        try {
          if (change === 'events') h.reveal(116);
          else resize();
        } finally { if (control) control.mock.restore(); }
        assert.equal(h.flow.followingLive, false);
        h.chat.scrollTop = h.chat.scrollHeight;
        h.flow.onScroll();
        follows.push(h.flow.followingLive);
        if (!withoutBaseline) assert.equal(h.flow.followingLive, true, change + ': user scroll to end resumes follow');
        h.stop();
      }
      t.diagnostic(`${change}: scroll to end follows without/with baseline: ${follows.join('/')}`);
    }
    // Check where restoration actually ends, not just that the plugin
    // leaves an outstanding request alone. The visible row starts at 385.
    for (const position of [{ mode: 'anchor', anchorId: '1', offset: -45 }, { mode: 'bottom' }]) {
      const restored = conversation({ Native, position });
      const check = () => {
        assert.equal(restored.flow.followingLive, position.mode === 'bottom');
        if (position.mode === 'bottom') assert.equal(restored.gap(), 0);
        else assert.equal(restored.offset(), position.offset);
      };
      check();
      await restored.render(true);
      await restored.render(false, 300, 80);
      restored.flush();
      check();
      restored.stop();
    }
    // A formatted child settles between the host update and its next paint.
    // Change only timing in the control, not the measured loader or controller.
    const drifts = [];
    for (const synchronous of [true, false]) {
      const h = conversation({ Native, saved: false });
      const initial = h.offset();
      await h.render(true);
      const inline = synchronous && t.mock.method(globalThis, 'queueMicrotask', callback => callback());
      let render;
      try { render = h.render(false, 300, 0, undefined, true, 24); }
      finally { if (inline) inline.mock.restore(); }
      await render;
      h.flush();
      const drift = h.offset() - initial;
      drifts.push(drift);
      if (!synchronous) assert.ok(Math.abs(drift) <= 1);
      h.stop();
    }
    t.diagnostic(`Deferred child geometry, inline/microtask: ${drifts.join('/')}px`);
    const live = conversation({ Native, saved: false, following: true });
    await live.render(false, 300);
    live.flow.onUpIntent();
    live.chat.scrollTop -= 25;
    live.flow.onScroll();
    live.flush();
    assert.equal(live.gap(), 25, 'unsaved live tail before the first frame');
    live.stop();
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
    const controls = document.createElement('nav');
    controls.className = 'chat-jumps';
    const jump = controls.appendChild(document.createElement('button'));
    const h = conversation({ Native, mount(root, resizeEvents) {
      const view = Object.assign(shell.querySelector('chat-view'), root.host);
      root.host = view;
      const shadow = view.attachShadow({ mode: 'open' });
      shadow.append(controls);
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
    h.chat.scrollTop = 25;
    h.flow.onScroll();
    await h.render(false, 300, 0, () => { h.flow.onUpIntent(); h.chat.scrollTop -= 25; });
    assert.equal(h.chat.scrollTop, 300, 'upward gesture reached the old top');
    await h.render(false, 150, 0, () => h.flow.jumpToTop());
    assert.equal(h.chat.scrollTop, 0, 'direct jump supersedes the pending correction');
    h.chat.scrollTop = 25;
    h.flow.onScroll();
    jump.addEventListener('click', () => h.flow.jumpToTop());
    await h.render(false, 150, 0, () => jump.click());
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
  const resizeFor = h => height => {
    h.chat.clientHeight = height;
    h.chat.scrollTop = h.chat.scrollTop; // The browser clamps before observer delivery.
    for (const notify of listeners) notify([]);
    return h.chat.scrollTop;
  };
  const owners = existsSync(assets) ? [undefined, pinnedScrollOwner()] : [undefined];
  // Chat can change height without any window or visualViewport event.
  // Compare the installed follow owner with and without the host signal.
  if (existsSync(assets)) {
    const gaps = [];
    for (const signal of [false, true]) {
      const h = conversation({ Native: owners[1], following: true });
      const resize = resizeFor(h);
      for (let i = 0; i < 4; i++) {
        if (signal) resize(810);
        else { h.chat.clientHeight = 810; h.chat.scrollTop = h.chat.scrollTop; }
        h.flush();
        if (signal) resize(500);
        else h.chat.clientHeight = 500;
        if (signal) assert.equal(h.gap(), 0, 'no exposed gap before the native frame runs');
        h.flush();
        assert.equal(h.flow.followingLive, true);
      }
      gaps.push(h.gap());
      h.stop();
    }
    t.diagnostic(`Element resize tail gap without/with signal: ${gaps.join('/')}px`);
    assert.equal(gaps[1], 0);
  }
  // A native command is absolute, unlike a swipe to the old top.
  for (const Native of owners) for (const saved of [false, true]) {
    if (Native) {
      const h = conversation({ Native, saved });
      const resize = resizeFor(h);
      await h.render(false, 300, 0, () => { h.flow.jumpToTop(); resize(0); });
      h.flush();
      resize(500);
      assert.equal(h.chat.scrollTop, 0, 'jump before collapse');
      h.stop();
    }
    for (const [shown, up, expected] of [[1800, 0, 700], [0, 300, 400], [0, 25, 791]]) {
      const h = conversation({ Native, saved });
      if (shown) h.reveal(shown);
      await h.render(false, 300, 0, () => {
        if (up) { h.flow.onUpIntent(); h.chat.scrollTop -= up; }
        h.reveal(shown ? 0 : 116);
      });
      h.flush();
      assert.equal(h.chat.scrollTop, expected, `Events during prepend, shown=${shown} up=${up}`);
      h.stop();
    }
  }
  // The pending version should behave like the same actions taken after
  // the prepend has settled. The physical scrollTop can lag by one page.
  for (const saved of [false, true]) for (const hide of [false, true]) {
    for (const up of [0, 25, 300]) {
      const positions = async pending => {
        const h = conversation({ saved });
        const resize = resizeFor(h);
        if (hide) { h.chat.scrollTop = 100; h.reveal(116); resize(1950); }
        const swipe = () => {
          if (!up) return;
          h.flow.onUpIntent();
          h.chat.scrollTop -= up;
          h.scroll();
        };
        const change = () => {
          if (hide) { h.reveal(0); swipe(); }
          else { swipe(); resize(2050); h.reveal(116); }
        };
        await h.render(false, hide ? 20 : 120, 0, pending ? change : undefined);
        if (!pending) change();
        h.flush();
        const path = [h.chat.scrollTop, resize(500)];
        h.stop();
        return path;
      };
      const settled = await positions(false);
      if (hide && up === 25) assert.deepEqual(settled, [45, 45]);
      if (!hide && up === 300) assert.deepEqual(settled, [70, 220]);
      assert.deepEqual(await positions(true), settled, `hide=${hide}, up=${up}`);
    }
  }
  // Zero client height need not mean display:none. The scroll event can
  // arrive after collapse, either side of insertion. A cross-row gesture
  // changes which text a later Events toggle should anchor.
  for (const saved of [false, true]) for (const during of [false, true]) {
    for (const up of [25, 300]) for (const events of [0, 116]) {
      const h = conversation({ saved });
      const resize = resizeFor(h);
      await h.render(true);
      const collapse = () => {
        h.flow.onUpIntent();
        h.chat.scrollTop -= up;
        resize(0);
        h.scroll();
      };
      if (!during) collapse();
      const page = during ? 120 : 300;
      await h.render(false, page, 0, () => {
        if (during) collapse();
        if (events) h.reveal(events);
      });
      h.flush();
      resize(500);
      assert.equal(h.chat.scrollTop, 400 + page - up + (up === 25 ? events : 0), `collapsed input, during=${during}, up=${up}, events=${events}`);
      h.stop();
    }
  }
  // Keep the entire pending measurement when a view disappears before commit.
  for (const Native of owners) for (const saved of [false, true]) {
    for (const following of [false, true]) for (const gesture of [25, 50]) for (const sampled of [true, false]) {
      const h = conversation({ Native, saved, following });
      const resize = resizeFor(h);
      await h.render(false, 300, 0, () => {
        h.flow.onUpIntent();
        h.chat.scrollTop -= gesture;
        if (sampled) h.scroll();
        resize(0);
      });
      h.flush();
      resize(500);
      assert.equal(h.chat.scrollTop, (following ? 1800 : 700) - gesture, `gesture before collapse, following=${following}`);
      assert.equal(h.flow.followingLive, false);
      h.stop();
    }
    for (const hidden of [false, true]) {
      const h = conversation({ Native, saved });
      const resize = resizeFor(h);
      await h.render(false, 120, 0, () => {
        resize(1900);
        assert.equal(h.chat.scrollTop, 220);
        h.reveal(116); // Below the exposed row, above the original one.
        if (hidden) resize(0);
      });
      h.flush();
      resize(1900);
      assert.equal(h.chat.scrollTop, 220, 'keep the exposed first row');
      resize(500);
      assert.equal(h.chat.scrollTop, 636, 'return to the original row');
      h.stop();
    }
    for (const gesture of [0, 25]) {
      const h = conversation({ Native, saved });
      const resize = resizeFor(h);
      h.chat.scrollTop = 1370;
      resize(500);
      await h.render(false, 120, 0, () => {
        resize(820);
        if (gesture) { h.flow.onUpIntent(); h.chat.scrollTop -= gesture; h.scroll(); }
        resize(0);
      });
      h.flush();
      resize(500);
      assert.equal(h.chat.scrollTop, gesture ? 1275 : 1490, `clamp before collapse, gesture=${gesture}`);
      h.stop();
    }
  }
  // A gesture before a clamp changes the position to recover. After the
  // clamp, the newly visible text is the starting point for the gesture.
  for (const saved of [true, false]) for (const order of ['before', 'after', 'both']) {
    for (const [page, child] of [[0, 0], [120, 0], [120, 24], [120, 24.375]]) {
      const h = conversation({ saved });
      const resize = resizeFor(h);
      const up = () => { h.flow.onUpIntent(); h.chat.scrollTop -= 25; h.scroll(); };
      h.chat.scrollTop = 1370;
      resize(500);
      await h.render(false, page, 0, () => {
        if (order !== 'after') up();
        resize(820);
        if (order !== 'before') up();
      }, true, child);
      h.flush();
      const edge = Math.round(1180 + page + child);
      assert.equal(h.chat.scrollTop, order === 'before' ? edge : edge - 25, `${order}, page=${page}, child=${child}`);
      resize(500);
      assert.equal(h.chat.scrollTop, order === 'before' ? Math.round(1345 + page + child) : edge - 25, order + ' reopen');
      h.stop();
    }
  }
  // The keyboard may reopen before the scroll event is delivered. A
  // measurable gesture still takes priority over the old recovery point.
  for (const Native of owners) for (const saved of [false, true]) for (const sampled of [false, true]) {
    const h = conversation({ Native, saved });
    const resize = resizeFor(h);
    h.chat.scrollTop = 1370;
    resize(500);
    resize(820);
    await h.render(false, 300, 0, () => {
      h.flow.onUpIntent();
      h.chat.scrollTop -= 25;
      if (sampled) h.scroll();
      resize(500);
    });
    h.flush();
    assert.equal(h.chat.scrollTop, 1455, `gesture before reopen, sampled=${sampled}`);
    h.stop();
  }
  // One transaction spans the insertion, synchronous layout notifications
  // and deferred Lit children. Only an actual gesture moves the reader.
  for (const saved of [false, true]) for (const gesture of [0, 25]) {
    for (const effect of ['events', 'resize', 'both']) {
      const h = conversation({ saved });
      const initial = h.offset();
      await h.render(false, 300, 0, () => {
        if (effect !== 'resize') h.reveal(116);
        if (effect !== 'events') {
          h.chat.clientHeight = 820;
          for (const notify of listeners) notify([]);
        }
        if (gesture) { h.flow.onUpIntent(); h.chat.scrollTop -= gesture; }
      }, true, 24);
      h.flush();
      assert.equal(h.offset(), initial + gesture, `child after ${effect}, saved=${saved}, gesture=${gesture}`);
      h.stop();
    }
    const h = conversation({ saved });
    const resize = resizeFor(h);
    h.reveal(1800);
    assert.equal(h.chat.scrollTop, 2200);
    resize(0);
    h.reveal(0);
    assert.equal(h.chat.scrollTop, 2000, 'intermediate automatic clamp');
    await h.render(false, 600);
    h.flush();
    if (gesture) h.chat.scrollTop -= gesture;
    resize(500);
    assert.equal(h.chat.scrollTop, gesture ? 2000 - gesture : 1000, 'expansion after hidden clamp');
    h.stop();
  }
  // The pending prepend and a synchronous layout notification must have
  // the same outcome as completing the page before that notification.
  for (const saved of [false, true]) for (const change of ['events', 'clamp', 'reopen', 'events and gesture']) {
    const positions = async interrupted => {
      const h = conversation({ saved });
      const resize = resizeFor(h);
      const events = change.startsWith('events');
      h.chat.scrollTop = events ? 400 : 1370;
      resize(500);
      if (change === 'reopen') resize(820);
      const interrupt = () => {
        if (events) h.reveal(116);
        else resize(change === 'clamp' ? 820 : 500);
        if (change === 'events and gesture') {
          h.flow.onUpIntent();
          h.chat.scrollTop -= 25;
        }
      };
      await h.render(false, events ? 175 : 120, 0, interrupted ? interrupt : undefined);
      if (!interrupted) interrupt();
      h.flush();
      const first = events ? h.offset() : h.chat.scrollTop;
      resize(500);
      const result = [first, events ? h.offset() : h.chat.scrollTop];
      h.stop();
      return result;
    };
    const settled = await positions(false);
    assert.deepEqual(await positions(true), settled, `pending ${change}, saved=${saved}`);
    if (change === 'events') assert.deepEqual(settled, [-15, -15]);
    if (change === 'clamp') assert.deepEqual(settled, [1300, 1490]);
  }
  // At the original top the first row ends before the reading edge. The
  // same numerical top after hiding Events can fall inside that first row.
  // Reopening must recover the second row, even when the exposed top now
  // lies *after* the recovery coordinate because a reply expanded the range.
  const recovered = [];
  for (const Native of owners) for (const saved of [false, true]) for (const live of [0, 200]) for (const page of [0, 120]) {
    const h = conversation({ Native, saved });
    const resize = resizeFor(h);
    h.reveal(116);
    h.chat.scrollTop = 200;
    h.scroll();
    const initial = h.offset();
    assert.equal(initial, 301);
    resize(2000);
    if (live) await h.render(false, 0, live);
    for (let i = 0; i < 2; i++) {
      h.reveal(0);
      if (page) await h.render(false, page);
      h.reveal(116);
    }
    h.flush();
    resize(500);
    recovered.push(Math.abs(h.offset() - initial));
    assert.equal(h.offset(), initial, `recover original message, live=${live}, page=${page}`);
    h.stop();
  }
  t.diagnostic(`Keyboard recovery across Events toggles, prepends and live replies: ${recovered.length} cases, peak ${Math.max(...recovered)}px`);
  // Hiding the view cannot change which row an Events toggle anchors.
  // Cross the cases where Events are above both rows, between the exposed
  // and original rows, and below both. Compare the entire reopening path.
  for (const shown of [false, true]) for (const start of [100, 400, 1370]) {
    for (const height of [820, 1900, 2000, 2120]) {
      const positions = hidden => {
        const h = conversation({ saved: false });
        const resize = resizeFor(h);
        h.chat.scrollTop = start;
        if (shown) h.reveal(116);
        resize(500);
        resize(height);
        if (hidden) resize(0);
        h.reveal(shown ? 0 : 116);
        const path = [resize(height), resize(1500), resize(500)];
        h.stop();
        return path;
      };
      const visible = positions(false);
      assert.deepEqual(positions(true), visible, `Events shown=${shown} top=${start} height=${height}`);
      if (height === 1900 && !shown && start === 400) assert.deepEqual(visible, [100, 516, 516]);
      if (height === 2000 && shown && start === 400) assert.deepEqual(visible, [0, 400, 400]);
    }
  }
  // Collapse before the browser clamps, not only after. Include Events
  // changes with no pending load and a partial keyboard reopen.
  for (const change of ['events', 'prepend', 'both']) for (const height of [500, 820, 1050]) {
    const h = conversation({ saved: false });
    for (const row of h.chat.querySelectorAll()) {
      const rect = row.getBoundingClientRect;
      row.getBoundingClientRect = () => h.chat.clientHeight ? rect() : { top: 0, bottom: 0, height: 0 };
    }
    const resize = resizeFor(h);
    h.chat.scrollTop = 1370;
    h.scroll();
    if (change !== 'events') await h.render(true);
    resize(0);
    if (change !== 'prepend') h.reveal(116);
    if (change !== 'events') await h.render(false, 300, 40);
    const target = 1370 + (change === 'events' ? 0 : 300) + (change === 'prepend' ? 0 : 116);
    for (const next of [height, Math.min(height, 710), 500]) {
      resize(next);
      assert.equal(h.chat.scrollTop, Math.min(target, h.chat.scrollHeight - next), `${change} on return at ${next}`);
    }
    h.stop();
  }
  // A response can arrive while a retained view has a 0px scrollport or
  // no layout at all. The reply at the end must not count as a prepend.
  for (const saved of [false, true]) for (const collapsed of [true, false]) {
    for (const action of ['reopen', 'unclamped', 'gesture', 'session', 'machine', 'follow', 'dispose']) {
      const h = conversation({ saved });
      const resize = resizeFor(h);
      h.chat.scrollTop = 1370;
      resize(500);
      await h.render(true);
      if (action !== 'unclamped') resize(820);
      const current = h.chat.scrollTop;
      if (collapsed) {
        for (const row of h.chat.querySelectorAll()) {
          const rect = row.getBoundingClientRect;
          row.getBoundingClientRect = () => h.chat.clientHeight ? rect() : { top: 0, bottom: 0, height: 0 };
        }
      }
      resize(0);
      await h.render(false, 300, 40);
      h.flush();
      if (action === 'session') h.host.sessionId = 'another';
      if (action === 'machine') h.host.machineId = 'remote';
      if (action === 'gesture') h.chat.scrollTop = current - 80;
      if (action === 'follow') h.flow.followingLive = true;
      if (action === 'dispose') h.stop();
      resize(500);
      const expected = action === 'reopen' || action === 'unclamped' ? 1670 : action === 'gesture' ? current - 80 : current;
      if (action === 'follow') assert.equal(h.gap(), 0, 'deliberate follow wins over the hidden reader');
      else assert.equal(h.chat.scrollTop, expected, `0px prepend: ${action}, saved=${saved}, collapsed=${collapsed}`);
      h.stop();
    }
  }
  // The keyboard, a stream and the user's input can each win the race
  // with the next resize or scroll delivery. Check the whole ordering grid.
  for (const change of ['stream', 'prepend', 'events', 'gesture']) {
    for (const resizeFirst of [true, false]) for (const observed of [true, false]) {
      const h = conversation();
      const resize = height => {
        h.chat.clientHeight = height;
        h.chat.scrollTop = h.chat.scrollTop;
      };
      const notify = () => { for (const listener of listeners) listener([]); };
      h.chat.scrollTop = 1370;
      h.scroll();
      if (resizeFirst) resize(820);
      if (observed) notify();
      if (change === 'events') h.reveal(300);
      else if (change === 'stream') await h.render(false, 0, 40);
      else await h.render(false, 300, 0, change === 'gesture' ? () => {
        h.flow.onUpIntent();
        h.chat.scrollTop -= 25;
      } : undefined);
      if (observed) h.scroll();
      if (!resizeFirst) resize(820);
      notify();
      resize(500);
      notify();
      // A gesture after the clamp supersedes the former reading position.
      const expected = change === 'stream' ? 1370 : change === 'gesture' ? (resizeFirst ? 1455 : 1645) : 1670;
      assert.equal(h.chat.scrollTop, expected, `${change}: resizeFirst=${resizeFirst}, observed=${observed}`);
      assert.equal(h.flow.followingLive, false);
      h.stop();
    }
  }
  // At both layout boundaries test resize-before-scroll and scroll-before-
  // resize, with the old and new conversation sharing the same scrollTop.
  for (const change of ['prepend', 'events']) for (const scope of ['same', 'sessionId', 'machineId']) {
    const h = conversation();
    h.chat.scrollTop = 1370;
    h.scroll();
    h.chat.clientHeight = 820;
    h.chat.scrollTop = h.chat.scrollTop;
    assert.equal(h.chat.scrollTop, 1180);
    if (scope !== 'same') {
      h.scroll();
      h.host[scope] = 'new';
      await h.render(false);
    }
    if (change === 'prepend') await h.render(false, 300);
    else h.reveal(300);
    h.chat.clientHeight = 500;
    for (const notify of listeners) notify([]);
    assert.equal(h.chat.scrollTop, scope === 'same' ? 1670 : 1480, `${change}, ${scope}`);
    h.stop();
  }
  for (const action of ['reopen', 'scroll', 'new chat', 'restore', 'follow', 'dispose', 'fits entirely', 'live append', 'backfill', 'resize before scroll', 'keyboard cycles', 'fractional backfill', 'events', 'events below', 'events between', 'zero height']) {
    const h = conversation();
    const resize = resizeFor(h);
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
    if (action === 'resize before scroll') {
      await h.render(false, 300);
      assert.equal(h.chat.scrollTop, 1670);
      resize(820);
      assert.equal(h.chat.scrollTop, 1480);
      resize(500);
      assert.equal(h.chat.scrollTop, 1670, 'keyboard closed before the prepend scroll event');
      h.stop();
      continue;
    }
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
    if (action === 'keyboard cycles') {
      for (let cycle = 1; cycle <= 6; cycle++) {
        resize(820);
        await h.render(true);
        await h.render(false, 78.4375);
        h.flush();
        h.scroll();
        resize(500);
        const expected = 1370 + cycle * 78.4375;
        assert.ok(Math.abs(h.chat.scrollTop - expected) <= 1, `cycle ${cycle}: ${h.chat.scrollTop} vs ${expected}`);
      }
      h.stop();
      continue;
    }
    if (action === 'fractional backfill') {
      for (const height of [78.4375, 0, 0, 0]) {
        await h.render(true);
        await h.render(false, height, 0, undefined, true);
        h.flush();
        h.scroll();
      }
      resize(500);
      assert.ok(Math.abs(h.chat.scrollTop - 1448.4375) <= 1, `after hidden pages: ${h.chat.scrollTop}`);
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
    if (action === 'follow') assert.equal(h.gap(), 0, 'do not restore the old position over follow');
    else assert.equal(h.chat.scrollTop, action === 'reopen' ? 1370 : action === 'scroll' ? 1120 : 1180, action);
    h.stop();
  }
});

// Replace the DOM nodes even when their message content was retained. The
// assertion is about the original text's viewport position, not object shape.
async function checkReprojection(original, next, slot, added, rawCount = 100) {
  let controller, rows;
  const chat = { clientHeight: 500, scrollHeight: 2000, scrollTop: slot * 100 + 10, getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => rows,
    querySelector: selector => rows.find(row => selector === `:scope > article[data-index="${row.dataset.index}"]`) };
  const host = { messages: original, messageStart: 400, behaviors: { anchorPrepends: true },
    scrollFlows: { commitViewport(change) { chat.scrollTop = change.top; }, tail: { recordScrollBaseline() {} } },
    addController(c) { controller = c; }, removeController() {} };
  const render = () => host.messages.map((_, slot) => ({ isConnected: true, dataset: { index: String(host.messageStart + slot) },
    getBoundingClientRect() { const top = slot * 100 - chat.scrollTop; return { top, bottom: top + 100, height: 100 }; } }));
  rows = render();
  const stop = observeHistoryPosition(Object.assign(new EventTarget(), { host, querySelector: () => chat }));
  const before = rows[slot].getBoundingClientRect().top;
  host.messages = next;
  host.messageStart -= rawCount;
  controller.hostUpdate();
  rows.forEach(row => { row.isConnected = false; });
  rows = render();
  controller.hostUpdated();
  await Promise.resolve();
  assert.equal(rows[slot + added].getBoundingClientRect().top, before);
  stop();
}

const textRow = (text, role = 'user') => ({ role, parts: [{ type: 'text', text }] });
const turn = answer => [textRow('prompt'), textRow(answer, 'assistant')];

test('REQ-AGENT-357 AC1: an earlier page keeps the later text segment of a split assistant stream in view', async () => {
  const segment = text => ({ ...textRow(text, 'assistant'), streamId: 'live' });
  const tool = { role: 'tool', streamId: 'live', parts: [{ type: 'toolExecution', toolCallId: 'read' }] };
  const split = [segment('repeat'), tool, segment('repeat')];
  const earlier = textRow('earlier');
  await checkReprojection(split, [earlier, ...split.map(row => ({ ...row }))], 2, 1, 1);
  const clone = structuredClone(split);
  clone[2].parts[0].text += ' continued';
  await checkReprojection(split, [earlier, ...clone, ...turn('new reply')], 2, 1, 1);
  await checkReprojection(split, [earlier, ...clone], 0, 1, 1);
  // The notice is already visible when the reader pauses, not appended
  // during the prepend. Only the last assistant segment of 'live' grows.
  const notice = textRow('notice', 'system');
  const withNotice = [...split, notice];
  const updated = [earlier, ...clone, structuredClone(notice)];
  await checkReprojection(withNotice, updated, 2, 1, 1);
  await checkReprojection(withNotice, updated, 0, 1, 1);
});

test('REQ-AGENT-357 AC1: cloned unsaved rows survive a folded page, repeated text and concurrent output', async () => {
  const rows = (...texts) => texts.map(text => textRow(text));
  const repeated = rows('first', 'repeat', 'next', 'repeat', 'last');
  await checkReprojection(repeated, [...rows('repeat', 'earlier'), ...structuredClone(repeated), ...rows('new live prompt', 'reply')], 1, 2);
  const run = rows(...Array(5).fill('repeat'), 'last distinct');
  await checkReprojection(run, [textRow('repeat'), ...structuredClone(run), textRow('new reply')], 1, 1);
  const prior = turn('partial');
  const growing = turn('partial reply still streaming');
  await checkReprojection(prior, [textRow('earlier'), ...growing, textRow('new prompt')], 1, 1);
  await checkReprojection(prior, [textRow('earlier'), ...structuredClone(prior), ...turn('partial new reply')], 1, 1);
  await checkReprojection(prior, [textRow('earlier'), ...growing, ...turn('different reply')], 0, 1);
  await checkReprojection(prior, [...turn('partial'), prior[0], growing[1]], 1, 2);
  for (const slot of [0, 1]) {
    // Two plain records cannot prepend four projected text rows. An exact
    // repetition after the growing original must not win on text alone.
    await checkReprojection(prior, [...turn('earlier'), ...growing, ...turn('partial')], slot, 2, 2);
    // A single assistant record with an intervening tool call can split.
    const tool = { role: 'tool', parts: [{ type: 'toolExecution', toolCallId: 'one' }] };
    for (const prefix of [[textRow('earlier'), tool], [tool], [textRow('earlier'), tool, tool]]) {
      await checkReprojection(prior, [...prefix, ...growing, ...turn('partial')], slot, prefix.length, Math.min(2, prefix.length));
    }
    const split = [textRow('before', 'assistant'), tool, textRow('after', 'assistant')];
    await checkReprojection(prior, [...split, ...growing], slot, 3, 1);
    for (const prefix of [split, [...split, ...turn('earlier')], [...turn('earlier'), ...split]]) {
      await checkReprojection(prior, [...prefix, ...growing, ...turn('partial')], slot, prefix.length, prefix.length - 2);
    }
  }
  // Without a saved ID an entirely cloned snapshot can still carry time.
  const stamped = (answer, timestamp) => turn(answer).map(row => ({ ...row, meta: { timestamp } }));
  await checkReprojection(stamped('partial', '2026-01-02T00:00:00Z'), [
    ...stamped('partial', '2026-01-01T00:00:00Z'), ...stamped('partial reply', '2026-01-02T00:00:00Z'),
  ], 1, 2);
  for (const slot of [0, 1]) {
    await checkReprojection(stamped('partial', '2026-01-02T00:00:00Z'), [
      textRow('earlier'), ...stamped('partial reply', '2026-01-02T00:00:00Z'), ...turn('partial'),
    ], slot, 1);
  }
});

if (existsSync(assets)) {
  test('REQ-AGENT-357 AC1: pinned page merge keeps the growing live turn distinct from identical history', async () => {
    const { clientFragment } = await import('../__fixtures__/pi-web-patches.mjs');
    const bundle = readFileSync(assets + readdirSync(assets).find(name => /^main-.*\.js$/.test(name)), 'utf8');
    const from = bundle.indexOf('function Uf(e){let t=[];');
    const to = bundle.indexOf('var Cp={forkCancelled:', from);
    const events = bundle.indexOf('function mm(e,t){', to);
    const end = bundle.indexOf('function gm(e,t){', events);
    if (from < 0 || to < 0 || events < 0 || end < 0) throw Error('Review the pinned Pi Web projection fixture');
    const location = { pathname: '/api/pi-web/fixture/' };
    const { Uf, Kf, mm } = runInNewContext(bundle.slice(from, to) + bundle.slice(events, end) + ';({ Uf, Kf, mm })',
      { location }, { timeout: 500 });
    const merge = clientFragment('(function(a,r){try{let i=this.transcripts.mergeHistory(a,r);this.setState(i)}catch(e){this.reportSessionError(t,n,e,r)}})',
      { location, Uf, t: 0, n: 0 });
    // Identical plain text alone cannot tell an older duplicate from a new
    // prompt. Use the actual streaming and projection path, not a fabricated
    // identity hint. Neither turn has an entry ID, stream ID or timestamp.
    const previous = Uf(turn('partial'));
    const live = Kf(previous, 'assistant', ' reply');
    // Project the assistant record with the installed client as well. A
    // tool-only reply still separates two distinct user messages.
    const call = { type: 'toolCall', toolName: 'read', toolCallId: 'one' };
    const split = Uf([{ role: 'assistant', streamId: 'live', parts: [
      ...textRow('first').parts, call, ...textRow('last').parts,
    ] }]);
    const expanded = Kf(structuredClone(split), 'assistant', ' segment');
    await checkReprojection(split, Uf([textRow('earlier'), ...expanded]), 2, 1, 1);
    const interrupted = mm(split, { type: 'command.output', level: 'error', message: 'notice' });
    const continued = mm(interrupted, { type: 'assistant.delta', streamId: 'live', text: ' segment' });
    assert.equal(continued[2].parts[0].text, 'last segment');
    assert.equal(continued[3].role, 'system');
    await checkReprojection(interrupted, Uf([textRow('earlier'), ...continued]), 2, 1, 1);
    for (const parts of [[call], [call, { ...call, toolCallId: 'two' }], [call, ...textRow('done').parts]]) {
      const page = [textRow('earlier'), { role: 'assistant', parts }];
      const projection = Uf([...page, ...structuredClone(live), ...turn('partial')]);
      assert.equal(projection[1].role, 'tool');
      for (const slot of [0, 1]) await checkReprojection(previous, projection, slot, 1 + parts.length, page.length);
    }
    let next;
    merge.call({
      getState: () => ({ messagePageStart: 400, messagePageEnd: 402, messages: live }),
      transcripts: { mergeHistory: () => ({ messagePageStart: 398, messagePageEnd: 402 }) },
      setState: result => { next = result.messages; }, reportSessionError: (_, __, error) => { throw error; },
    }, null, { messages: turn('partial') });
    assert.deepEqual(Array.from(next, row => row.parts[0].text), ['prompt', 'partial', 'prompt', 'partial reply']);
    await checkReprojection(previous, next, 0, 2, 2);
    await checkReprojection(previous, next, 1, 2, 2);
  });
}

test('REQ-AGENT-357 AC1: thirteen hands-off pages keep the original text at every loading and settled frame', async () => {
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

test('REQ-AGENT-357 AC1: repeated loading and stalled retries preserve the same text before a page arrives', async () => {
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

test('REQ-AGENT-357 AC1: fractional page heights do not accumulate drift with or without a saved anchor ID', async () => {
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

test('REQ-AGENT-357 AC1: scrolling after insertion but before the next animation frame keeps only the gesture', async () => {
  const h = conversation();
  const initial = h.offset();
  await h.render(false, 300);
  h.flow.onUpIntent();
  h.chat.scrollTop -= 36;
  h.flush();
  assert.equal(h.offset(), initial + 36);
});

test('REQ-AGENT-357 AC1: before the prepend settles, a gesture moves an unsaved reader by only the requested distance', async () => {
  const h = conversation({ saved: false });
  const initial = h.offset();
  await h.render(false, 175, 0, () => {
    h.flow.onUpIntent();
    h.chat.scrollTop -= 25;
  });
  h.flush();
  assert.equal(h.offset(), initial + 25);
});

test('REQ-AGENT-357 AC1: consecutive gestures travel the requested distance through fractional prepends', async () => {
  const h = conversation();
  const initial = h.offset();
  for (let i = 1; i <= 4; i++) {
    await h.render(false, 300.4375);
    h.chat.scrollTop += 12;
    assert.ok(Math.abs(h.offset() - initial + i * 12) <= 1, `gesture ${i}`);
  }
});

test('REQ-AGENT-357 AC1: an upward gesture reaching zero is not a jump to the beginning', async () => {
  for (const saved of [true, false]) {
    const h = conversation({ saved });
    h.chat.scrollTop = 25;
    const initial = h.offset();
    await h.render(false, 300, 0, () => {
      h.flow.onUpIntent();
      h.chat.scrollTop -= 25;
    });
    h.flush();
    assert.equal(h.offset(), initial + 25);
    h.stop();
  }
});

test('REQ-AGENT-357 AC2: leaving live follow during insertion keeps only the upward gesture', async () => {
  for (const saved of [true, false]) for (const beforeCommit of [true, false]) {
    const h = conversation({ following: true, saved });
    const scrollUp = () => {
      h.flow.onUpIntent();
      h.chat.scrollTop -= 25;
    };
    await h.render(true);
    await h.render(false, 300, 0, beforeCommit ? scrollUp : undefined);
    if (!beforeCommit) scrollUp();
    h.flush();
    assert.equal(h.gap(), 25);
    assert.equal(h.flow.followingLive, false);
    h.stop();
  }
});

test('REQ-AGENT-357 AC2: earlier history and a simultaneous streamed reply keep the live tail aligned', async () => {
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

test('REQ-AGENT-325 AC1: repeated fractional Events changes and prepends share the same reading position', async () => {
  for (const saved of [true, false]) for (const sampled of [false, true]) {
    const edge = conversation({ saved });
    edge.reveal(116.5);
    edge.chat.scrollTop = 175; // The preceding article ends exactly here.
    if (sampled) edge.scroll();
    const before = edge.offset();
    edge.reveal(0);
    assert.ok(Math.abs(edge.offset() - before) <= 1, `${before} → ${edge.offset()}`);
    edge.stop();
  }
  const h = conversation();
  const initial = h.offset();
  for (let i = 0; i < 6; i++) {
    h.reveal(116.5);
    assert.ok(Math.abs(h.offset() - initial) <= 1);
    h.reveal(0);
    assert.ok(Math.abs(h.offset() - initial) <= 1);
    if (i % 2) await h.render(false, 78.4375);
  }
  h.stop();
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

test('REQ-AGENT-357 AC1: session restore owns its viewport and a detached controller cannot reposition a new view', async () => {
  const h = conversation();
  h.flow.restoration = { scopeKey: 'session' };
  h.reveal(116);
  assert.equal(h.chat.scrollTop, 400);
  h.stop();
  await h.render(true);
  assert.equal(h.chat.scrollTop, 400);
});
