import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import chrome from '../../image/pi-web/codeflare-chrome/browser/index.js';

const local = new URL('../../preseed/agents/pi/node_modules/linkedom/esm/index.js', import.meta.url);
const { parseHTML, CustomEvent } = await import(existsSync(local) ? local.href : '/opt/codeflare/pi-agent/npm/node_modules/linkedom/esm/index.js');
const task = (id, fields) => ({ id, subject: `Task ${id}`, status: 'pending', blockedBy: [], ...fields });
const tasks = Array.from({ length: 18 }, (_, i) => task(i + 1));

// Exercise the real composer control, request events and DOM. Only the stock
// popover controller and layout are simulated; Chromium covers actual focus/fit.
function open(t, initialDraft = 'Keep') {
  const { document, MutationObserver } = parseHTML('<html><body><pi-web-app></pi-web-app></body></html>');
  const location = new URL(`https://example.test/api/pi-web/chat/g/1/a/${crypto.randomUUID()}/?session=current`);
  const lifetime = new AbortController();
  const globals = { document, location, CustomEvent, MutationObserver, cancelAnimationFrame() {},
    window: Object.assign(new EventTarget(), { location, matchMedia: () => ({ matches: false }) }),
    ResizeObserver: class { observe() {} disconnect() {} } };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  t.after(() => {
    lifetime.abort();
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(globalThis, key, original[key]);
      else delete globalThis[key];
    }
  });
  const page = document.documentElement;
  page.dataset.codeflareTodoState = 'active';
  page.dataset.codeflareGoalState = 'none';
  const shell = document.querySelector('pi-web-app').attachShadow({ mode: 'open' });
  const editor = document.createElement('prompt-editor');
  shell.append(editor);
  const root = editor.attachShadow({ mode: 'open' });
  root.innerHTML = '<div class="editor-input"></div><button data-composer-action="thinking"></button>';
  let panel, requestId, draft = initialDraft, focused = false;
  editor.codeflareTodoPopup = popup => { panel = popup?.panel; };
  editor.view = { state: { get doc() { return draft; } }, dispatch({ changes }) { draft += changes.insert; }, focus() { focused = true; } };
  const height = row => row.textContent.includes('wrapped') ? 80 : 40;
  const create = document.createElement.bind(document);
  document.createElement = tag => {
    const el = create(tag);
    if (tag !== 'div') return el;
    const matches = el.matches.bind(el);
    el.matches = selector => selector === ':popover-open' ? panel === el : matches(selector);
    let scroll = 0;
    Object.defineProperties(el, {
      clientHeight: { value: 120 },
      scrollHeight: { get: () => [...el.children].reduce((sum, row) => sum + height(row), 0) },
      scrollTop: { get: () => scroll, set: value => { scroll = Math.max(0, Math.min(value, el.scrollHeight - el.clientHeight)); } },
    });
    el.getBoundingClientRect = () => {
      if (!el.matches('.codeflare-todo-row')) return { top: 100, bottom: 220, height: 120 };
      let top = 100 - el.parentNode.scrollTop;
      for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) top += height(prev);
      return { top, bottom: top + height(el), height: height(el) };
    };
    return el;
  };
  document.addEventListener('codeflare-todo-open', event => { requestId = event.detail.requestId; });
  chrome.activate({ lifetimeSignal: lifetime.signal, selection: {
    getSnapshot: () => ({ selectedMachine: { id: 'local' }, selectedSession: { id: 'current', cwd: '/fixture' } }),
    subscribe: () => () => {},
  } });
  root.querySelector('[aria-label="Tasks & Graphs"]').click();
  assert.ok(requestId && panel);
  const list = () => panel.querySelector('.codeflare-todo-list');
  const row = id => [...list().children].find(el => el.querySelector('.codeflare-todo-detail')?.textContent.split(' ')[0] === `#${id}`);
  const emit = (name, data) => document.dispatchEvent(new CustomEvent(`codeflare-todo-${name}`, { detail: { requestId, ...data } }));
  return { page, goal: () => root.querySelector('[aria-label="Goal"]').click(),
    get panel() { return panel; }, get request() { return requestId; }, get draft() { return draft; },
    get focused() { return focused; }, list, row, offset: id => row(id).getBoundingClientRect().top - list().getBoundingClientRect().top,
    reply: (tasks, id = requestId) => emit('list', { tasks, requestId: id, revision: crypto.randomUUID() }),
    invalidate: data => emit('invalidated', data) };
}

for (const initial of ['', 'Keep my objective']) test(`REQ-AGENT-316 AC5: Goal prefills cleanup only in an empty draft (${initial || 'empty'})`, t => {
  const h = open(t, initial);
  h.goal();
  h.goal();
  assert.ok(h.focused);
  assert.equal(h.draft, initial || '/goal execute open tasks without scope expansion, update tasks and delete completed / accepted ones as you progress');
});

test('REQ-AGENT-332 AC7: live edits preserve the reading position, controls and unrelated content', t => {
  const h = open(t);
  h.reply(tasks);
  const { panel, request } = h;
  const list = h.list(), action = panel.querySelector('[aria-label="+ New Task"]'), title = h.row(8).querySelector('span span');
  list.scrollTop = 287;
  const updated = [task(19), task(1, { subject: 'wrapped edit' }), ...tasks.slice(1)];
  for (const next of [updated, updated.slice(2), [task(3, { status: 'completed' }), ...updated.slice(4)], tasks]) {
    h.reply(next);
    assert.equal(h.offset(8), -7);
    assert.ok(h.panel === panel && h.list() === list && h.request === request);
    assert.ok(h.row(8).contains(title) && panel.contains(action));
    assert.equal(h.draft, 'Keep');
    assert.equal(h.focused, false);
  }
  action.click();
  assert.equal(h.draft, 'Keep\ncreate a new todo task: ');
  assert.ok(h.focused && !h.panel);
});

test('REQ-AGENT-332 AC7: deletion follows a surviving neighbour and clamps at either end', t => {
  const h = open(t);
  h.reply(tasks);
  h.list().scrollTop = 287;
  h.reply(tasks.filter(({ id }) => ![1, 8, 9].includes(id)));
  assert.equal(h.offset(10), -7);
  h.reply([...tasks.slice(0, 7), task(21), task(22), task(23), task(24)]);
  assert.equal(h.offset(7), -7);
  h.reply(tasks.slice(0, 7));
  assert.equal(h.list().scrollTop, 160);
  h.reply(tasks.slice(0, 2));
  assert.equal(h.list().scrollTop, 0);
  assert.ok(!h.list().style.maxBlockSize);
});

test('REQ-AGENT-332 AC1/7: update derived blockers, validation, order and counts without losing unchanged tasks', t => {
  const h = open(t);
  const dependent = task(2, { status: 'in_progress', blockedBy: [1] });
  h.reply([task(1), dependent, task(3)]);
  const third = h.row(3);
  assert.match(h.row(2).textContent, /Waiting for #1Blocked/);
  h.reply([task(1, { status: 'completed', validation: 'checking' }), dependent, task(3)]);
  assert.match(h.row(2).textContent, /Blocked/);
  h.reply([task(1, { status: 'completed', validation: 'accepted' }), dependent, task(3)]);
  assert.match(h.panel.textContent, /2 open · 1 done/);
  assert.match(h.list().lastElementChild.textContent, /Accepted/);
  assert.match(h.row(2).textContent, /#2In progress/);
  h.reply([task(1, { validation: 'reopened', reason: '<b>check</b>' }), dependent, task(3)]);
  assert.match(h.list().firstElementChild.textContent, /<b>check<\/b>Reopened/);
  assert.ok(!h.panel.querySelector('b') && h.row(3) === third);
  h.reply([task(1, { status: 'completed' })]);
  assert.ok(!h.panel.querySelector('button'));
  assert.match(h.panel.textContent, /0 open · 1 done/);
  h.reply([]);
  assert.match(h.panel.textContent, /No open tasks/);
});

test('REQ-AGENT-332 AC7: retire old rows, actions and position on branch loss or failed confirmation', async t => {
  const h = open(t);
  assert.ok(!h.panel.querySelector('button'));
  h.reply(tasks);
  const old = h.request, oldAction = h.panel.querySelector('button');
  h.list().scrollTop = 240;
  h.invalidate();
  assert.notEqual(h.request, old);
  h.reply(tasks, old);
  assert.match(h.panel.textContent, /Loading tasks/);
  assert.ok(!h.row(1) && !h.panel.querySelector('button'));
  h.reply(tasks);
  assert.equal(h.list().scrollTop, 0);
  oldAction.click();
  assert.equal(h.draft, 'Keep');
  h.reply(null);
  assert.match(h.panel.textContent, /Tasks unavailable/);
  assert.ok(!h.row(1) && !h.panel.querySelector('button'));
  h.page.dataset.codeflareTodoState = 'none';
  await Promise.resolve();
  h.reply(tasks);
  assert.ok(!h.panel.querySelector('button'));
  h.page.dataset.codeflareTodoState = 'active';
  await Promise.resolve();
  assert.ok(!h.panel.querySelector('button'), 'flags alone cannot promote a previously unconfirmed action');
  h.reply(tasks);
  assert.ok(h.panel.querySelector('button'));
  const retired = h.request;
  h.invalidate({ revoked: true });
  h.reply(tasks, retired);
  assert.ok(!h.row(1) && !h.panel.querySelector('button'));
});
