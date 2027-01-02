import { activateStatusBars, workflowResultRenderer } from './status-bars.js';
import { activateTranscriptIntent } from './transcript-intent.js';

// The pinned stock notice uses identical markup for stale and failed refreshes
// and does not reflect its state. Mark only stale notices for presentation.
function hideStaleConversationNotice({ lifetimeSignal }) {
  const app = document.querySelector('pi-web-app')?.shadowRoot;
  if (!app) return;
  let notice;
  const refresh = () => notice?.toggleAttribute('data-codeflare-stale', notice.state === 'stale');
  const warningObserver = new MutationObserver(refresh);
  const findNotice = () => {
    const next = app.querySelector('conversation-sync-notice');
    if (next === notice) return;
    warningObserver.disconnect();
    notice = next;
    if (notice?.shadowRoot) warningObserver.observe(notice.shadowRoot, { subtree: true, childList: true, characterData: true });
    refresh();
  };
  const appObserver = new MutationObserver(findNotice);
  appObserver.observe(app, { childList: true, subtree: true });
  findNotice();
  lifetimeSignal.addEventListener('abort', () => {
    appObserver.disconnect();
    warningObserver.disconnect();
    notice?.removeAttribute('data-codeflare-stale');
  }, { once: true });
}

// Use the pinned context bar's session summary, not the rendered text alone:
// an authored name or first message can itself be "(no messages)".
function hideEmptySessionTitle(context) {
  markStockControl(context, 'app-context-bar', 'data-codeflare-empty-session', ({ session }) =>
    session?.messageCount === 0 && !session.name?.trim() && session.firstMessage === '(no messages)');
}

// Keep the embedded stock tabs directly reachable without writing the user's
// ordinary navigation preferences. Lit calls hostUpdate before rendering.
function fixVibeNavigation({ lifetimeSignal }) {
  const app = document.querySelector('pi-web-app');
  if (!app?.navigationPreferences) return;
  const pinnedIds = ['chat', 'files:workspace.files'];
  const showNavigation = app.showNavigation;
  const suppressNavigation = () => {};
  let original;
  let applied;
  const update = () => {
    const current = app.navigationPreferences;
    if (current === applied) return;
    original = current;
    applied = { ...current, pinnedIds, mobileCollapsed: false };
    app.navigationPreferences = applied;
  };
  const controller = { hostUpdate: update };
  app.showNavigation = suppressNavigation;
  app.addController(controller);
  update();
  lifetimeSignal.addEventListener('abort', () => {
    app.removeController(controller);
    if (app.showNavigation === suppressNavigation) app.showNavigation = showNavigation;
    if (app.navigationPreferences === applied) app.navigationPreferences = original;
  }, { once: true });
}

function markStockControl({ lifetimeSignal }, selector, attribute, matches) {
  const app = document.querySelector('pi-web-app')?.shadowRoot;
  if (!app) return;
  let host;
  const mark = () => { if (host) host.toggleAttribute(attribute, matches(host)); };
  // Lit calls hostUpdated even when changed data leaves the visible text unchanged.
  const controller = { hostUpdated: mark };
  const detach = () => {
    host?.removeController?.(controller);
    host?.removeAttribute(attribute);
  };
  const findControl = () => {
    const next = app.querySelector(selector);
    if (next === host) return;
    detach();
    host = next;
    host?.addController?.(controller);
    mark();
  };
  const observer = new MutationObserver(findControl);
  observer.observe(app, { childList: true, subtree: true });
  findControl();
  lifetimeSignal.addEventListener('abort', () => {
    observer.disconnect();
    detach();
  }, { once: true });
}

// The pinned composer exposes its visible hint and accessible labels in its open shadow root.
function brandComposer({ lifetimeSignal }) {
  const shell = document.querySelector('pi-web-app')?.shadowRoot;
  if (!shell) return;
  let editor;
  const update = () => {
    for (const [selector, name] of [
      ['.cm-content', 'data-placeholder'], ['.cm-content', 'aria-placeholder'],
      ['.cm-content, .markdown-editor', 'aria-label'],
    ]) {
      for (const element of editor?.querySelectorAll(selector) ?? []) {
        const value = element.getAttribute(name);
        if (value === 'Message pi' || value?.startsWith('Message pi...')) {
          element.setAttribute(name, name === 'aria-label' ? 'Message Codeflare'
            : 'What would you like to do? Use / for commands, @ for files and # for models...');
        }
      }
    }
  };
  const observer = new MutationObserver(update);
  const attach = () => {
    const next = shell.querySelector('prompt-editor')?.shadowRoot;
    if (editor === next) return;
    observer.disconnect();
    editor = next;
    if (!editor) return;
    observer.observe(editor, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-placeholder', 'aria-placeholder', 'aria-label'] });
    update();
  };
  const shellObserver = new MutationObserver(attach);
  shellObserver.observe(shell, { childList: true, subtree: true });
  attach();
  lifetimeSignal.addEventListener('abort', () => { observer.disconnect(); shellObserver.disconnect(); }, { once: true });
}

// Material Design Icons 7.4.47; unmodified Pictogrammers paths in LICENSE.mdi (Apache-2.0).
const todoIcons = {
  tasks: 'M10 21H5C3.89 21 3 20.11 3 19V5C3 3.89 3.89 3 5 3H19C20.11 3 21 3.89 21 5V10.33C20.7 10.21 20.37 10.14 20.04 10.14C19.67 10.14 19.32 10.22 19 10.37V5H5V19H10.11L10 19.11V21M7 9H17V7H7V9M7 17H12.11L14 15.12V15H7V17M7 13H16.12L17 12.12V11H7V13M21.7 13.58L20.42 12.3C20.21 12.09 19.86 12.09 19.65 12.3L18.65 13.3L20.7 15.35L21.7 14.35C21.91 14.14 21.91 13.79 21.7 13.58M12 22H14.06L20.11 15.93L18.06 13.88L12 19.94V22Z',
  in_progress: 'M8,5.14V19.14L19,12.14L8,5.14Z',
  pending: 'M14,19H18V5H14M6,19H10V5H6V19Z',
  completed: 'M9,20.42L2.79,14.21L5.62,11.38L9,14.77L18.88,4.88L21.71,7.71L9,20.42Z',
  update: 'M21,10.12H14.22L16.96,7.3C14.23,4.6 9.81,4.5 7.08,7.2C4.35,9.91 4.35,14.28 7.08,17C9.81,19.7 14.23,19.7 16.96,17C18.32,15.65 19,14.08 19,12.1H21C21,14.08 20.12,16.65 18.36,18.39C14.85,21.87 9.15,21.87 5.64,18.39C2.14,14.92 2.11,9.28 5.62,5.81C9.13,2.34 14.76,2.34 18.27,5.81L21,3V10.12M12.5,8V12.25L16,14.33L15.28,15.54L11,13V8H12.5Z',
  plus: 'M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z',
};

function workflowIcon(d) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

export function todoCleanupDraft(page, create = false) {
  const request = create ? 'create todos from open work and unfinished tasks'
    : page.dataset.codeflareValidatorState === 'enabled' ? 'review open tasks' : 'update and consolidate tasks if necessary';
  if (page.dataset.codeflareValidatorState !== 'enabled') return `${request}, delete completed tasks`;
  return `${request}, delete completed tasks that passed Validator or never required validation`;
}

const validationLabels = { checking: 'Checking', accepted: 'Accepted', reopened: 'Reopened', unverified: 'Unverified' };
const todoLabels = { pending: 'Pending', in_progress: 'In progress', completed: 'Complete' };

function appendTodoDraft(view, text) {
  const end = view.state.doc.length;
  const insert = end ? `\n${text}` : text;
  view.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length } });
  view.focus();
}

function mountTodoPopup({ anchor, editor, canAct, page, lifetimeSignal }) {
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const dispatch = (name, detail) => document.dispatchEvent(new CustomEvent(`codeflare-todo-${name}`, { detail }));
  const phone = window.matchMedia('(max-width: 640px)');
  let popup;
  const close = () => {
    if (!popup) return;
    const { owner, panel, requestId, observer } = popup;
    popup = undefined;
    observer?.disconnect();
    anchor.setAttribute('aria-expanded', 'false');
    owner.codeflareTodoPopup(undefined);
    panel.remove();
    if (requestId) dispatch('close', { requestId });
    dispatch('fit', { open: false, expanded: false });
  };
  const request = () => {
    popup.requestId = crypto.randomUUID();
    dispatch('open', { requestId: popup.requestId, allowReconnect: !popup.reconnected });
  };
  const syncActions = available => {
    const { panel, heading, owner } = popup;
    if (available === Boolean(popup.actions)) return;
    if (!available) {
      const focused = owner.shadowRoot.activeElement;
      if (focused && popup.actions.contains(focused)) anchor.focus({ preventScroll: true });
      popup.actions.remove();
      popup.actions = undefined;
    } else {
      const actions = element('div', 'ui-toolbar ui-toolbar--primary ui-toolbar--borderless codeflare-todo-actions');
      const group = element('div', 'ui-toolbar-group ui-composer-settings');
      const action = (label, icon, text) => {
        const button = element('button', 'ui-button ui-button--icon icon-button codeflare-workflow-button');
        button.type = 'button';
        button.setAttribute('aria-label', label);
        button.title = label;
        button.append(workflowIcon(icon));
        button.addEventListener('click', () => {
          if (popup?.panel !== panel || !panel.contains(button) || !canAct() || !owner.view) return;
          const view = owner.view;
          close();
          appendTodoDraft(view, label === 'Update Tasks' ? todoCleanupDraft(page) : text);
        });
        return button;
      };
      group.append(action('Update Tasks', todoIcons.update),
        action('+ New Task', todoIcons.plus, 'create a new todo task: '));
      actions.append(group);
      heading.append(actions);
      popup.actions = actions;
    }
  };
  const setText = (node, text) => {
    if (node.textContent !== text) node.textContent = text;
  };
  const unfinished = task => task.status !== 'completed' || task.validation === 'checking' || task.validation === 'unverified';
  const updateRow = (item, task, activeIds) => {
    const blockers = task.blockedBy.filter(id => activeIds.has(id));
    const blocked = task.status !== 'completed' && blockers.length > 0;
    const mark = blocked || (task.status === 'completed' && unfinished(task)) ? 'pending' : task.status;
    if (!item) {
      const row = element('div', 'codeflare-todo-row');
      const text = element('span', 'codeflare-todo-text');
      const subject = element('span', '');
      const detail = element('span', 'codeflare-todo-detail');
      const status = element('span', 'codeflare-todo-detail codeflare-todo-status');
      text.append(subject, detail);
      row.append(workflowIcon(todoIcons[mark]), text, status);
      item = { row, text, subject, detail, status, mark };
    }
    if (item.mark !== mark) {
      item.row.firstElementChild.replaceWith(workflowIcon(todoIcons[mark]));
      item.mark = mark;
    }
    setText(item.subject, task.subject);
    setText(item.detail, `#${task.id}${blockers.length ? ` · Waiting for ${blockers.map(id => `#${id}`).join(', ')}` : ''}`);
    setText(item.status, validationLabels[task.validation] ?? (blocked ? 'Blocked' : todoLabels[task.status]));
    if (task.reason) {
      if (!item.reason) {
        item.reason = element('span', 'codeflare-todo-detail');
        item.text.append(item.reason);
      }
      setText(item.reason, task.reason);
    } else if (item.reason) {
      item.reason.remove();
      item.reason = undefined;
    }
    item.open = activeIds.has(task.id);
    return item;
  };
  // Rows are in reading order. If the first visible one vanished, put its
  // next surviving neighbour in the same slot, or the previous one at the end.
  const readingPosition = (list, rows, ids) => {
    const top = list.getBoundingClientRect().top;
    let previous, offset;
    for (const [id, { row }] of rows) {
      if (offset === undefined) {
        const box = row.getBoundingClientRect();
        if (box.bottom > top) offset = box.top - top;
      }
      if (!ids.has(id)) continue;
      if (offset !== undefined) return { row, offset };
      previous = row;
    }
    if (previous && offset !== undefined) return { row: previous, offset };
  };
  const render = tasks => {
    const { panel, list, observer, rows, count, title } = popup;
    const ids = new Set(tasks?.map(task => task.id));
    if (tasks && ids.size !== tasks.length) tasks = null;
    const active = tasks?.filter(unfinished) ?? [];
    const projection = tasks === undefined ? 'loading' : JSON.stringify(tasks);
    syncActions(active.length > 0 && Boolean(canAct()));
    if (popup.projection === projection) return;
    popup.projection = projection;
    const position = tasks?.length && rows.size ? readingPosition(list, rows, ids) : undefined;
    observer.disconnect();
    if (tasks) {
      setText(count, `${active.length} open · ${tasks.length - active.length} done`);
      if (!count.parentNode) title.append(count);
    } else count.remove();
    const next = new Map();
    if (!tasks?.length) {
      list.replaceChildren(element('div', 'codeflare-todo-row', tasks === undefined ? 'Loading tasks…' : tasks === null ? 'Tasks unavailable' : 'No open tasks'));
    } else {
      const activeIds = new Set(active.map(task => task.id));
      if (!rows.size) list.replaceChildren();
      for (const [id, item] of rows) {
        if (!ids.has(id) || item.open !== activeIds.has(id)) item.row.remove();
      }
      let cursor = list.firstElementChild;
      for (const task of [...active, ...tasks.filter(task => !unfinished(task))]) {
        const item = updateRow(rows.get(task.id), task, activeIds);
        if (item.row !== cursor) list.insertBefore(item.row, cursor);
        next.set(task.id, item);
        cursor = item.row.nextElementSibling;
      }
    }
    popup.rows = next;
    observer.observe(panel);
    for (const row of Array.from(list.children).slice(0, 7)) observer.observe(row);
    fit();
    if (position) {
      const box = position.row.getBoundingClientRect();
      const offset = Math.max(position.offset, 1 - box.height);
      const delta = box.top - list.getBoundingClientRect().top - offset;
      const top = Math.max(0, Math.min(list.scrollTop + delta, list.scrollHeight - list.clientHeight));
      if (list.scrollTop !== top) list.scrollTop = top;
    } else list.scrollTop = 0;
  };
  const fit = () => {
    if (!popup) return;
    const { panel } = popup;
    if (!panel.matches(':popover-open')) return;
    const list = panel.lastElementChild;
    const seventh = list.children[6];
    // Use rendered heights, including wrapping. The difference is independent of list scroll.
    if (seventh) {
      const firstBox = list.firstElementChild.getBoundingClientRect();
      const seventhBox = seventh.getBoundingClientRect();
      const height = `${seventhBox.top - firstBox.top + seventhBox.height / 2}px`;
      if (list.style.maxBlockSize !== height) list.style.maxBlockSize = height;
    } else if (list.style.maxBlockSize) list.style.maxBlockSize = '';
    if (page.hasAttribute('data-codeflare-chat-compact') && list.clientHeight < (list.firstElementChild?.offsetHeight ?? 0)) {
      dispatch('fit', { expanded: true });
    }
  };
  const listener = { signal: lifetimeSignal };
  document.addEventListener('codeflare-todo-list', event => {
    if (!popup || !popup.requestId || event.detail?.requestId !== popup.requestId) return;
    if (event.detail.exhausted === true) {
      popup.requestId = '';
      popup.exhausted = true;
    }
    render(event.detail.tasks);
  }, listener);
  document.addEventListener('codeflare-todo-invalidated', event => {
    if (!popup || !popup.requestId || event.detail?.requestId !== popup.requestId) return;
    if (event.detail.revoked) {
      if (event.detail.reconnecting) popup.reconnected = true;
      popup.requestId = '';
      popup.state = undefined;
      render(null);
      return;
    }
    render(undefined);
    request();
  }, listener);
  anchor.setAttribute('aria-haspopup', 'dialog');
  anchor.setAttribute('aria-expanded', 'false');
  lifetimeSignal.addEventListener('abort', close, { once: true });
  return { close, get open() { return !!popup; }, sync(state) {
    if (!popup || popup.exhausted || popup.state === state) return;
    popup.state = state;
    if (state === 'active' || state === 'none') {
      if (popup.requestId) {
        // Flags can withdraw actions. Only a confirmed list can offer them.
        if (state === 'none') syncActions(false);
      } else {
        render(undefined);
        request();
      }
    } else {
      const requestId = popup.requestId;
      popup.requestId = '';
      if (requestId) dispatch('close', { requestId });
      render(null);
    }
  }, show() {
    const owner = editor();
    const reference = owner?.shadowRoot?.querySelector('.editor-input');
    if (!owner?.codeflareTodoPopup || !reference) return;
    const panel = element('div', 'ui-popup-panel ui-menu ui-menu--grouped');
    panel.setAttribute('data-ui-context', 'composer-todo');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Tasks');
    const heading = element('div', 'codeflare-todo-header');
    const title = element('div', 'codeflare-todo-heading');
    const count = element('span', 'codeflare-todo-detail');
    const list = element('div', 'codeflare-todo-list');
    title.append(workflowIcon(todoIcons.tasks), element('strong', 'codeflare-todo-title', 'Tasks'));
    heading.append(title);
    panel.append(heading, list);
    popup = { owner, panel, heading, title, count, list, rows: new Map(), requestId: '', state: 'active', observer: new ResizeObserver(fit) };
    render(undefined);
    owner.shadowRoot.append(panel);
    anchor.setAttribute('aria-expanded', 'true');
    dispatch('fit', { open: true });
    owner.codeflareTodoPopup({ anchor, panel, onClose: close, options: {
      placement: 'above-start', referenceElement: reference,
      // The host sizes the chat frame to the visible pane above the keyboard.
      // Position the phone sheet above its lower edge, not above the draft.
      get gap() { return phone.matches ? 0 : 6; },
      get padding() { return phone.matches ? 0 : 8; },
      get maxHeight() { return phone.matches ? Math.max(0, window.innerHeight - 44) : undefined; },
      get width() { return phone.matches ? window.innerWidth : 338; },
      positionReference: () => phone.matches ? { getBoundingClientRect: () => new DOMRect(0, window.innerHeight) } : anchor,
    } });
    request();
  } };
}

// Use one pointer owner per control: a touch preview consumes its release click.
// Only a deliberate continued hold on an enabled Validator can arm pause.
export function bindWorkflowTooltip(button, signal, pause) {
  const doc = button.ownerDocument;
  let tip, press, previewTimer, pauseTimer;
  let consumed = false, armed = false;
  const hide = () => { tip?.remove(); tip = undefined; };
  function show(text) {
    if (!button.isConnected || button.disabled) return;
    if (!tip) {
      tip = doc.createElement('div');
      tip.className = 'codeflare-workflow-tip';
      tip.setAttribute('role', 'tooltip');
      doc.body.append(tip);
    }
    tip.textContent = text;
    const rect = button.getBoundingClientRect();
    const { innerWidth, innerHeight } = doc.defaultView;
    const above = rect.top - tip.offsetHeight - 8;
    tip.style.top = `${Math.max(4, above >= 4 ? above : Math.min(rect.bottom + 8, innerHeight - tip.offsetHeight - 4))}px`;
    tip.style.left = `${Math.max(4, Math.min(rect.left + (rect.width - tip.offsetWidth) / 2, innerWidth - tip.offsetWidth - 4))}px`;
  }
  function cancel() {
    if (press) consumed = true;
    press = undefined;
    armed = false;
    clearTimeout(previewTimer);
    clearTimeout(pauseTimer);
    hide();
  }
  button.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse' && !press) show(button.ariaDescription);
  }, { signal });
  button.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') cancel();
  }, { signal });
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || button.disabled) return;
    cancel();
    consumed = false;
    press = event;
    const touch = event.pointerType === 'touch';
    if (touch) previewTimer = setTimeout(() => {
      consumed = true;
      show(button.ariaDescription);
    }, 450);
    if (pause && button.ariaPressed === 'true') pauseTimer = setTimeout(() => {
      armed = true;
      show('Release to pause Validator');
    }, touch ? 1500 : 550);
  }, { signal });
  button.addEventListener('pointermove', event => {
    if (!press || event.pointerId !== press.pointerId) return;
    const box = button.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancel();
  }, { signal });
  button.addEventListener('contextmenu', event => {
    if (press?.pointerType === 'touch') event.preventDefault();
  }, { signal });
  button.addEventListener('pointercancel', cancel, { signal });
  button.addEventListener('pointerup', event => {
    if (!press || !event.isPrimary || event.button !== 0 || press.pointerId !== event.pointerId) return;
    const shouldPause = armed && button.ariaPressed === 'true';
    press = undefined;
    consumed ||= armed;
    cancel();
    if (shouldPause) pause();
  }, { signal });
  button.addEventListener('click', event => {
    if (consumed && event.detail > 0) event.stopImmediatePropagation();
    consumed = false;
    hide();
  }, { capture: true, signal });
  doc.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); }, { signal });
  signal.addEventListener('abort', cancel, { once: true });
  return cancel;
}

function activateWorkflowButtons({ lifetimeSignal, selection }) {
  const base = new URL(location.href);
  const boundId = base.searchParams.get('session');
  if (!selection || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,126}$/.test(boundId ?? '')
    || !/^\/api\/pi-web\/[a-z0-9]+\/g\/[1-9][0-9]*\/a\/[a-f0-9-]{36}\/$/.test(base.pathname)) return;
  const shell = document.querySelector('pi-web-app')?.shadowRoot;
  if (!shell) return;
  const page = document.documentElement;
  const controls = [
    { label: 'Todo', tooltip: 'Tasks & Graphs', state: 'data-codeflare-todo-state', active: 'active', empty: 'none',
      path: todoIcons.tasks },
    { label: 'Validator', tooltip: 'Independently check completed tasks and reopen any that need work', state: 'data-codeflare-validator-state', active: 'enabled', resume: 'paused',
      path: 'M18,11H14.82C14.4,9.84 13.3,9 12,9C10.7,9 9.6,9.84 9.18,11H6C5.67,11 4,10.9 4,9V8C4,6.17 5.54,6 6,6H16.18C16.6,7.16 17.7,8 19,8A3,3 0 0,0 22,5A3,3 0 0,0 19,2C17.7,2 16.6,2.84 16.18,4H6C4.39,4 2,5.06 2,8V9C2,11.94 4.39,13 6,13H9.18C9.6,14.16 10.7,15 12,15C13.3,15 14.4,14.16 14.82,13H18C18.33,13 20,13.1 20,15V16C20,17.83 18.46,18 18,18H7.82C7.4,16.84 6.3,16 5,16A3,3 0 0,0 2,19A3,3 0 0,0 5,22C6.3,22 7.4,21.16 7.82,20H18C19.61,20 22,18.93 22,16V15C22,12.07 19.61,11 18,11M19,4A1,1 0 0,1 20,5A1,1 0 0,1 19,6A1,1 0 0,1 18,5A1,1 0 0,1 19,4M5,20A1,1 0 0,1 4,19A1,1 0 0,1 5,18A1,1 0 0,1 6,19A1,1 0 0,1 5,20Z' },
    { label: 'Loop', tooltip: 'Enable loop for active To-Do tasks', state: 'data-codeflare-loop-state', active: 'enabled', resume: 'paused',
      path: 'M17,17H7V14L3,18L7,22V19H19V13H17M7,7H17V10L21,6L17,2V5H5V11H7V7Z' },
    { label: 'Goal', tooltip: 'Create a goal for the agent to work against', state: 'data-codeflare-goal-state', active: 'active', resume: 'resumable', empty: 'none',
      path: 'M14.4,6H20V16H13L12.6,14H7V21H5V4H14L14.4,6M14,14H16V12H18V10H16V8H14V10L13,8V6H11V8H9V6H7V8H9V10H7V12H9V10H11V12H13V10L14,12V14M11,10V8H13V10H11M14,10H16V12H14V10Z' },
  ];
  let editor;
  let todoPopup;
  const error = document.createElement('span');
  error.className = 'codeflare-workflow-error';
  error.setAttribute('role', 'alert');
  const blocked = () => page.hasAttribute('data-codeflare-workflow-blocked');
  const current = () => {
    const { selectedMachine, selectedSession } = selection.getSnapshot();
    return selectedMachine?.id === 'local' && selectedSession?.id === boundId
      && !selectedSession.archived && !selectedSession.pending && selectedSession.cwd
      && !page.hasAttribute('data-codeflare-conversation-change') ? selectedSession : undefined;
  };
  const render = () => {
    const session = current();
    for (const control of controls) {
      const state = session && page.getAttribute(control.state);
      const active = state === control.active;
      const prefill = control.label === 'Todo' || state === control.empty || (control.label === 'Validator' && active);
      const available = active || (!!control.empty && state === control.empty) || (!!control.resume && state === control.resume);
      const todoOpen = control.label === 'Todo' && todoPopup?.open;
      const unavailable = !todoOpen && (blocked() || !available || (prefill && !editor?.view) || !!control.pending);
      // Stock returns focus synchronously after Escape. Keep that focus until the user moves it.
      const retainFocus = control.label === 'Todo' && session && unavailable
        && control.button.getRootNode().activeElement === control.button;
      control.button.disabled = unavailable && !retainFocus;
      if (unavailable && retainFocus) control.button.setAttribute('aria-disabled', 'true');
      else control.button.removeAttribute('aria-disabled');
      control.button.setAttribute('aria-pressed', String(active));
      const description = control.label === 'Validator' && active ? 'Draft a request to show the execution graph. Keep holding to pause Validator.'
        : control.label === 'Loop' && active ? 'Pause the task loop'
        : control.label === 'Goal' && active ? 'Pause the active goal'
        : control.label === 'Goal' && state === control.resume ? 'Resume the goal'
        : control.tooltip;
      if (unavailable || control.button.ariaDescription !== description) control.cancelHold();
      control.button.ariaDescription = description;
      if (control.label === 'Todo') {
        if (page.hasAttribute('data-codeflare-conversation-change')) todoPopup?.close();
        else todoPopup?.sync(session && !blocked() ? state : undefined);
      }
    }
  };
  for (const control of controls) {
    const button = control.button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-button ui-button--icon icon-button codeflare-workflow-button';
    button.setAttribute('aria-label', control.label === 'Todo' ? control.tooltip : control.label);
    button.ariaDescription = control.tooltip;
    button.append(workflowIcon(control.path));
    let dismissOnClick = false;
    control.cancelHold = bindWorkflowTooltip(button, lifetimeSignal,
      control.label === 'Validator' ? () => { if (page.getAttribute(control.state) === control.active) void activate(true); } : undefined);
    if (control.label === 'Todo') {
      button.addEventListener('blur', () => queueMicrotask(render));
      // Native light-dismiss can close the popover between pointerdown and click.
      // The gesture still means dismiss, not open a new observation.
      button.addEventListener('pointerdown', event => {
        if (event.isPrimary && event.button === 0) dismissOnClick = Boolean(todoPopup?.open);
      }, { signal: lifetimeSignal });
      button.addEventListener('pointercancel', () => { dismissOnClick = false; }, { signal: lifetimeSignal });
    }
    button.addEventListener('click', event => {
      const pointerDismiss = event.detail > 0 && dismissOnClick;
      dismissOnClick = false;
      if (control.label === 'Todo' && (todoPopup?.open || pointerDismiss)) {
        if (!todoPopup) return;
        todoPopup.close();
        render();
        return;
      }
      void activate(false);
    }, { signal: lifetimeSignal });
    async function activate(pauseValidator) {
      const session = current();
      if (!session || blocked() || button.disabled || button.getAttribute('aria-disabled') === 'true' || !button.isConnected) return;
      error.textContent = '';
      const state = page.getAttribute(control.state);
      if (control.label === 'Todo') {
        if (state === control.empty) {
          if (editor?.view) appendTodoDraft(editor.view, todoCleanupDraft(page, true));
          return;
        }
        if (state !== control.active) return;
        todoPopup ??= mountTodoPopup({ anchor: button, editor: () => editor,
          canAct: () => current() && !blocked() && page.getAttribute(control.state) === control.active, page, lifetimeSignal });
        todoPopup.show();
        return;
      }
      if (control.label === 'Validator' && state === control.active && !pauseValidator) {
        if (editor?.view) appendTodoDraft(editor.view, 'Show execution graph.');
        return;
      }
      if (state === control.empty) {
        const view = editor?.view;
        if (!view) return;
        if (view.state.doc.length === 0) {
          const insert = '/goal execute open tasks without scope expansion, update tasks and delete completed / accepted ones as you progress';
          view.dispatch({ changes: { from: 0, insert }, selection: { anchor: insert.length } });
        }
        view.focus();
        return;
      }
      if (state !== control.active && state !== control.resume) return;
      const text = `/${control.label.toLowerCase()} ${state === control.active ? 'pause' : 'resume'}`;
      const endpoint = new URL(`api/machines/local/sessions/${encodeURIComponent(boundId)}/commands/run`, base);
      control.pending = true;
      render();
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cwd: session.cwd, text }), signal: lifetimeSignal });
        if (!response.ok || (await response.json())?.type !== 'done') throw new Error('Unconfirmed command');
      } catch {
        // Keep confirmed state and do not replay an uncertain command.
        if (!lifetimeSignal.aborted && current()) error.textContent = `${control.label} command could not be confirmed.`;
      } finally {
        control.pending = false;
        render();
      }
    }
  }
  const mount = () => {
    const thinking = editor?.shadowRoot?.querySelector('[data-composer-action="thinking"]');
    if (!thinking) return;
    if (error.parentNode !== editor.shadowRoot) editor.shadowRoot.append(error);
    let previous = thinking;
    for (const { button } of controls) {
      if (previous.nextElementSibling !== button) previous.after(button);
      previous = button;
    }
    render();
  };
  const editorObserver = new MutationObserver(mount);
  const attach = () => {
    const next = shell.querySelector('prompt-editor');
    if (editor !== next) {
      todoPopup?.close();
      editorObserver.disconnect();
      editor = next;
      if (editor?.shadowRoot) editorObserver.observe(editor.shadowRoot, { childList: true, subtree: true });
    }
    mount();
  };
  const shellObserver = new MutationObserver(attach);
  const stateObserver = new MutationObserver(render);
  shellObserver.observe(shell, { childList: true, subtree: true });
  stateObserver.observe(page, { attributes: true, attributeFilter: [...controls.map(control => control.state), 'data-codeflare-conversation-change', 'data-codeflare-workflow-blocked'] });
  const unsubscribe = selection.subscribe(render);
  attach();
  lifetimeSignal.addEventListener('abort', () => {
    shellObserver.disconnect();
    editorObserver.disconnect();
    stateObserver.disconnect();
    unsubscribe();
    for (const { button } of controls) button.remove();
    error.remove();
  }, { once: true });
}

// Pick a conversation row, never an Event that may be about to disappear.
function readingLandmark(chat, target = chat.scrollTop) {
  const { top, left, width } = chat.getBoundingClientRect();
  const edge = top + target - chat.scrollTop;
  // The text under the reading edge is usually a direct hit. Avoid walking
  // the preceding transcript on every scroll, but skip gaps and Event rows.
  const hit = chat.getRootNode?.().elementFromPoint?.(left + width / 2, edge);
  const article = hit?.closest('article[data-speaker], article:has(> .codeflare-result-renderer)');
  if (article?.parentElement === chat) {
    const rect = article.getBoundingClientRect();
    if (rect.top <= edge && rect.bottom > edge) return { row: article, offset: rect.top - top, top: chat.scrollTop };
  }
  let mark;
  for (const row of chat.querySelectorAll(':scope > article[data-speaker], :scope > article:has(> .codeflare-result-renderer)')) {
    const rect = row.getBoundingClientRect();
    if (!rect.height) continue;
    mark = { row, offset: rect.top - top, top: chat.scrollTop };
    if (rect.bottom > edge) break;
  }
  return mark;
}

function resolveLandmark(chat, mark) {
  if (mark?.index !== undefined) mark.row = chat.querySelector(`:scope > article[data-index="${mark.index}"]`);
  return mark?.row?.isConnected;
}

// Measure in content coordinates even if the native owner already scrolled.
function displacement(chat, mark) {
  if (!resolveLandmark(chat, mark)) return 0;
  const offset = mark.row.getBoundingClientRect().top - chat.getBoundingClientRect().top;
  return (offset + chat.scrollTop) - (mark.offset + mark.top);
}

// Keep the original article and its offset, not a moving scrollTop. Events
// can move that article past the exposed one and back while the keyboard is
// closed. Only a smaller viewport or deliberate input ends that recovery.
function projectReading(chat, range, before) {
  const height = chat.clientHeight || before.clientHeight;
  const reopening = height < before.clientHeight;
  const origin = reopening && range?.recovery ? range.recovery : before;
  const target = Math.max(0, origin.target + displacement(chat, origin.visible));
  const limit = Math.max(0, chat.scrollHeight - height);
  if (range) {
    if (target > limit) range.recovery ??= { target: origin.target, visible: origin.visible };
    else if (reopening) range.recovery = undefined;
  }
  return { top: Math.min(target, limit), limit };
}

function commitReading(flow, chat, range, before) {
  const { top } = projectReading(chat, range, before);
  if (top !== chat.scrollTop) flow.commitViewport({ kind: 'layout', top });
  flow.tail.recordScrollBaseline(true);
  if (range) range.rounding = top - chat.scrollTop;
}

// A smaller scroll range can move scrollTop without input. Expanding it
// later does not reverse that clamp. display:none has no usable geometry.
function trackLimit(chat, state) {
  if (!state || (!chat.clientHeight && !chat.scrollHeight)) return;
  const limit = Math.max(0, chat.scrollHeight - chat.clientHeight);
  if (state.expected > limit) state.expected = Math.abs(chat.scrollTop - limit) < 1 ? chat.scrollTop : limit;
}

// A request left until the next frame can expose a full keyboard-height
// gap for a paint. Finish it with the native form and follow policy.
function finishFollow(flow) {
  flow.scheduleFollow();
  flow.flushViewport();
}

// Both prepend and Events can move the same text without user input.
const readingRanges = new WeakMap();

// A temporarily taller viewport can clamp the reader to the end. Keep the
// unclamped target in content coordinates, separate from the visible top.
function observeReadingRange(root, scheduleFill) {
  const { host } = root;
  const range = { rounding: 0 };
  readingRanges.set(root, range);
  let previous;
  const sameView = chat => previous?.chat === chat && previous.session === host.sessionId && previous.machine === host.machineId;
  const remember = (chat, target = chat.scrollTop + range.rounding, edge = chat.scrollTop) => {
    // Carry fractional displacement in the target only. The painted edge
    // determines which article is visible, including at a row boundary.
    const visible = readingLandmark(chat, edge);
    previous = { chat, session: host.sessionId, machine: host.machineId,
      clientHeight: chat.clientHeight || previous?.clientHeight, expected: chat.scrollTop, target, visible };
    return previous;
  };
  range.reset = () => {
    previous = range.recovery = undefined;
    range.rounding = 0;
  };
  // The DOM still has the old scrollTop until Lit settles. Apply each
  // observed gesture or resize to the projected text, without scrolling.
  // A gesture can move the reading edge into a different article.
  range.advance = (chat, layout, contentChanged = false) => {
    if (!sameView(chat) || layout.expected === undefined || (!chat.clientHeight && !chat.scrollHeight)) return;
    trackLimit(chat, layout);
    const delta = chat.scrollTop - layout.expected;
    layout.expected = chat.scrollTop;
    if (!chat.clientHeight) {
      if (!delta) return;
      if (!resolveLandmark(chat, previous.visible) || !previous.visible.row.getBoundingClientRect().height) {
        previous.target += delta;
        range.recovery = undefined;
        return;
      }
    } else if (!delta && !contentChanged && chat.clientHeight === previous.clientHeight) return;
    // A gesture belongs to the exposed text even when the keyboard opens
    // before scroll delivery. Never project the old recovery through it.
    const { top, limit } = projectReading(chat, delta ? undefined : range, previous);
    if (delta) range.recovery = undefined;
    const target = Math.min(limit, Math.max(0, top + delta));
    remember(chat, target, Math.round(target));
  };
  const sample = () => {
    const chat = root.querySelector('.chat');
    // A synchronous resize or toggle can run while Lit children are still
    // settling. Keep the pre-render landmarks until the single commit.
    if (chat && range.pending) {
      range.advance(chat, range.pending);
      return previous;
    }
    const flow = host.scrollFlows;
    const paused = chat && !flow.followingLive && !flow.restoration && !flow.disposed;
    if (!paused || !sameView(chat)) range.reset();
    if (!paused) return;
    if (!chat.clientHeight) {
      if (previous) range.advance(chat, previous);
      return;
    }
    if (previous?.deferred) trackLimit(chat, previous);
    if (!previous) return remember(chat);
    const { scrollTop, clientHeight } = chat;
    const expected = previous.expected;
    if (clientHeight > previous.clientHeight) trackLimit(chat, previous);
    if (scrollTop !== previous.expected) {
      // A shrinking row can clamp the viewport before ResizeObserver runs.
      // Settle against the old landmark before recording the scroll event.
      if (clientHeight === previous.clientHeight && scrollTop < previous.expected) range.settle();
      range.recovery = undefined; // A gesture or navigation supersedes the clamp.
    } else if (previous.deferred || (range.recovery !== undefined && clientHeight < previous.clientHeight)) {
      commitReading(flow, chat, range, previous);
    } else if (previous.expected < expected) {
      range.recovery ??= { target: previous.target, visible: previous.visible };
      range.rounding = 0;
    }
    return remember(chat);
  };
  // Sample the old limit before a stream, prepend or Events toggle hides it.
  range.sample = sample;
  range.capture = remember;
  range.defer = (chat, input) => {
    if (!sameView(chat)) return;
    previous.deferred = true;
    // Keep the entire visible transaction, not just its gestures. A clamp
    // is still observable after a collapse, even if the user did not move.
    if (input?.expected !== undefined) previous.expected = input.expected;
    trackLimit(chat, previous);
    previous.visible ??= readingLandmark(chat);
    return previous;
  };
  range.commit = (chat, mark) => {
    const before = sameView(chat) ? previous : { target: mark.top, visible: mark };
    commitReading(host.scrollFlows, chat, range, before);
    remember(chat);
  };
  // Pi Web drains live batches in rAF. Its ordinary follow frame is then one
  // paint late. Settle only a real gap or a displaced landmark, never input,
  // pending form navigation, restoration or an in-flight prepend.
  range.settle = () => {
    const flow = host.scrollFlows;
    if (range.pending || flow.disposed || flow.restoration || flow.prepend || flow.follow?.form) return;
    const chat = root.querySelector('.chat');
    if (!chat?.clientHeight) return;
    if (flow.followingLive) {
      if (chat.scrollHeight - chat.clientHeight - chat.scrollTop > 1) finishFollow(flow);
    } else if (sameView(chat) && chat.clientHeight === previous.clientHeight && !previous.deferred) {
      // Only the new lower limit is automatic. Motion past it is user input.
      if (chat.scrollTop < previous.expected) trackLimit(chat, previous);
      if (chat.scrollTop !== previous.expected || !(flow.layout
        ? resolveLandmark(chat, previous.visible) : displacement(chat, previous.visible))) return;
      // Stock counts all growth in a partially visible Markdown block as
      // above the reader. Consume that adjustment, then use the actual row.
      if (flow.layout) flow.flushViewport();
      range.commit(chat, previous.visible);
    }
  };
  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
    if (entries?.some(entry => entry.target !== host)) range.settle();
    if (!entries?.length || entries.some(entry => entry.target === host)) {
      sample();
      range.settle();
    }
    // Late child layout can remove the last overflow at a fixed host size.
    scheduleFill?.();
  });
  resize?.observe(host);
  // The host can stay exactly the same size while a child decodes an image,
  // enhances Markdown or expands a tool result. Track only direct row boxes.
  let rows;
  range.watchRows = () => {
    if (!resize || rows) return;
    const chat = root.querySelector('.chat');
    if (!chat) return;
    for (const row of chat.children ?? []) resize.observe(row);
    if (typeof MutationObserver === 'undefined') return;
    rows = new MutationObserver(records => {
      for (const record of records) {
        for (const row of record.removedNodes) if (row.nodeType === 1) resize.unobserve(row);
        for (const row of record.addedNodes) {
          if (row.nodeType !== 1) continue;
          resize.observe(row);
          if (range.pending && !range.pictureAdded) range.pictureAdded = !!row.querySelector('.chat-image');
        }
      }
    });
    rows.observe(chat, { childList: true });
  };
  range.watchRows();
  // A deferred paragraph can finish after ResizeObserver delivery. Stock
  // only creates flow.layout for a paused reader, not the live edge.
  root.addEventListener('content-layout-changed', range.settle);
  root.addEventListener('scroll', sample, true);
  return () => {
    readingRanges.delete(root);
    rows?.disconnect();
    resize?.disconnect();
    root.removeEventListener('content-layout-changed', range.settle);
    root.removeEventListener('scroll', sample, true);
  };
}

// A page can fold raw records and append a live turn in the same render.
// Find the retained projection, not the change in total list length. Prefer
// identity, then compare nearby rows when a snapshot cloned all the parts.
function retainedSlot(before, after, slot, rawCount) {
  const message = before[slot];
  if (!message) return;
  // A single stream can project as text, tool, text. Its ID rules out
  // other streams but cannot identify which segment the reader is on.
  // Repeated tool rows can share a part but have distinct saved entries.
  const identical = (a, b) => a === b || (a.role === b.role && (a.entryId && b.entryId
    ? a.entryId === b.entryId : a.parts[0] && a.parts[0] === b.parts[0]));
  const same = after.findIndex(row => identical(message, row));
  if (same >= 0) return same;
  // Tagged deltas extend the last assistant segment of their stream even
  // when a notice follows it. Untagged deltas only extend the final row.
  const streamTails = new Map();
  for (const row of before) {
    if (row.role === 'assistant' && row.streamId !== undefined) streamTails.set(row.streamId, row);
  }
  const matches = (a, b, growing = false) => {
    if (a.entryId || b.entryId) return a.entryId === b.entryId;
    if (a.streamId !== b.streamId) return false;
    // Snapshot times can rule out an older duplicate; equal times alone
    // do not identify a row (several messages can share one timestamp).
    if (a.meta?.timestamp && b.meta?.timestamp && a.meta.timestamp !== b.meta.timestamp) return false;
    const streaming = growing && a.role === 'assistant' &&
      a === (a.streamId === undefined ? before.at(-1) : streamTails.get(a.streamId));
    if (a.role !== b.role || (streaming ? a.parts.length > b.parts.length : a.parts.length !== b.parts.length)) return false;
    return a.parts.every((part, i) => {
      const next = b.parts[i];
      if (part.type !== next.type || part.toolCallId !== next.toolCallId) return false;
      return part.text === next.text || (streaming && i === a.parts.length - 1 &&
        typeof part.text === 'string' && typeof next.text === 'string' && next.text.startsWith(part.text));
    });
  };
  // A retained neighbour is stronger evidence than any text match. Only
  // compare the projected sequences when the visible row lacks identity.
  // For a full clone prefer exact text over a growing assistant tail, and
  // both over a repeated prompt whose reply is unrelated.
  // Bound the prefix by records, not projected rows. One assistant record
  // may split around tool calls or questions. It cannot also contain the
  // next user turn. Two adjacent plain replies likewise need two records.
  const extra = after.length - before.length;
  let maxAdded = 0, records = 0, speaker, split = false;
  for (; maxAdded < extra; maxAdded++) {
    const { role, parts } = after[maxAdded];
    // Pi Web projects assistant calls as tool rows even when the record
    // contains no text. Multiple calls can belong to that same record.
    const part = parts[0];
    const call = role === 'tool' && part?.type === 'toolExecution';
    const owner = call ? 'assistant' : role;
    const separator = call || part?.type === 'askUserQuestion' || part?.type === 'askUserRecord';
    const error = speaker === 'assistant' && part?.presentation?.kind === 'modelError';
    if (!error && (owner !== speaker || (!split && !separator))) records++;
    if (records > rawCount) break;
    speaker = owner;
    split = separator || part?.type === 'skillInvocation';
  }
  let best, strongest = -1;
  for (let added = maxAdded; added >= 0; added--) {
    if (!matches(message, after[slot + added], true)) continue;
    let score = 0;
    for (let i = 0; i < before.length; i++) {
      const a = before[i], b = after[added + i];
      if (identical(a, b)) score += 4 * before.length;
      if (matches(a, b, true)) {
        if (a.meta?.timestamp && a.meta.timestamp === b.meta?.timestamp) score += 2;
        score += matches(a, b) ? 2 : 1;
      }
    }
    if (score > strongest) { best = slot + added; strongest = score; }
  }
  return best;
}

// A dialog closure and its successor arrive in separate events. Removing
// the old controls must not shrink the scroll range between those paints:
// the browser would clamp scrollTop before the native follower could run.
function questionHandoff(root) {
  const { host } = root;
  let slot, id, active;
  const clear = () => {
    slot?.remove();
    slot = id = undefined;
  };
  const capture = () => {
    if (slot || !host.closedDialogs?.length) return;
    const chat = root.querySelector('.chat');
    const card = chat?.querySelector('extension-dialog-card.open-dialog-card');
    const dialog = card?.dialog;
    if (!dialog?.codeflareQuestionId || !['select', 'input'].includes(dialog.kind)
        || !host.closedDialogs.some(item => item.reason === 'answered' && item.dialog.dialogId === dialog.dialogId)) return;
    const height = card.getBoundingClientRect().height;
    if (!height) return;
    id = dialog.codeflareQuestionId;
    slot = chat.ownerDocument.createElement('div');
    slot.className = 'codeflare-question-handoff';
    slot.inert = true;
    slot.textContent = card.shadowRoot?.querySelector('.codeflare-question-text')?.textContent ?? '';
    slot.style.height = height + 'px';
    slot.style.marginBottom = chat.ownerDocument.defaultView.getComputedStyle(card).marginBottom;
    chat.append(slot);
  };
  const settle = () => {
    // Lit can reuse a scrolled dialog for a new question. Reset only on a
    // new identity, never on a countdown tick or a draft update.
    const next = host.pendingDialogs?.[0];
    if (next?.codeflareQuestionId && next.dialogId !== active) {
      const card = root.querySelector('extension-dialog-card.open-dialog-card');
      for (const pane of card?.shadowRoot?.querySelectorAll('.open-card, .card-header') ?? []) pane.scrollTop = 0;
    }
    active = next?.dialogId;
    if (!slot) return;
    // Stop/abort can end the turn with no successor and no saved answer.
    if (!host.status?.isStreaming || host.pendingDialogs.length || host.messages.some(row => row?.parts?.some(part =>
      part.codeflareQuestionnaire && part.codeflareDialogIds?.includes(id)))) {
      // Let the new Lit children occupy their space before releasing the old one.
      queueMicrotask(clear);
    }
  };
  return { capture, settle, clear };
}

// Keep the loader's outer height (including wrapped hints and Graphite padding).
// Use the pinned chat-view's own scroll flows for prepend, follow and restoration.
export function observeHistoryPosition(root, scheduleFill) {
  const { host } = root;
  let loading = host.loadingMore, session = host.sessionId, machine = host.machineId;
  const stopRange = observeReadingRange(root, scheduleFill);
  const handoff = questionHandoff(root);
  const range = readingRanges.get(root);
  // Lit mounts a transcript image and its presentation in successive updates.
  // Let both finish before measuring the 44px button as a full-sized picture.
  // A live batch can also add an image inside an existing row.
  const afterRows = settle => queueMicrotask(() => {
    if (live || range.pictureAdded) queueMicrotask(settle);
    else settle();
  });
  let start = host.messageStart, messages = host.messages, height, reader, live, attached = true;
  const controller = {
    hostUpdate() {
      const same = session === host.sessionId && machine === host.machineId;
      const flow = host.scrollFlows;
      range.pictureAdded = false;
      const measured = range.sample();
      if (!same) handoff.clear();
      else handoff.capture();
      reader = undefined;
      live = same && start === host.messageStart && messages !== host.messages;
      // Tool call/result folding moves unsaved rows by a different amount
      // than the raw history cursor. Keep their Lit slots (and decoded
      // images) across prepends, excluding any simultaneous live suffix.
      if (!same || host.messageStart > start) host.codeflareSlotOffset = 0;
      else if (host.messageStart < start && messages?.length) {
        const records = start - host.messageStart;
        // Leading results may fold into earlier calls. Prefer the first
        // conversation row after them, before the growing live suffix.
        const first = messages.findIndex(row => row?.role !== 'tool');
        const slot = first < 0 ? messages.length - 1 : first;
        const retained = retainedSlot(messages, host.messages, slot, records);
        if (retained !== undefined) host.codeflareSlotOffset = (host.codeflareSlotOffset ?? 0) + records - (retained - slot);
      }
      // Capture even at the live edge. An upward gesture can pause follow
      // between insertion and the native prepend correction.
      if (same && host.messageStart < start && host.behaviors.anchorPrepends && !flow.restoration) {
        const chat = root.querySelector('.chat');
        const marks = measured ?? (chat && (chat.clientHeight ? range.capture(chat) : range.defer(chat)));
        reader = marks?.visible;
        for (const mark of new Set([reader, range.recovery?.visible])) {
          if (!mark || mark.row.dataset.scrollAnchorId) continue;
          const retained = retainedSlot(messages, host.messages, Number(mark.index ?? mark.row.dataset.index) - start, start - host.messageStart);
          if (retained !== undefined) mark.index = host.messageStart + retained;
        }
      }
      start = host.messageStart;
      messages = host.messages;
      height = same && !loading && host.loadingMore
        ? root.querySelector('.history-boundary')?.getBoundingClientRect().height : undefined;
      loading = host.loadingMore;
      session = host.sessionId;
      machine = host.machineId;
    },
    hostUpdated() {
      range.watchRows();
      handoff.settle();
      if (height) {
        const boundary = root.querySelector('.history-boundary');
        if (boundary) {
          boundary.style.boxSizing = 'border-box';
          boundary.style.minHeight = `${height}px`;
        }
      }
      const flow = host.scrollFlows;
      const pending = flow.prepend;
      const mark = reader;
      const { sessionId, machineId } = host;
      if (!pending && !mark) {
        if (live) afterRows(() => {
          if (attached && host.scrollFlows === flow && sessionId === host.sessionId && machineId === host.machineId) range.settle();
        });
        return;
      }
      // A full Lit list replacement may already have clamped scrollTop. Only
      // movement after that render can be input during the pending correction.
      // A stock jump records a new baseline synchronously. An upward gesture
      // can also reach zero but does not commit navigation before paint.
      const baseline = flow.tail.lastPosition;
      const scroller = root.querySelector('.chat');
      const renderedTop = scroller?.scrollHeight ? scroller.scrollTop : undefined;
      const layout = { expected: renderedTop, ...range.pending };
      range.pending = layout;
      afterRows(() => {
        if (range.pending !== layout) return;
        range.pending = undefined;
        if (!attached || flow.disposed || flow.restoration || host.scrollFlows !== flow
            || sessionId !== host.sessionId || machineId !== host.machineId) return;
        const chat = root.querySelector('.chat');
        if (!chat) return;
        if (!flow.prepend && chat.scrollTop === 0 && (pending || renderedTop > 0) &&
            flow.tail.lastPosition !== baseline && flow.tail.lastPosition?.top === 0) return range.reset();
        range.advance(chat, layout);
        if (!chat.clientHeight) return range.defer(chat, layout);
        if (pending && flow.prepend === pending) {
          // Finish the native prepend before a wheel event can cancel it. Leave
          // the scheduled frame alone: it may be needed for later layout work.
          flow.flushViewport();
        } else if (flow.prepend) return;
        if (flow.followingLive) {
          // Finish follow before input can interrupt it, including when
          // the unsaved tail had no native prepend anchor.
          finishFollow(flow);
          return;
        }
        if (!resolveLandmark(chat, mark)) return;
        // Stock rounds each page separately and cannot anchor unsaved text.
        // Correct only the residual, preserving any intervening gesture.
        range.commit(chat, mark);
      });
    },
  };
  host.addController(controller);
  return () => {
    attached = false;
    host.removeController(controller);
    delete host.codeflareSlotOffset;
    handoff.clear();
    stopRange();
  };
}

// CSS hides the event rows themselves. Anchor a surviving conversation row
// rather than an event that is about to disappear, even for an unsaved reply.
export function changeEventsVisibility(root, apply) {
  // Re-evaluate the lazy image branch even when an already open Live
  // events group is revealed without a new message or disclosure toggle.
  root?.host.requestUpdate?.();
  const flow = root?.host.scrollFlows;
  const chat = root?.querySelector('.chat');
  if (!flow || flow.restoration || !chat) return apply();
  const range = readingRanges.get(root);
  const measured = range?.sample();
  if (range?.pending || !chat.clientHeight) {
    const layout = range?.pending ?? range?.defer(chat);
    apply();
    if (range?.pending) range.advance(chat, layout, true);
    else trackLimit(chat, layout);
    return;
  }
  const mark = flow.followingLive ? undefined : measured?.visible ?? readingLandmark(chat);
  apply();
  if (!flow.followingLive) {
    if (range && mark) range.commit(chat, mark);
    else if (mark) commitReading(flow, chat, undefined, { target: mark.top, visible: mark });
    return;
  }
  if (range) range.rounding = 0;
  flow.commitViewport({ kind: 'tail', form: false });
}

// A stock page counts raw records, most of which can be hidden Events.
// Let the native pager own the cursor, scroll anchor and manual retries.
export function historyBackfill(root, scheduleFill) {
  const { host, ownerDocument: doc } = root;
  const win = doc.defaultView;
  let session, machine, requested, parked = false;
  const visible = () => !parked && !doc.hidden;
  const recordRequest = () => {
    session = host.sessionId;
    machine = host.machineId;
    // Stock can start a top-of-list read from the cached tail before the
    // selected snapshot is ready. It cannot consume the ready view's turn.
    requested = visible() && host.historyReady ? host.messageStart : undefined;
  };
  // The manual control can be used while automatic fill is disabled. A
  // later Events toggle must not silently retry that stalled request.
  const clicked = event => {
    const button = event.target.closest?.('.history-load-button');
    if (button && !button.disabled) recordRequest();
  };
  root.addEventListener('click', clicked, true);
  // Native restoration or top-of-list paging can already be in progress
  // before the plugin attaches, without a click on the manual control.
  const pending = () => host.loadingMore || host.loadMoreRequested;
  // A page can commit its earlier cursor before the loading flag falls.
  // Do not attribute the still-pending request to that next cursor.
  let inFlight = pending();
  if (inFlight) recordRequest();
  // The native top trigger rearms only after scrolling away. A short chat
  // cannot do that. Retire only a read spanning suspension, not a previous
  // settled failure. Still wait for the native request to finish before fill.
  const visibility = () => {
    if (visible()) scheduleFill?.();
    else if (pending()) {
      inFlight = true;
      requested = undefined;
    }
  };
  const park = () => { parked = true; visibility(); };
  const restore = () => { parked = false; visibility(); };
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('pagehide', park);
  win.addEventListener('pageshow', restore);
  // A fresh snapshot can expose a previously successful cursor again. Compare
  // with the actual request, not the last render: a newer read may have begun.
  const syncCursor = () => {
    if (session !== host.sessionId || machine !== host.machineId || requested !== host.messageStart) requested = undefined;
  };
  // Native top-of-list and restoration requests can settle between two
  // fill frames. Observe the loading render itself, not the disabled button
  // rendered on completion (it may already belong to the next cursor).
  let cursor = host.messageStart, view = host.sessionId, device = host.machineId;
  const controller = { hostUpdate() {
    syncCursor();
    const unchanged = cursor === host.messageStart && view === host.sessionId && device === host.machineId;
    if (pending() && !inFlight && (host.loadingMore || unchanged)) recordRequest();
    inFlight = pending();
    cursor = host.messageStart;
    view = host.sessionId;
    device = host.machineId;
  } };
  host.addController(controller);
  const fill = () => {
    syncCursor();
    if (pending()) {
      if (!inFlight) recordRequest();
      inFlight = true;
      return;
    }
    inFlight = false;
    if (!visible() || !host.sessionId || !host.historyReady || !host.hasMore || !(host.messageStart > 0)) return;
    const chat = root.querySelector('.chat');
    const earlier = chat && root.querySelector('.history-load-button');
    if (!earlier || !chat.clientHeight) return;
    // Pi Web clears loadMoreRequested after rendering the button disabled.
    // Only render the list again to restore a manual control. Automatic fill
    // can use the same guarded native request as the button on this frame.
    const manual = () => { if (earlier.disabled) host.requestUpdate(); };
    if (host.messageStart === requested || !doc.documentElement.hasAttribute('data-codeflare-events-hidden')) return manual();
    if (chat.scrollHeight > chat.clientHeight) return manual();
    if (!host.onLoadMore) return;
    recordRequest();
    host.requestLoadMore();
    inFlight = pending();
  };
  fill.dispose = () => {
    doc.removeEventListener('visibilitychange', visibility);
    win.removeEventListener('pagehide', park);
    win.removeEventListener('pageshow', restore);
    host.removeController(controller);
    root.removeEventListener('click', clicked, true);
  };
  return fill;
}

export function observeUserRowSpacing(root, afterRefresh) {
  const marker = 'data-codeflare-after-user-row';
  const transition = 'data-codeflare-speaker-transition';
  // The tool body lives in a separate shadow root. Mirror its confirmed state
  // on the renderer so the existing spacing observer sees live changes too.
  const standalone = 'article.tool-execution-shell > pi-web-transcript-renderer';
  const markResult = host => {
    const confirmed = !!host.shadowRoot?.querySelector('.codeflare-workflow-result');
    host.classList.toggle('codeflare-result-renderer', confirmed);
    host.classList.toggle('codeflare-silent-renderer', !!host.shadowRoot?.querySelector('.codeflare-workflow-silent'));
  };
  const onLayout = ({ target }) => {
    if (target.matches(standalone)) markResult(target);
  };
  const refresh = () => {
    const transcript = root.querySelector('.chat');
    if (!transcript) return;
    let previous, spacingChanged = false;
    for (const row of transcript.children) {
      // Hidden events do not break adjacency. A mixed row can still contain a reply.
      if (row.matches('article.msg.system, details.event-group, article.tool-execution-shell:not(:has(> :not(.codeflare-silent-renderer)))')) continue;
      let speaker;
      if (row.matches('article:has(formatted-text.codeflare-questionnaire)')) speaker = 'questionnaire';
      else if (row.matches('article[data-speaker="user"]')) speaker = 'user';
      else if (row.matches('article[data-speaker="assistant"], article:has(> .codeflare-result-renderer)')) speaker = 'assistant';
      const userSide = role => role === 'user' || role === 'questionnaire';
      const adjacent = userSide(speaker) && userSide(previous);
      const changesSide = (userSide(speaker) && previous === 'assistant')
        || (speaker === 'assistant' && userSide(previous));
      spacingChanged ||= row.hasAttribute(marker) !== adjacent || row.hasAttribute(transition) !== changesSide;
      row.toggleAttribute(marker, adjacent);
      row.toggleAttribute(transition, changesSide);
      previous = speaker;
    }
    // Margins can move the entire conversation without resizing any row.
    if (spacingChanged) readingRanges.get(root)?.settle();
    afterRefresh?.();
  };
  root.addEventListener('content-layout-changed', onLayout, true);
  for (const host of root.querySelectorAll(standalone)) markResult(host);
  const observer = new MutationObserver(records => {
    if (records.some(record => record.attributeName !== 'disabled')) refresh();
    else if (records.some(record => record.target.matches('.history-load-button'))) afterRefresh?.();
  });
  observer.observe(root, { subtree: true, childList: true, attributeFilter: ['class', 'disabled'] });
  refresh();
  return () => {
    observer.disconnect();
    root.removeEventListener('content-layout-changed', onLayout, true);
    for (const host of root.querySelectorAll('.codeflare-result-renderer, .codeflare-silent-renderer')) {
      host.classList.remove('codeflare-result-renderer', 'codeflare-silent-renderer');
    }
    for (const row of root.querySelectorAll(`[${marker}], [${transition}]`)) {
      row.removeAttribute(marker);
      row.removeAttribute(transition);
    }
  };
}

function activateEventsToggle({ lifetimeSignal }) {
  const shell = document.querySelector('pi-web-app')?.shadowRoot;
  if (!shell || !location.pathname.startsWith('/api/pi-web/')) return;
  const page = document.documentElement;
  page.setAttribute('data-codeflare-vibe-events', '');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-button ui-button--icon codeflare-workflow-button codeflare-events-toggle';
  button.setAttribute('aria-label', 'Events');
  // MDI flip-vertical (Pictogrammers, Apache-2.0).
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const glyph = document.createElementNS(svg.namespaceURI, 'path');
  glyph.setAttribute('d', 'M3 15V17H5V15M15 19V21H17V19M19 3H5C3.9 3 3 3.9 3 5V9H5V5H19V9H21V5C21 3.9 20.1 3 19 3M21 19H19V21C20.1 21 21 20.1 21 19M1 11V13H23V11M7 19V21H9V19M19 15V17H21V15M11 19V21H13V19M3 19C3 20.1 3.9 21 5 21V19Z');
  svg.append(glyph);
  button.append(svg);
  let shown = false, fill, frame;
  const scheduleFill = () => {
    if (fill && frame === undefined) frame = requestAnimationFrame(() => {
      frame = undefined;
      fill?.();
    });
  };
  shell.addEventListener('codeflare-transcript-readiness', scheduleFill, { signal: lifetimeSignal });
  const render = () => {
    page.toggleAttribute('data-codeflare-events-hidden', !shown);
    scheduleFill();
    button.setAttribute('aria-pressed', String(shown));
    button.ariaDescription = shown ? 'Hide events' : 'Show events';
  };
  bindWorkflowTooltip(button, lifetimeSignal);
  button.addEventListener('click', () => {
    shown = !shown;
    changeEventsVisibility(chatRoot, render);
  }, { signal: lifetimeSignal });
  let tabs;
  const place = () => {
    const tabList = tabs?.querySelector('.mobile-tabs-frame > .mobile-tabs');
    // Insert before the Lit marker for the trailing control, not inside it.
    if (tabList && tabList.nextSibling !== button) tabList.after(button);
  };
  const tabObserver = new MutationObserver(place);
  let chatRoot, composer, stopSpacing, stopHistory;
  const markEmbedded = (previous, next) => {
    if (previous !== next) {
      previous?.removeAttribute('data-codeflare-embedded-vibe');
      next?.setAttribute('data-codeflare-embedded-vibe', '');
    }
    return next;
  };
  const attach = () => {
    const nextChat = shell.querySelector('chat-view')?.shadowRoot;
    if (nextChat !== chatRoot) {
      stopSpacing?.();
      stopHistory?.();
      markEmbedded(chatRoot?.host, nextChat?.host);
      chatRoot = nextChat;
      fill?.dispose();
      fill = chatRoot ? historyBackfill(chatRoot, scheduleFill) : undefined;
      stopSpacing = chatRoot ? observeUserRowSpacing(chatRoot, scheduleFill) : undefined;
      stopHistory = chatRoot ? observeHistoryPosition(chatRoot, scheduleFill) : undefined;
    }
    composer = markEmbedded(composer, shell.querySelector('prompt-editor'));
    const next = shell.querySelector('main > app-mobile-main-tabs')?.shadowRoot;
    if (next !== tabs) {
      tabObserver.disconnect();
      tabs?.host.removeAttribute('data-codeflare-events-header');
      tabs = next;
      tabs?.host.setAttribute('data-codeflare-events-header', '');
      if (tabs) tabObserver.observe(tabs, { childList: true, subtree: true });
    }
    place();
  };
  const shellObserver = new MutationObserver(attach);
  shellObserver.observe(shell, { childList: true, subtree: true });
  render();
  attach();
  lifetimeSignal.addEventListener('abort', () => {
    shellObserver.disconnect();
    tabObserver.disconnect();
    cancelAnimationFrame(frame);
    stopSpacing?.();
    stopHistory?.();
    fill?.dispose();
    markEmbedded(chatRoot?.host);
    markEmbedded(composer);
    tabs?.host.removeAttribute('data-codeflare-events-header');
    button.remove();
    page.removeAttribute('data-codeflare-events-hidden');
    page.removeAttribute('data-codeflare-vibe-events');
  }, { once: true });
}

export default {
  apiVersion: 5,
  name: 'Codeflare Chat presentation',
  activate(context) {
    activateTranscriptIntent(context);
    activateStatusBars(context);
    brandComposer(context);
    activateWorkflowButtons(context);
    activateEventsToggle(context);
    hideStaleConversationNotice(context);
    hideEmptySessionTitle(context);
    fixVibeNavigation(context);
    const embedded = location.pathname.startsWith('/api/pi-web/');
    return { contributions: {
      transcriptRenderers: embedded ? [workflowResultRenderer(context.html)] : [],
      stylesheets: embedded && document.documentElement.hasAttribute('data-codeflare-startup-styles') ? [] : [
        { id: 'footer', url: new URL('./footer.css', import.meta.url).href },
        ...(embedded
          ? [{ id: 'mono', url: new URL('/fonts/mono.css', import.meta.url).href }]
          : []),
      ],
    } };
  },
};
