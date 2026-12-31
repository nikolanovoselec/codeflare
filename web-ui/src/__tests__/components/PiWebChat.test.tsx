import { loadChatFrame } from '../helpers/loadChatFrame';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PiWebStatus } from '../../api/pi-web';
import PiWebChat from '../../components/PiWebChat';
import { saveSettings } from '../../lib/settings';
import PiWebSwitchControls from '../../components/PiWebSwitchControls';

const SESSION_ID = 'abcdef1234567890';
const GENERATION = 7;
const ATTACHMENT = "00000000-0000-4000-8000-000000000001";
const SCOPE = `/api/pi-web/${SESSION_ID}/g/${GENERATION}/a/${ATTACHMENT}/`;
const CHAT_URL = `${SCOPE}?project=project-a&workspace=workspace-a&session=native-pi-a&view=chat`;
const ENTERING_CODE = 'Entering Code mode...';
const active = { phase: 'active' as const, surface: 'chat' as const, chatUrl: CHAT_URL };
const waiting = { ...active, phase: 'waiting' as const, target: 'terminal' as const };
const stopping = { ...waiting, phase: 'stopping' as const };
const cancelled = { ...active, phase: 'cancelled' as const };
const releasing = { ...active, phase: 'releasing' as const };
const opening = { phase: 'opening' as const, surface: null };

function chatFrame(): HTMLIFrameElement {
  const frame = screen.getByTitle(/chat/i);
  if (!(frame instanceof HTMLIFrameElement)) throw new Error('The stock Chat view needs its own titled frame');
  return frame;
}

// The observer (or queued focus sample) publishes the height first; Solid then commits the panel style.
function afterHistoryMutation() {
  return new Promise<void>(resolve => queueMicrotask(resolve));
}

describe('REQ-AGENT-346: Vibe workflow labels', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  function prepareComposer(width = 390, vibeEnterSends?: boolean) {
    const [status, setStatus] = createSignal<PiWebStatus>(active);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, width, offsetTop: 0, offsetLeft: 0, scale: 1 });
    vi.stubGlobal('visualViewport', width > 640 ? undefined : viewport);
    const view = render(() => <div class="layout-workspace layout-workspace--chat" data-chat-compact="">
      <header />
      <div class="repository-restore-anchor--chat"><section class="repository-restore-notices" /></div>
      <div class="pi-web-chat">
        <div class="pi-web-chat pi-web-chat--active">
          <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} vibeEnterSends={vibeEnterSends} />
        </div>
      </div>
    </div>);
    const frame = chatFrame();
    const notices = view.container.querySelector('.repository-restore-notices')!;
    notices.getBoundingClientRect = () => new DOMRect(16, window.innerHeight - 16, 350, 0);
    const doc = frame.contentDocument!;
    Object.defineProperty(doc, 'URL', { value: frame.src });
    if (!doc.documentElement) doc.appendChild(doc.createElement('html'));
    if (!doc.body) doc.documentElement.appendChild(doc.createElement('body'));
    const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
    shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view><div slot="composer"><prompt-editor></prompt-editor></div></conversation-layout></main>';
    const editor = shell.querySelector('prompt-editor')!.attachShadow({ mode: 'open' });
    editor.innerHTML = '<div class="editor-input"><div class="cm-content" tabindex="0" contenteditable="true">my draft</div></div>'
      + '<button data-composer-action="thinking">Reasoning</button>'
      + ['Tasks & Graphs', 'Validator', 'Loop', 'Goal'].map(name => `<button class="codeflare-workflow-button" aria-label="${name}" aria-pressed="false"></button>`).join('')
      + '<button>Send</button><button>Stop</button>';
    const input = editor.querySelector<HTMLElement>('.cm-content')!;
    const buttons = Array.from(editor.querySelectorAll<HTMLButtonElement>('.codeflare-workflow-button'));
    let frameTop = 260;
    frame.getBoundingClientRect = () => new DOMRect(0, frameTop, width, 200);
    frame.style.border = 'none';
    editor.querySelector('.editor-input')!.getBoundingClientRect = () => new DOMRect(0, 44, width, 88);
    buttons.forEach((button, index) => { button.getBoundingClientRect = () => new DOMRect(width - 290 + 44 * index, 132, 44, 44); });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent === 'Validator' ? 76 : 43;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(21);
    const load = () => fireEvent.load(frame);
    const background = (value: boolean) => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const focus = () => { input.blur(); input.focus(); };
    const resize = (inset: number) => {
      frameTop = window.innerHeight - inset - 200;
      viewport.height = window.innerHeight - inset;
      viewport.dispatchEvent(new Event('resize'));
    };
    return { frame, doc, shell, editor, view, input, buttons, load, background, focus, resize, setStatus };
  }

  it('REQ-AGENT-311 AC6: a refused Code switch preserves the Vibe draft, Enter preference and workflow labels', async () => {
    const { frame, editor, input, load, setStatus, view } = prepareComposer(390, false);
    const composer = Object.assign(editor.host, { shortcuts: { 'composer.send.desktop': 'enter', 'composer.send.mobile': null } });
    load();
    await vi.advanceTimersByTimeAsync(32);
    expect(composer.shortcuts['composer.send.desktop']).toBe('shift+enter');
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();

    setStatus({ ...active, phase: 'failed', target: 'terminal' });
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Chat is still open. Code did not start.')).toBeVisible();
    expect(chatFrame()).toBe(frame);
    expect(frame).toBeVisible();
    expect(input.isConnected).toBe(true);
    expect(input.textContent).toBe('my draft');
    expect(composer.shortcuts['composer.send.desktop']).toBe('shift+enter');
    expect(composer.shortcuts['composer.send.mobile']).toBe('shift+enter');
    for (const name of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal']) expect(screen.getByText(name)).toBeVisible();
    view.unmount();
  });

  it.each([320, 390, 800])('shows the four hints for three seconds on load without keyboard or focus at %ipx', async width => {
    const { load, view, input, editor, shell } = prepareComposer(width);
    load();
    await vi.advanceTimersByTimeAsync(32);
    for (const name of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal']) expect(screen.getByText(name)).toBeVisible();
    expect(screen.getByText('Tasks & Graphs').textContent).toBe('Tasks &\nGraphs');
    expect(editor.activeElement).toBeNull();
    expect(input.textContent).toBe('my draft');
    // Routine Chat updates must neither prolong the hint nor replay it.
    shell.querySelector('main')!.classList.add('updated');
    await vi.advanceTimersByTimeAsync(2967);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    shell.querySelector('main')!.classList.remove('updated');
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    view.unmount();
  });

  it('waits for the selected transcript and late workflow buttons, then shows labels without focusing', async () => {
    const { doc, shell, editor, buttons, load, view } = prepareComposer();
    doc.documentElement.setAttribute('data-codeflare-transcript-readiness', '');
    doc.documentElement.setAttribute('data-pi-web-loading', '');
    const history = Object.assign(shell.querySelector('chat-view')!, { sessionId: 'native-pi-a', historyReady: false });
    load();
    await vi.advanceTimersByTimeAsync(3500);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    doc.documentElement.removeAttribute('data-pi-web-loading');
    await vi.advanceTimersByTimeAsync(100);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    buttons[3].remove();
    history.historyReady = true;
    doc.dispatchEvent(new Event('codeflare-transcript-readiness'));
    await vi.advanceTimersByTimeAsync(3500);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    editor.append(buttons[3]);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    expect(editor.activeElement).toBeNull();
    view.unmount();
  });

  it('does not spend the hint interval while the loaded frame still has no layout', async () => {
    const { frame, load, resize, view } = prepareComposer();
    const measured = frame.getBoundingClientRect;
    frame.getBoundingClientRect = () => new DOMRect();
    load();
    await vi.advanceTimersByTimeAsync(5000);
    const hint = screen.queryByText('Tasks & Graphs');
    if (hint) expect(hint).not.toBeVisible();
    frame.getBoundingClientRect = measured;
    resize(0);
    await vi.advanceTimersByTimeAsync(2999);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    view.unmount();
  });

  it('waits for Open and replays only on the selected session when a retained frame returns', async () => {
    const { frame, load, background, editor, view } = prepareComposer(800);
    const panel = frame.closest<HTMLElement>('.pi-web-chat--active')!;
    const startup = panel.parentElement!;
    startup.setAttribute('inert', '');
    load();
    await vi.advanceTimersByTimeAsync(6000);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    startup.removeAttribute('inert');
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Goal')).toBeVisible();
    panel.classList.remove('pi-web-chat--active');
    panel.style.display = 'none';
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Goal')).toBeNull();
    background(true);
    await Promise.resolve();
    background(false);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Goal')).toBeNull();
    panel.style.removeProperty('display');
    panel.classList.add('pi-web-chat--active');
    await vi.advanceTimersByTimeAsync(2999);
    expect(screen.getByText('Goal')).toBeVisible();
    expect(chatFrame()).toBe(frame);
    expect(editor.activeElement).toBeNull();
    view.unmount();
  });

  it('shows compact labels above the returning Dashboard header throughout its entrance without a resize', async () => {
    const { frame, load, view, editor, focus } = prepareComposer(800);
    const workspace = frame.closest('.layout-workspace')!;
    const pane = frame.closest('.pi-web-chat--active')!.parentElement!;
    const header = workspace.querySelector('header')!;
    const settled = new DOMRect(0, 212, 800, 48);
    header.getBoundingClientRect = () => settled;
    load();
    await vi.advanceTimersByTimeAsync(3500);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    pane.setAttribute('inert', '');
    header.remove();
    await vi.advanceTimersByTimeAsync(32);
    // Dashboard retains the frame. Only the returning header slides up by 8px.
    workspace.prepend(header);
    header.getBoundingClientRect = () => new DOMRect(0, settled.top + 8, 800, 48);
    pane.removeAttribute('inert');
    await vi.advanceTimersByTimeAsync(32);
    for (const name of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal']) {
      const label = screen.getByText(name);
      expect(label).toBeVisible();
      expect(parseFloat(label.style.top) + label.offsetHeight).toBeLessThan(settled.top);
    }
    header.getBoundingClientRect = () => settled;
    await vi.advanceTimersByTimeAsync(2967);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    expect(chatFrame()).toBe(frame);
    expect(editor.activeElement).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    focus();
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    view.unmount();
  });

  it('gives each foreground return a fresh interval and reads the shared preference again', async () => {
    const { load, background, view } = prepareComposer();
    background(true);
    load();
    await vi.advanceTimersByTimeAsync(3500);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    background(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    background(true);
    await Promise.resolve();
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    background(false);
    await vi.advanceTimersByTimeAsync(2999);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    saveSettings({ showButtonLabels: false });
    background(true);
    await Promise.resolve();
    background(false);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    saveSettings({ showButtonLabels: true });
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Tasks & Graphs')).toBeVisible();
    view.unmount();
  });

  it('keeps expired labels hidden across repeated desktop prompt focus and frame switches', async () => {
    const { frame, editor, input, focus, load, view } = prepareComposer(1024);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    load();
    await vi.advanceTimersByTimeAsync(32);
    const labels = ['Tasks & Graphs', 'Validator', 'Loop', 'Goal'];
    for (const name of labels) expect(screen.getByText(name)).toBeVisible();
    await vi.advanceTimersByTimeAsync(3000);
    for (const name of labels) expect(screen.queryByText(name)).toBeNull();
    for (let i = 0; i < 2; i++) {
      window.dispatchEvent(new Event('blur'));
      frame.contentWindow!.dispatchEvent(new Event('focus'));
      focus();
      await vi.advanceTimersByTimeAsync(32);
      expect(editor.activeElement).toBe(input);
      for (const name of labels) expect(screen.queryByText(name)).toBeNull();
      input.blur();
      frame.contentWindow!.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      for (const name of labels) expect(screen.queryByText(name)).toBeNull();
    }
    view.unmount();
  });

  it('replays the four labels after returning from another desktop app without hiding the tab', async () => {
    const { frame, load, view } = prepareComposer(1024);
    const foreground = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    load();
    for (const target of [window, frame.contentWindow!]) {
      await vi.advanceTimersByTimeAsync(3100);
      expect(screen.queryByText('Goal')).toBeNull();
      foreground.mockReturnValue(false);
      target.dispatchEvent(new Event('blur'));
      foreground.mockReturnValue(true);
      target.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(32);
      for (const name of ['Tasks & Graphs', 'Validator', 'Loop', 'Goal']) expect(screen.getByText(name)).toBeVisible();
    }
    view.unmount();
  });

  it('shows Task through Goal above compact Chat and follows keyboard changes without extending the hint on resize', async () => {
    const { input, buttons, focus, resize, load, view } = prepareComposer();
    load();
    focus();
    await vi.advanceTimersByTimeAsync(32);
    const captions = ['Tasks & Graphs', 'Validator', 'Loop', 'Goal'].map(name => screen.getByText(name));
    for (const caption of captions) {
      expect(caption).toBeVisible();
      expect(caption.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(parseFloat(caption.style.top)).toBeLessThan(260);
    }
    const initial = captions[0].style.top;
    resize(300);
    await vi.advanceTimersByTimeAsync(1000);
    resize(330);
    await vi.advanceTimersByTimeAsync(1200);
    expect(screen.getByText('Tasks & Graphs').style.top).not.toBe(initial);
    expect(buttons[0]).toHaveAccessibleName('Tasks & Graphs');
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'false');
    expect(input.getRootNode()).toHaveProperty('activeElement', input);
    expect(input.textContent).toBe('my draft');
    await vi.advanceTimersByTimeAsync(900);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    view.unmount();
  });

  it('places compact desktop captions above the attached header, ignoring the empty notification region', async () => {
    const { load, view } = prepareComposer(800);
    view.container.querySelector('header')!.getBoundingClientRect = () => new DOMRect(0, 212, 800, 48);
    load();
    await vi.advanceTimersByTimeAsync(32);
    const task = screen.getByText('Tasks & Graphs');
    expect(task).toBeVisible();
    expect(parseFloat(task.style.top) + task.offsetHeight).toBeLessThan(212);
    expect(parseFloat(task.style.left)).toBeGreaterThan(480);
    view.unmount();
  });

  it('keeps expanded hints in the transcript pane and dismisses them before a workflow interaction', async () => {
    const { frame, shell, view, buttons, load } = prepareComposer();
    frame.closest('.layout-workspace')!.removeAttribute('data-chat-compact');
    frame.getBoundingClientRect = () => new DOMRect(0, 50, 390, 450);
    shell.querySelector('chat-view')!.getBoundingClientRect = () => new DOMRect(0, 44, 390, 250);
    const root = buttons[0].getRootNode() as ShadowRoot;
    root.querySelector('.editor-input')!.getBoundingClientRect = () => new DOMRect(0, 294, 390, 88);
    buttons.forEach((button, index) => { button.getBoundingClientRect = () => new DOMRect(100 + 44 * index, 382, 44, 44); });
    load();
    await vi.advanceTimersByTimeAsync(32);
    expect(parseFloat(screen.getByText('Tasks & Graphs').style.top)).toBeGreaterThan(94);
    expect(parseFloat(screen.getByText('Tasks & Graphs').style.top)).toBeLessThan(344);
    fireEvent.pointerDown(buttons[0], { composed: true });
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    view.unmount();
  });

  it('honors Show button labels on every keyboard opening and clears labels on typing, Files, and frame disposal', async () => {
    const { focus, resize, input, shell, load, view } = prepareComposer();
    saveSettings({ showButtonLabels: false });
    load();
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    focus();
    resize(300);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    resize(0);
    await Promise.resolve();
    saveSettings({ showButtonLabels: true });
    resize(300);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Tasks & Graphs')).toBeInTheDocument();
    fireEvent.input(input, { composed: true });
    resize(310);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    focus();
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    resize(0);
    await Promise.resolve();
    resize(300);
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Tasks & Graphs')).toBeInTheDocument();
    const main = shell.querySelector('main')!;
    main.className = 'files-view';
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    focus();
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
    input.blur();
    main.className = 'chat-view';
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.getByText('Tasks & Graphs')).toBeInTheDocument();
    view.unmount();
    focus();
    await vi.advanceTimersByTimeAsync(32);
    expect(screen.queryByText('Tasks & Graphs')).toBeNull();
  });
});

describe('Vibe attention recovery', () => {
  it.each(['', '&cfWorkflow=1', '&cfWorkflow=2&cfWorkflow=2', '&cfWorkflow=2'])('negotiates private validation only on the advertising attachment (%s)', async suffix => {
    const v2 = suffix === '&cfWorkflow=2';
    const clients: Socket[] = [];
    class Socket {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      url: URL;
      constructor(url: string) { this.url = new URL(url); clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
      send() {}
      receive(payload: object) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    }
    vi.stubGlobal('WebSocket', Socket);
    const chatUrl = CHAT_URL + suffix;
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={{ ...active, chatUrl }} />);
    try {
      const socket = clients[0]!;
      expect(socket.url.search).toBe(v2 ? '?cfWorkflow=2' : '');
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: new URL(chatUrl, location.origin).href });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { configurable: true, value: doc });
      fireEvent.load(frame);
      const state = doc.documentElement.dataset;
      const flags = { type: 'workflow-state', loop: 'enabled', goal: 'resumable', todo: 'active' };
      socket.receive(flags);
      await Promise.resolve();
      expect(state.codeflareValidatorState).toBe('unavailable');
      expect(state.codeflareLoopState).toBe('enabled');
      socket.receive({ ...flags, validator: 'paused', running: 999999, queued: 999999 });
      await Promise.resolve();
      expect(state.codeflareValidatorState).toBe(v2 ? 'paused' : 'unavailable');
      socket.receive({ ...flags, validator: 'enabled', packet: 'private' });
      socket.receive({ ...flags, validator: 'unrecognized' });
      await Promise.resolve();
      expect(state.codeflareValidatorState).toBe(v2 ? 'paused' : 'unavailable');
      const requestId = 'task1';
      const replies: unknown[] = [];
      doc.addEventListener('codeflare-todo-list', event => replies.push((event as CustomEvent).detail));
      doc.dispatchEvent(new CustomEvent('codeflare-todo-open', { detail: { requestId } }));
      const task = { id: 1, subject: 'Publish', status: 'pending', blockedBy: [], validation: 'reopened', reason: 'Missing receipt' };
      const response = { type: 'todo-list', requestId, revision: 'version1', tasks: [task] };
      for (const invalid of [{ reason: 'a\nb' }, { reason: 'a'.repeat(241) }, { packet: {} }, { validation: 'approved' }, { validation: 'accepted' }]) {
        socket.receive({ ...response, tasks: [{ ...task, ...invalid }] });
      }
      expect(replies).toEqual([]);
      socket.receive(response);
      expect(replies).toEqual(v2 ? [response] : []);
      const edit = { ...response, revision: 'version2', tasks: [{ ...task, reason: 'Missing signature' }] };
      const cleared = { ...response, revision: 'version3', tasks: [] };
      socket.receive(edit);
      socket.receive(cleared);
      const confirmed = v2 ? [response, edit, cleared] : [cleared];
      expect(replies).toEqual(confirmed);
      const invalidation = { type: 'todo-invalidated', requestId };
      socket.receive(invalidation);
      socket.receive({ ...response, tasks: [] });
      expect(replies).toEqual(confirmed);
      socket.close();
      await Promise.resolve();
      expect(state.codeflareValidatorState).toBeUndefined();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('REQ-AGENT-272: scopes workflow snapshots to the current Chat document and connection', async () => {
    vi.useFakeTimers();
    const clients: AttentionSocket[] = [];
    class AttentionSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      send = vi.fn();
      constructor() { clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
      receive(payload: object) { this.onmessage?.({ data: JSON.stringify({ type: 'workflow-state', ...payload }) }); }
    }
    vi.stubGlobal('WebSocket', AttentionSocket);
    const [status, setStatus] = createSignal<typeof active | typeof waiting>(active);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} />);
    const attrs = (doc: Document) => ['loop', 'goal'].map(workflow => doc.documentElement.getAttribute(`data-codeflare-${workflow}-state`));
    const load = (url = CHAT_URL) => {
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: new URL(url, location.origin).href });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { configurable: true, value: doc });
      fireEvent.load(frame);
      return doc;
    };
    try {
      const first = clients[0]!;
      first.receive({ loop: 'paused', goal: 'none' });
      const doc = load();
      expect(attrs(doc)).toEqual(['paused', 'none']);
      const busy = { loop: 'enabled', goal: 'active', todo: 'active', running: 2, queued: 1 };
      first.receive(busy);
      await Promise.resolve();
      const activity = (page: Document) => page.documentElement.getAttribute('data-codeflare-agents');
      expect(activity(doc)).toBe('2 agents running · 1 queued');
      first.receive({ ...busy, running: -1 });
      await Promise.resolve();
      expect(activity(doc)).toBe('2 agents running · 1 queued');
      first.receive({ ...busy, running: 0 });
      await Promise.resolve();
      expect(activity(doc)).toBe('1 agent queued');
      first.receive({ loop: 'enabled', goal: 'active', todo: 'active' });
      await Promise.resolve();
      expect(activity(doc)).toBeNull();
      first.receive({ ...busy, running: 1, queued: 0 });
      await Promise.resolve();
      expect(activity(doc)).toBe('1 agent running');
      expect(attrs(doc)).toEqual(['enabled', 'active']);
      expect(doc.documentElement.getAttribute('data-codeflare-todo-state')).toBe('active');
      setStatus(waiting);
      await Promise.resolve();
      expect(activity(doc)).toBeNull();
      expect(doc.documentElement.hasAttribute('data-codeflare-workflow-blocked')).toBe(true);
      expect(attrs(doc)).toEqual(['enabled', 'active']);
      setStatus(active);
      await Promise.resolve();
      expect(doc.documentElement.hasAttribute('data-codeflare-workflow-blocked')).toBe(false);
      first.receive({ loop: 'paused', goal: 'unverified' });
      first.receive({ loop: 'paused', goal: 'resumable', path: '/private' });
      await Promise.resolve();
      expect(attrs(doc)).toEqual(['enabled', 'active']);
      const foreign = load(`https://foreign.example${CHAT_URL}`);
      expect(activity(doc)).toBeNull();
      expect(activity(foreign)).toBeNull();
      expect(attrs(foreign)).toEqual([null, null]);
      expect(attrs(doc)).toEqual([null, null]);
      const reloaded = load();
      expect(attrs(reloaded)).toEqual(['enabled', 'active']);
      expect(activity(reloaded)).toBe('1 agent running');
      first.close();
      await Promise.resolve();
      expect(activity(reloaded)).toBeNull();
      expect(attrs(reloaded)).toEqual([null, null]);
      expect(reloaded.documentElement.hasAttribute('data-codeflare-todo-state')).toBe(false);
      await vi.advanceTimersByTimeAsync(3000);
      first.receive({ loop: 'paused', goal: 'none' });
      await Promise.resolve();
      expect(attrs(reloaded)).toEqual([null, null]);
      const second = clients[1]!;
      second.receive({ loop: 'paused', goal: 'resumable' });
      await Promise.resolve();
      expect(attrs(reloaded)).toEqual(['paused', 'resumable']);
      const replacementUrl = CHAT_URL.replace(ATTACHMENT, '00000000-0000-4000-8000-000000000002').replace('native-pi-a', 'native-pi-b');
      setStatus({ ...active, chatUrl: replacementUrl });
      await Promise.resolve();
      const replacement = load(replacementUrl);
      second.receive({ loop: 'enabled', goal: 'active' });
      await Promise.resolve();
      expect(attrs(reloaded)).toEqual([null, null]);
      expect(attrs(replacement)).toEqual([null, null]);
      clients[2]!.receive({ loop: 'unavailable', goal: 'unavailable' });
      await Promise.resolve();
      expect(attrs(replacement)).toEqual(['unavailable', 'unavailable']);
      expect(clients.every(client => client.send.mock.calls.length === 0)).toBe(true);
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('delivers Todo replies only to the current document and open request', async () => {
    const clients: AttentionSocket[] = [];
    class AttentionSocket {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      send = vi.fn();
      constructor() { clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
      receive(payload: object) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    }
    vi.stubGlobal('WebSocket', AttentionSocket);
    const [status, setStatus] = createSignal<typeof active | typeof waiting>(active);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} />);
    const load = (fireLoad = true) => {
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: new URL(CHAT_URL, location.origin).href });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { configurable: true, value: doc });
      if (fireLoad) fireEvent.load(frame);
      return doc;
    };
    const intent = (doc: Document, type: 'open' | 'close', requestId: string) =>
      doc.dispatchEvent(new CustomEvent(`codeflare-todo-${type}`, { detail: { requestId } }));
    const reportTodoOpen = (doc: Document, open: boolean) =>
      doc.dispatchEvent(new CustomEvent('codeflare-todo-fit', { detail: { open } }));
    const reservesNoticeSpace = () => chatFrame().matches('iframe[data-codeflare-todo-open]');
    try {
      const socket = clients[0]!;
      socket.receive({ type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active' });
      const first = load();
      expect(reservesNoticeSpace()).toBe(false);
      reportTodoOpen(first, true);
      expect(reservesNoticeSpace()).toBe(true);
      reportTodoOpen(first, false);
      expect(reservesNoticeSpace()).toBe(false);
      const old = vi.fn();
      first.addEventListener('codeflare-todo-list', old);
      intent(first, 'open', 'first');
      expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'todo-open', requestId: 'first' }));
      intent(first, 'close', 'first');
      expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'todo-close', requestId: 'first' }));
      socket.receive({ type: 'todo-list', requestId: 'first', revision: 'r1', tasks: [] });
      expect(old).not.toHaveBeenCalled();
      intent(first, 'open', 'navigating');
      expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'todo-open', requestId: 'navigating' }));
      reportTodoOpen(first, true);
      const current = load(false);
      reportTodoOpen(first, false);
      expect(reservesNoticeSpace()).toBe(true);
      const observed = vi.fn();
      current.addEventListener('codeflare-todo-list', observed);
      const lateReply = { type: 'todo-list', requestId: 'navigating', revision: 'r1',
        tasks: [{ id: 1, subject: 'Stale task', status: 'pending', blockedBy: [] }] };
      socket.receive(lateReply);
      expect(old).not.toHaveBeenCalled();
      expect(observed).not.toHaveBeenCalled();
      fireEvent.load(chatFrame());
      expect(reservesNoticeSpace()).toBe(false);
      reportTodoOpen(first, true);
      expect(reservesNoticeSpace()).toBe(false);
      reportTodoOpen(current, true);
      expect(reservesNoticeSpace()).toBe(true);
      socket.receive(lateReply);
      expect(old).not.toHaveBeenCalled();
      expect(observed).not.toHaveBeenCalled();
      intent(current, 'open', 'second');
      socket.receive({ type: 'todo-list', requestId: 'first', revision: 'r1', tasks: [] });
      expect(observed).not.toHaveBeenCalled();
      socket.receive({ type: 'todo-list', requestId: 'second', revision: 'r2', tasks: null });
      expect(observed).toHaveBeenCalledTimes(1);
      expect(observed.mock.calls[0]?.[0].detail.tasks).toBeNull();
      const invalidated = vi.fn();
      current.addEventListener('codeflare-todo-invalidated', invalidated);
      setStatus({ ...active });
      await Promise.resolve();
      expect(chatFrame().contentDocument).toBe(current);
      expect(invalidated).not.toHaveBeenCalled();
      socket.receive({ type: 'todo-list', requestId: 'second', revision: 'r2', tasks: [{ id: 2, subject: 'Still current', status: 'pending', blockedBy: [] }] });
      expect(observed.mock.lastCall?.[0].detail.tasks).toEqual([{ id: 2, subject: 'Still current', status: 'pending', blockedBy: [] }]);
      setStatus(waiting);
      await Promise.resolve();
      expect(invalidated.mock.lastCall?.[0].detail).toEqual({ requestId: 'second', revoked: true });
      expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'todo-close', requestId: 'second' }));
    } finally { view.unmount(); vi.unstubAllGlobals(); }
  });

  it.each(['new-branch', 'no-snapshot', 'no-reply'] as const)('REQ-AGENT-317: a retained Todo view only restarts after fresh workflow confirmation (%s)', async (result) => {
    vi.useFakeTimers();
    const clients: AttentionSocket[] = [];
    class AttentionSocket {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      sent: unknown[] = [];
      constructor() { clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
      send(data: string) { this.sent.push(JSON.parse(data)); }
      receive(payload: object) { this.onmessage?.({ data: JSON.stringify(payload) }); }
    }
    vi.stubGlobal('WebSocket', AttentionSocket);
    const [visible, setVisible] = createSignal(true);
    const view = render(() => <div hidden={!visible()}><PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} /></div>);
    try {
      const first = clients[0]!;
      first.receive({ type: 'workflow-state', loop: 'enabled', goal: 'active', todo: 'active' });
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: new URL(CHAT_URL, location.origin).href });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { configurable: true, value: doc });
      fireEvent.load(frame);
      setVisible(false);
      await vi.advanceTimersByTimeAsync(60_000);
      setVisible(true);
      await Promise.resolve();
      const workflowStates = () => ['todo', 'loop', 'goal'].map(key => doc.documentElement.getAttribute(`data-codeflare-${key}-state`));
      expect(workflowStates()).toEqual(['active', 'enabled', 'active']);
      const list = vi.fn();
      const retired = vi.fn();
      doc.addEventListener('codeflare-todo-list', list);
      doc.addEventListener('codeflare-todo-invalidated', retired);
      const open = (requestId: string, allowReconnect: boolean) =>
        doc.dispatchEvent(new CustomEvent('codeflare-todo-open', { detail: { requestId, allowReconnect } }));
      open('returning-chat', true);
      expect(first.sent).toContainEqual({ type: 'todo-open', requestId: 'returning-chat' });
      await vi.advanceTimersByTimeAsync(5_000);
      const renewed = clients[1]!;
      expect(renewed).toBeDefined();
      expect(workflowStates()).toEqual([null, null, null]);
      expect(retired.mock.lastCall?.[0].detail).toMatchObject({ requestId: 'returning-chat', revoked: true, reconnecting: true });
      expect(renewed.sent).toEqual([]);
      const reply = { type: 'todo-list', requestId: 'returning-chat', revision: 'r1',
        tasks: [{ id: 1, subject: 'Retired branch task', status: 'pending', blockedBy: [] }] };
      first.receive(reply);
      renewed.receive(reply);
      expect(list).not.toHaveBeenCalled();
      const flags = { type: 'workflow-state', loop: 'paused', goal: 'none', todo: 'active', running: 1, queued: 0 };
      if (result === 'no-snapshot') {
        // The replacement transport stalled before the popup could retry its read.
        await vi.advanceTimersByTimeAsync(15_000);
        expect(clients).toHaveLength(3);
        renewed.receive(flags);
        await Promise.resolve();
        expect(workflowStates()).toEqual([null, null, null]);
        expect(doc.documentElement.dataset.codeflareAgents).toBeUndefined();
        expect(renewed.sent).toEqual([]);
      }
      const current = result === 'no-snapshot' ? clients[2]! : renewed;
      current.receive(flags);
      await Promise.resolve();
      expect(chatFrame()).toBe(frame);
      expect(workflowStates()).toEqual(['active', 'paused', 'none']);
      expect(doc.documentElement.dataset.codeflareAgents).toBe('1 agent running');
      expect(current.sent).toEqual([]);
      open('current-branch', false);
      expect(current.sent).toEqual([{ type: 'todo-open', requestId: 'current-branch' }]);
      current.receive(reply);
      expect(list).not.toHaveBeenCalled();
      if (result === 'new-branch') current.receive({ ...reply, requestId: 'current-branch', revision: 'r2',
        tasks: [{ id: 2, subject: 'Current branch task', status: 'pending', blockedBy: [] }] });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(clients).toHaveLength(result === 'no-snapshot' ? 3 : 2);
      expect(workflowStates()).toEqual(result === 'new-branch' ? ['active', 'paused', 'none'] : [null, null, null]);
      expect(list.mock.calls.map(([event]) => event.detail.tasks)).toEqual([result === 'new-branch'
        ? [{ id: 2, subject: 'Current branch task', status: 'pending', blockedBy: [] }] : null]);
      if (result !== 'new-branch') {
        expect(list.mock.lastCall?.[0].detail).toMatchObject({ requestId: 'current-branch', tasks: null, exhausted: true });
        current.receive(flags);
        await Promise.resolve();
        expect(workflowStates()).toEqual(['active', 'paused', 'none']);
        current.receive({ ...reply, requestId: 'current-branch' });
        expect(list).toHaveBeenCalledTimes(1);
        expect(current.sent).toEqual([
          { type: 'todo-open', requestId: 'current-branch' },
          { type: 'todo-close', requestId: 'current-branch', refreshWorkflow: true },
        ]);
        expect(clients[clients.length - 1]).toBe(current);
      }
    } finally { view.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it.each(['closed', 'connecting', 'no initial state'] as const)('REQ-AGENT-316: visible Chat recovers workflow controls and counts without reloading (%s)', async failure => {
    vi.useFakeTimers();
    const clients: Socket[] = [];
    class Socket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      onopen?: () => void;
      constructor() { clients.push(this); }
      open() { this.readyState = 1; this.onopen?.(); }
      close() { this.readyState = 3; this.onclose?.(); }
      confirm() {
        this.onmessage?.({ data: JSON.stringify({ type: 'workflow-state', todo: 'active', loop: 'enabled', goal: 'resumable', running: 1, queued: 0 }) });
      }
    }
    vi.stubGlobal('WebSocket', Socket);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
    try {
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      const state = doc.documentElement.dataset;
      clients[0]!.open();
      clients[0]!.confirm();
      await Promise.resolve();
      expect(state.codeflareLoopState).toBe('enabled');
      clients[0]!.close();
      await Promise.resolve();
      expect(state.codeflareLoopState).toBeUndefined();
      await vi.advanceTimersByTimeAsync(3000);
      if (failure === 'closed') {
        clients[1]!.close();
        await vi.advanceTimersByTimeAsync(3000);
        clients[2]!.close();
        await vi.advanceTimersByTimeAsync(3000);
        clients[3]!.close();
      } else if (failure === 'no initial state') clients[1]!.open();
      const stale = clients[clients.length - 1]!;
      await vi.advanceTimersByTimeAsync(failure === 'closed' ? 6000 : 15_000);
      const current = clients[clients.length - 1]!;
      expect(current).not.toBe(stale);
      stale.open();
      stale.confirm();
      current.open();
      await Promise.resolve();
      expect(state.codeflareTodoState).toBeUndefined();
      expect(state.codeflareAgents).toBeUndefined();
      current.confirm();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state).toMatchObject({ codeflareTodoState: 'active', codeflareLoopState: 'enabled',
        codeflareGoalState: 'resumable', codeflareAgents: '1 agent running' });
      expect(chatFrame()).toBe(frame);
      expect(clients[clients.length - 1]).toBe(current);
    } finally {
      view.unmount();
      visibility.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it.each(['background', 'page cache', 'parked', 'hidden parked', 'closing', 'connecting'] as const)(
    'REQ-AGENT-316 AC7: resume requires fresh workflow confirmation without a socket close (%s)', async scenario => {
      vi.useFakeTimers();
      const clients: Socket[] = [];
      class Socket {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 1;
        onmessage?: (event: { data: string }) => void;
        onclose?: () => void;
        send = vi.fn();
        constructor(readonly url: URL) { clients.push(this); }
        close() { this.readyState = 2; } // No close delivery during suspension.
        receive(message: object) { this.onmessage?.({ data: JSON.stringify(message) }); }
      }
      vi.stubGlobal('WebSocket', Socket);
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const [selected, setSelected] = createSignal(true);
      const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} recoveryEnabled={selected()}
        status={{ ...active, chatUrl: CHAT_URL + '&cfWorkflow=2' }} />);
      try {
        const frame = loadChatFrame(chatFrame(), app => { app.textContent = 'Unsent draft'; });
        const doc = frame.contentDocument!;
        const flags = () => ['todo', 'validator', 'loop', 'goal'].map(key => doc.documentElement.getAttribute(`data-codeflare-${key}-state`));
        const snapshot = { type: 'workflow-state', todo: 'active', validator: 'enabled', loop: 'enabled', goal: 'active', running: 2, queued: 0 };
        const first = clients[0]!;
        const unavailable = { type: 'workflow-state', todo: 'unavailable', validator: 'unavailable', loop: 'unavailable', goal: 'unavailable' };
        if (scenario === 'connecting') first.readyState = 0;
        else first.receive(snapshot);
        await Promise.resolve();
        expect(flags()).toEqual(scenario === 'connecting' ? [null, null, null, null] : ['active', 'enabled', 'enabled', 'active']);
        const parked = scenario === 'parked' || scenario === 'hidden parked';
        const invalidated = vi.fn();
        doc.addEventListener('codeflare-todo-invalidated', invalidated);
        if (parked) {
          doc.dispatchEvent(new CustomEvent('codeflare-todo-open', { detail: { requestId: 'old-view' } }));
          setSelected(false);
          await Promise.resolve();
        }
        const page = (type: string) => window.dispatchEvent(Object.assign(new Event(type), { persisted: true }));
        const change = (state: DocumentVisibilityState) => {
          visibility.mockReturnValue(state);
          document.dispatchEvent(new Event('visibilitychange'));
        };
        if (scenario === 'page cache') page('pagehide');
        else if (scenario !== 'parked') change('hidden');
        if (scenario === 'closing') first.readyState = 2;
        if (scenario === 'background') {
          first.receive(unavailable);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(flags()).toEqual(Array(4).fill('unavailable'));
        }
        expect(clients).toHaveLength(1);
        if (scenario === 'page cache') page('pageshow');
        else if (scenario !== 'parked') change('visible');
        if (parked) {
          expect(clients).toHaveLength(1);
          setSelected(true);
        }
        await Promise.resolve();
        change('visible');
        expect(clients).toHaveLength(2);
        const current = clients[1]!;
        expect(current.url.href).toBe(first.url.href);
        expect(current.url.search).toBe('?cfWorkflow=2');
        if (parked) expect(invalidated.mock.lastCall?.[0].detail).toMatchObject({ requestId: 'old-view', revoked: true });
        first.readyState = Socket.OPEN; // Late delivery on the retired transport.
        first.receive(snapshot);
        first.onclose?.();
        current.receive({ ...snapshot, validator: 'bad' });
        await Promise.resolve();
        expect(flags()).toEqual([null, null, null, null]);
        expect(doc.documentElement.dataset.codeflareAgents).toBeUndefined();
        current.receive(snapshot);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(flags()).toEqual(['active', 'enabled', 'enabled', 'active']);
        expect(doc.documentElement.dataset.codeflareAgents).toBe('2 agents running');
        expect(clients).toHaveLength(2);
        expect(chatFrame()).toBe(frame);
        expect(frame.contentDocument?.querySelector('pi-web-app')?.textContent).toBe('Unsent draft');
        expect(current.send).not.toHaveBeenCalled();
        doc.dispatchEvent(new CustomEvent('codeflare-todo-open', { detail: { requestId: 'fresh-view' } }));
        expect(current.send).toHaveBeenCalledWith(JSON.stringify({ type: 'todo-open', requestId: 'fresh-view' }));
      } finally {
        view.unmount();
        visibility.mockRestore();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    });

  it('restores all workflow states when a backgrounded Chat exhausts reconnect attempts', async () => {
    vi.useFakeTimers();
    const clients: AttentionSocket[] = [];
    class AttentionSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 0;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      constructor() { clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    vi.stubGlobal('WebSocket', AttentionSocket);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={{ ...active, chatUrl: CHAT_URL + '&cfWorkflow=2' }} />);
    try {
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument('Chat');
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.append(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      for (let i = 0; i < 3; i++) {
        clients[clients.length - 1]?.close();
        await vi.advanceTimersByTimeAsync(3000);
      }
      expect(clients).toHaveLength(3);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(clients).toHaveLength(4);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(clients).toHaveLength(4);
      const resumed = clients[3]!;
      resumed.readyState = AttentionSocket.OPEN;
      resumed.onmessage?.({ data: JSON.stringify({ type: 'workflow-state', todo: 'active', validator: 'paused', loop: 'enabled', goal: 'active' }) });
      await Promise.resolve();
      expect(doc.documentElement.dataset).toMatchObject({
        codeflareTodoState: 'active', codeflareValidatorState: 'paused', codeflareLoopState: 'enabled', codeflareGoalState: 'active',
      });
      expect(chatFrame()).toBe(frame);
    } finally {
      view.unmount();
      visibility.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('suppresses events after a cancelled switch and recovers in place after going online', async () => {
    vi.useFakeTimers();
    const clients: AttentionSocket[] = [];
    class AttentionSocket {
      static OPEN = 1;
      static CLOSED = 3;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      onclose?: () => void;
      send = vi.fn();
      constructor(readonly url: URL) { clients.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    vi.stubGlobal('WebSocket', AttentionSocket);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const [status, setStatus] = createSignal<typeof active | typeof waiting | typeof cancelled>(active);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} />);
    try {
      const frame = chatFrame();
      vi.spyOn(screen.getByRole('region', { name: 'Pi Chat' }), 'getClientRects')
        .mockReturnValue({ length: 1 } as DOMRectList);
      setStatus(waiting);
      await Promise.resolve();
      setStatus(cancelled);
      await Promise.resolve();
      const notify = () => clients[clients.length - 1]?.onmessage?.({ data: JSON.stringify({
        type: 'agent-event', eventId: 'attention', kind: 'input-required',
      }) });
      notify();
      expect(clients[clients.length - 1]?.send).toHaveBeenLastCalledWith(JSON.stringify({
        type: 'agent-event-disposition', eventId: 'attention', disposition: 'suppress',
      }));
      for (let i = 0; i < 2; i++) {
        clients[clients.length - 1]?.close();
        await vi.advanceTimersByTimeAsync(3000);
      }
      const before = clients.length;
      const finalAttempt = clients[clients.length - 1]!;
      finalAttempt.readyState = 0; // CONNECTING
      window.dispatchEvent(new Event('online'));
      expect(clients).toHaveLength(before);
      finalAttempt.close();
      await vi.advanceTimersByTimeAsync(3000);
      expect(clients).toHaveLength(before + 1);
      expect(clients[clients.length - 1]?.url.pathname).toBe(`${SCOPE}_attention`);
      notify();
      expect(clients[clients.length - 1]?.send).toHaveBeenCalledOnce();
      expect(chatFrame()).toBe(frame);
    } finally {
      view.unmount();
      focus.mockRestore();
      visibility.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('stock Chat theme startup (REQ-AGENT-288 AC1–3)', () => {
  // Pi Web 1.202611.5 reads this browser preference before applying its gateway default.
  const themeKey = 'pi-web-app-theme';
  const alternate = JSON.stringify({ themeId: 'themes:pi-web-light', auto: true });
  const openChat = () => render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
    status={active} />);

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('lets a fresh browser use the stock gateway theme default', () => {
    openChat();
    expect(loadChatFrame(chatFrame())).toBeVisible();
    expect(localStorage.getItem(themeKey)).toBeNull();
  });

  it('returns a previously saved alternate theme to the gateway default on first open', () => {
    localStorage.setItem(themeKey, alternate);
    openChat();
    expect(loadChatFrame(chatFrame())).toBeVisible();
    expect(localStorage.getItem(themeKey)).toBeNull();
  });

  it.each([null, alternate])('keeps a later browser theme choice on reopening Chat (%s)', prior => {
    if (prior !== null) localStorage.setItem(themeKey, prior);
    const first = openChat();
    expect(loadChatFrame(chatFrame())).toBeVisible();
    expect(localStorage.getItem(themeKey)).toBeNull();
    // Stock Appearance's "Use in this browser" writes this preference.
    localStorage.setItem(themeKey, alternate);
    first.unmount();
    openChat();
    expect(loadChatFrame(chatFrame())).toBeVisible();
    expect(JSON.parse(localStorage.getItem(themeKey) ?? 'null')).toEqual({ themeId: 'themes:pi-web-light', auto: true });
  });
});

describe('Pi web Chat wrapper (REQ-AGENT-272)', () => {
  it('REQ-AGENT-272 AC4: embeds the bound stock Chat deep link in the same-origin Codeflare session scope', () => {
    render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);

    const frame = chatFrame();
    const location = new URL(frame.src);
    expect(location.origin).toBe(window.location.origin);
    expect(location.pathname).toBe(SCOPE);
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      project: 'project-a', workspace: 'workspace-a', session: 'native-pi-a', view: 'chat',
    });
    expect(frame).not.toBeVisible();
    expect(screen.queryByRole('button', { name: /terminal/i })).not.toBeInTheDocument();
  });

  it.each([null, '{"pinnedIds":["chat"],"mobileCollapsed":true}'])('seeds stock navigation only when no browser preference exists (%s)', saved => {
    // Stock Pi Web 1.202611.5 reads this browser-storage contract on mount.
    const key = 'pi-web:navigation-preferences';
    localStorage.removeItem(key);
    if (saved !== null) localStorage.setItem(key, saved);
    try {
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      expect(loadChatFrame(chatFrame())).toBeVisible();
      expect(localStorage.getItem(key)).toBe(saved ?? '{"pinnedIds":["chat","files:workspace.files"],"mobileCollapsed":false}');
    } finally { localStorage.removeItem(key); }
  });

  it('starts with Sessions and Files panes closed unless the browser has saved a choice', () => {
    // The pinned stock client reads this storage contract before mounting its panels.
    const key = 'pi-web:panel-collapse:v1';
    localStorage.removeItem(key);
    const open = () => render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
    try {
      const fresh = open();
      expect(loadChatFrame(chatFrame())).toBeVisible();
      expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual({
        version: 1, navigationPanelCollapsed: true, workspacePanelCollapsed: true,
      });
      fresh.unmount();

      const saved = '{"version":1,"navigationPanelCollapsed":false,"workspacePanelCollapsed":false}';
      localStorage.setItem(key, saved);
      open();
      expect(loadChatFrame(chatFrame())).toBeVisible();
      expect(localStorage.getItem(key)).toBe(saved);
    } finally { localStorage.removeItem(key); }
  });

  it('propagates the deployment font and its reset to retained Chat', async () => {
    const shell = document.documentElement;
    try {
      shell.dataset.brandScale = '120';
      shell.dataset.brandFont = 'system';
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.appendChild(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      expect(doc.documentElement.dataset.brandFont).toBe('system');
      expect(doc.documentElement.style.getPropertyValue('--codeflare-ui-scale')).toBe('1.2');
      delete shell.dataset.brandScale;
      shell.dataset.brandFont = 'arial';
      await Promise.resolve();
      expect(doc.documentElement.dataset.brandFont).toBe('arial');
      expect(doc.documentElement.style.getPropertyValue('--codeflare-ui-scale')).toBe('0.9');
      delete shell.dataset.brandFont;
      await Promise.resolve();
      expect(doc.documentElement.dataset.brandFont).toBeUndefined();
      expect(chatFrame()).toBe(frame);
    } finally { delete shell.dataset.brandFont; delete shell.dataset.brandScale; }
  });

  it('updates the retained Stock Chat document when the shell accent changes', async () => {
    const style = document.documentElement.style;
    const original = style.getPropertyValue('--color-accent');
    try {
      style.setProperty('--color-accent', 'rgb(0, 186, 255)');
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.appendChild(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      expect(doc.documentElement.style.getPropertyValue('--codeflare-prompt-focus')).toBe('rgb(0, 186, 255)');
      style.setProperty('--color-accent', 'rgb(255, 120, 0)');
      await Promise.resolve();
      expect(doc.documentElement.style.getPropertyValue('--codeflare-prompt-focus')).toBe('rgb(255, 120, 0)');
      expect(chatFrame()).toBe(frame);
      expect(frame.contentDocument).toBe(doc);
    } finally {
      if (original) style.setProperty('--color-accent', original);
      else style.removeProperty('--color-accent');
    }
  });

  it.each([700, 2000])('bounds the Chat cover from loader clearance with load delayed by %i ms', async delay => {
    vi.useFakeTimers();
    try {
      let open = false;
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onStartupReady={value => { open = value; }} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperties(doc, {
        URL: { value: frame.src }, fonts: { value: {} }, defaultView: { value: new EventTarget() },
      });
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      doc.body.appendChild(doc.createElement('pi-web-app'));
      const root = doc.documentElement;
      root.setAttribute('data-codeflare-transcript-readiness', '');
      root.setAttribute('data-pi-web-loading', '');
      await vi.advanceTimersByTimeAsync(2000);
      expect(frame).not.toBeVisible();
      root.removeAttribute('data-pi-web-loading');
      document.documentElement.dataset.brandFont = 'source-sans-3';
      try {
        frame.dispatchEvent(new Event('codeflare-loader-cleared'));
        expect(root.dataset.brandFont).toBe('source-sans-3');
      } finally { delete document.documentElement.dataset.brandFont; }
      if (delay < 1500) {
        await vi.advanceTimersByTimeAsync(delay);
        fireEvent.load(frame);
      }
      await vi.advanceTimersByTimeAsync(1499 - (delay < 1500 ? delay : 0));
      expect(frame).not.toBeVisible();
      await vi.advanceTimersByTimeAsync(1);
      expect(frame).toBeVisible();
      if (delay > 1500) {
        await vi.advanceTimersByTimeAsync(delay - 1500);
        fireEvent.load(frame);
        expect(frame).toBeVisible();
      }
      expect(open).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    'ready', 'missing CSS', 'failed font', 'stalled font', 'code font', 'late history', 'late code', 'stalled late code',
  ])('keeps the first Chat reveal stable across background return: %s', async outcome => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      let open = false;
      const [question, setQuestion] = createSignal(false);
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={{ ...active, startupQuestion: question() }}
        onStartupReady={value => { open = value; }} />);
      const frame = chatFrame();
      expect(frame).not.toBeVisible();
      setQuestion(true);
      await Promise.resolve();
      expect(frame).toBeVisible();
      setQuestion(false);
      await Promise.resolve();
      expect(frame).not.toBeVisible();
      const doc = document.implementation.createHTMLDocument();
      const root = doc.documentElement;
      let finishFont!: () => void;
      let finishCode!: () => void;
      const lateCode = outcome === 'late code' || outcome === 'stalled late code';
      const codeReady = new Promise<void>(resolve => { finishCode = resolve; });
      const fonts = {
        load: () => lateCode ? Promise.resolve([]) : new Promise<FontFace[]>((resolve, reject) => {
          finishFont = () => outcome === 'failed font' ? reject(new Error('unavailable')) : resolve([]);
        }),
        ready: outcome === 'code font' ? codeReady : Promise.resolve(),
      };
      // A detached document has no style engine. Reflect its live declarations,
      // rather than asking the parent window to compute another document's CSS.
      Object.defineProperties(doc, {
        URL: { value: frame.src }, fonts: { value: fonts },
        defaultView: { value: Object.assign(new EventTarget(), { getComputedStyle: (element: HTMLElement) => element.style }) },
      });
      root.setAttribute('data-codeflare-transcript-readiness', '');
      const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, {
        sessionId: 'native-pi-a', historyReady: outcome !== 'ready' && outcome !== 'late history',
      });
      if (outcome === 'code font') chat.appendChild(doc.createElement('code')).textContent = 'const value = 1;';
      const draft = chat.appendChild(doc.createElement('textarea'));
      draft.value = 'unsent';
      chat.scrollTop = 42;
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      if (outcome === 'ready') root.setAttribute('data-pi-web-loading', '');
      if (lateCode) {
        root.style.setProperty('--codeflare-chrome-ready', '1');
        root.style.setProperty('--codeflare-fonts-ready', '1');
        root.style.setProperty('--pi-font', 'system-ui');
      }
      fireEvent.load(frame);
      if (outcome === 'ready') {
        await vi.advanceTimersByTimeAsync(5000);
        expect(open).toBe(false);
        expect(frame).not.toBeVisible();
        root.removeAttribute('data-pi-web-loading');
        await vi.advanceTimersByTimeAsync(100);
        expect(frame).not.toBeVisible(); // The stock loader can clear before the selected history arrives.
        expect(open).toBe(false);
        chat.historyReady = true;
        chat.dispatchEvent(new Event('codeflare-transcript-readiness', { bubbles: true, composed: true }));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(open).toBe(false);
      expect(frame).not.toBeVisible();
      if (lateCode) {
        // The parent reports history before its descendants render. The old
        // fulfilled FontFaceSet.ready cannot account for this new code face.
        await Promise.resolve();
        chat.appendChild(doc.createElement('code')).textContent = 'const value = 1;';
        fonts.ready = codeReady;
        await vi.advanceTimersByTimeAsync(100);
        expect(frame).not.toBeVisible();
        expect(open).toBe(false);
        if (outcome === 'late code') {
          finishCode();
          await vi.advanceTimersByTimeAsync(0);
        } else {
          await vi.advanceTimersByTimeAsync(1399);
          expect(frame).not.toBeVisible();
          expect(open).toBe(false);
          await vi.advanceTimersByTimeAsync(1);
        }
      } else if (outcome === 'late history') {
        await vi.advanceTimersByTimeAsync(1500);
        expect(frame).toBeVisible();
        expect(open).toBe(false);
        chat.historyReady = true;
        chat.dispatchEvent(new Event('codeflare-transcript-readiness', { bubbles: true, composed: true }));
        await vi.advanceTimersByTimeAsync(100);
      } else if (outcome === 'missing CSS') {
        setQuestion(true);
        await Promise.resolve();
        expect(frame).toBeVisible();
        setQuestion(false);
        await vi.advanceTimersByTimeAsync(2000);
      } else {
        root.style.setProperty('--codeflare-chrome-ready', '1');
        await vi.advanceTimersByTimeAsync(100);
        expect(open).toBe(false);
        root.style.setProperty('--codeflare-fonts-ready', '1');
        root.style.setProperty('--pi-font', outcome === 'code font' ? 'system-ui' : '"JetBrains Mono", monospace');
        await vi.advanceTimersByTimeAsync(100);
        expect(open).toBe(false);
        if (outcome === 'stalled font') {
          await vi.advanceTimersByTimeAsync(1300);
        } else {
          finishFont();
          await vi.advanceTimersByTimeAsync(0);
          if (outcome === 'code font') {
            expect(frame).not.toBeVisible();
            expect(open).toBe(false);
            finishCode();
            await vi.advanceTimersByTimeAsync(0);
          }
        }
      }
      expect(open).toBe(true);
      expect(frame).toBeVisible();
      root.style.removeProperty('--codeflare-chrome-ready');
      for (const background of [true, false]) {
        hidden.mockReturnValue(background);
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(100);
        expect(open).toBe(true);
        expect(chatFrame().contentDocument).toBe(doc);
        expect(shell.querySelector('textarea')?.value).toBe('unsent');
        expect(chat.scrollTop).toBe(42);
      }
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('enables Open on the exact loaded transcript without a fixed delay on capable images', async () => {
    vi.useFakeTimers();
    try {
      const ready = vi.fn();
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onStartupReady={ready} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.documentElement.setAttribute('data-codeflare-transcript-readiness', '');
      doc.documentElement.setAttribute('data-pi-web-loading', '');
      const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, { historyReady: false, sessionId: 'not-this-conversation' });
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      doc.documentElement.removeAttribute('data-pi-web-loading');
      await vi.advanceTimersByTimeAsync(5000);
      expect(ready).not.toHaveBeenCalledWith(true, expect.any(Function));
      chat.historyReady = true;
      chat.dispatchEvent(new Event('codeflare-transcript-readiness', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(100);
      expect(ready).not.toHaveBeenCalledWith(true, expect.any(Function));
      chat.sessionId = new URL(frame.src).searchParams.get('session')!;
      await vi.advanceTimersByTimeAsync(100);
      expect(ready).toHaveBeenLastCalledWith(true, expect.any(Function));
      expect(chatFrame()).toBe(frame);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('enables Open on the same Chat frame after the last retry deadline (late root: %s)', async lateRoot => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const ready = vi.fn();
      const exhausted = vi.fn();
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onStartupReady={ready} onFrameExhausted={exhausted} retryBudget={{ attempts: 2 }} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.documentElement.setAttribute('data-codeflare-transcript-readiness', '');
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      const mount = () => {
        const shell = app.attachShadow({ mode: 'open' });
        shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
        return Object.assign(shell.querySelector('chat-view')!, { sessionId: new URL(frame.src).searchParams.get('session'), historyReady: false });
      };
      const existing = lateRoot ? undefined : mount();
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(exhausted).toHaveBeenCalled();
      expect(ready).not.toHaveBeenCalledWith(true, expect.any(Function));
      const chat = existing ?? mount();
      chat.historyReady = true;
      chat.dispatchEvent(new Event('codeflare-transcript-readiness', { bubbles: true, composed: true }));
      await Promise.resolve();
      expect(ready).toHaveBeenLastCalledWith(true, expect.any(Function));
      expect(chatFrame()).toBe(frame);
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('sizes late empty history before making the preloaded frame available to Open', async () => {
    vi.useFakeTimers();
    try {
      let height: number | undefined;
      const openSizes: Array<number | undefined> = [];
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onPanelSize={size => { height = size?.compactHeight; }}
        onStartupReady={ready => { if (ready) openSizes.push(height); }} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.documentElement.setAttribute('data-codeflare-transcript-readiness', '');
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(openSizes).toEqual([]);
      // The app mounts its shadow root after the initial sizing sweep. No
      // observed subtree or loader change can retrigger the old sizing watch.
      const shell = app.attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view><div slot="composer"></div><div slot="status"></div></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, { sessionId: new URL(frame.src).searchParams.get('session'),
        historyReady: true, messageTotal: 0, messages: [] });
      for (const [part, value] of [[frame, 560], [chat, 400], [shell.querySelector('[slot="composer"]')!, 100],
        [shell.querySelector('[slot="status"]')!, 20]] as const) {
        Object.defineProperty(part, 'offsetHeight', { value });
      }
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 300, 560);
      chat.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
      await vi.advanceTimersByTimeAsync(100);
      expect(openSizes).toEqual([160]);
      expect(chatFrame()).toBe(frame);
    } finally { vi.useRealTimers(); }
  });

  it('waits five seconds after the stock loader disappears on legacy images', async () => {
    vi.useFakeTimers();
    try {
      const loaded = vi.fn();
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onStartupReady={loaded} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.innerHTML = '<div id="pi-web-startup"></div><pi-web-app></pi-web-app>';
      doc.documentElement.setAttribute('data-pi-web-loading', '');
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      await vi.advanceTimersByTimeAsync(5000);
      expect(loaded).not.toHaveBeenCalledWith(true);
      doc.documentElement.removeAttribute('data-pi-web-loading');
      await Promise.resolve(); // Deliver the document's mutation before advancing the grace period.
      await vi.advanceTimersByTimeAsync(4999);
      expect(loaded).not.toHaveBeenCalledWith(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(loaded).toHaveBeenLastCalledWith(true);
      expect(chatFrame()).toBe(frame);
    } finally { vi.useRealTimers(); }
  });

  it.each(['navigation', 'module', 'late shell'])('bounds initial Chat startup during stalled %s', async stall => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const [question, setQuestion] = createSignal(false);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
      status={{ ...opening, target: 'chat', chatUrl: CHAT_URL, startupQuestion: question() }} />);
    try {
      const first = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: first.src });
      doc.documentElement.setAttribute('data-pi-web-loading', '');
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      if (stall !== 'navigation') {
        Object.defineProperty(first, 'contentDocument', { value: doc });
        fireEvent.load(first);
      }
      await vi.advanceTimersByTimeAsync(3000);
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(40_000);
      setQuestion(true);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(40_000);
      setQuestion(false);
      await vi.advanceTimersByTimeAsync(999);
      expect(chatFrame()).toBe(first);
      if (stall === 'late shell') {
        app.attachShadow({ mode: 'open' });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(chatFrame()).toBe(first);
        return;
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(chatFrame()).not.toBe(first);
      expect(chatFrame().src).toBe(first.src);
      const second = chatFrame();
      await vi.advanceTimersByTimeAsync(4000);
      const last = chatFrame();
      expect(last).not.toBe(second);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(chatFrame()).toBe(last);
    } finally { view.unmount(); hidden.mockRestore(); vi.useRealTimers(); }
  });

  it.each(['hidden', 'question'])('credits script progress before and during a %s pause', async pause => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const [question, setQuestion] = createSignal(false);
    const suspend = (value: boolean) => {
      if (pause === 'question') setQuestion(value);
      else {
        hidden.mockReturnValue(value);
        document.dispatchEvent(new Event('visibilitychange'));
      }
    };
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
      status={{ ...opening, target: 'chat', chatUrl: CHAT_URL, startupQuestion: question() }} />);
    try {
      for (const during of [false, true]) {
        const frame = chatFrame();
        const doc = document.implementation.createHTMLDocument();
        Object.defineProperty(doc, 'URL', { value: frame.src });
        const start = Date.now();
        let responseEnd = 0;
        Object.defineProperty(doc, 'defaultView', { value: { performance: {
          now: () => Date.now() - start,
          getEntriesByType: (type: string) => type === 'resource' ? [{ initiatorType: 'script', responseEnd }] : [],
        } } });
        Object.defineProperty(frame, 'contentDocument', { value: doc });
        await vi.advanceTimersByTimeAsync(3000);
        responseEnd = 2900;
        suspend(true);
        await vi.advanceTimersByTimeAsync(40_000);
        if (during) responseEnd = 12_000;
        suspend(false);
        await vi.advanceTimersByTimeAsync(during ? 3999 : 3899);
        expect(chatFrame()).toBe(frame);
        await vi.advanceTimersByTimeAsync(1);
        expect(chatFrame()).not.toBe(frame);
      }
    } finally { view.unmount(); hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('rechecks an overdue Chat deadline when a startup question clears', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const [question, setQuestion] = createSignal(false);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
      status={{ ...opening, target: 'chat', chatUrl: CHAT_URL, startupQuestion: question() }} />);
    try {
      const first = chatFrame();
      vi.setSystemTime(Date.now() + 4200); // Deadline elapsed before the queued callback ran.
      setQuestion(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(chatFrame()).toBe(first);
      setQuestion(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(chatFrame()).not.toBe(first);
      expect(chatFrame().src).toBe(first.src);
    } finally { view.unmount(); hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('preserves slow Chat startup while scripts and the document make progress', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
      status={{ ...opening, target: 'chat', chatUrl: CHAT_URL }} />);
    try {
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.documentElement.setAttribute('data-pi-web-loading', '');
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      const start = Date.now();
      let responseEnd = 3200;
      Object.defineProperty(doc, 'defaultView', { value: { performance: {
        now: () => Date.now() - start,
        getEntriesByType: (type: string) => type === 'resource' ? [{ initiatorType: 'script', responseEnd }] : [],
      } } });
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      await vi.advanceTimersByTimeAsync(6200);
      expect(chatFrame()).toBe(frame);
      responseEnd = 6200;
      await vi.advanceTimersByTimeAsync(3100);
      expect(chatFrame()).toBe(frame);
      fireEvent.load(frame);
      await vi.advanceTimersByTimeAsync(3500);
      expect(chatFrame()).toBe(frame);
      app.attachShadow({ mode: 'open' });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(chatFrame()).toBe(frame);
    } finally { view.unmount(); hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('recovers a stalled Chat client after its foreground bootstrap budget', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const setHidden = (value: boolean) => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const stockDocument = (frame: HTMLIFrameElement, loading: boolean) => {
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
      doc.documentElement.toggleAttribute('data-pi-web-loading', loading);
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
    };
    const ready = vi.fn();
    const [question, setQuestion] = createSignal(false);
    const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={{ ...active, startupQuestion: question() }}
      onStartupReady={ready} />);
    try {
      const first = chatFrame();
      stockDocument(first, true);
      await vi.advanceTimersByTimeAsync(10_000);
      setHidden(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      setHidden(false);
      await vi.advanceTimersByTimeAsync(10_000);
      setQuestion(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      setQuestion(false);
      await vi.advanceTimersByTimeAsync(9999);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      expect(chatFrame()).toBe(first);
      await vi.advanceTimersByTimeAsync(1);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(1000);
      const replacement = chatFrame();
      expect(replacement).not.toBe(first);
      expect(replacement.src).toBe(first.src);
      stockDocument(replacement, false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(ready).toHaveBeenLastCalledWith(true, expect.any(Function));
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
    } finally {
      view.unmount();
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('compacts only ready empty history and expands in place on the first message', async () => {
    vi.useFakeTimers();
    try {
      const [height, setHeight] = createSignal<number>();
      render(() => <div style={{ 'max-height': height() === undefined ? undefined : `${height()}px` }} data-testid="chat-panel">
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          onPanelSize={size => setHeight(size?.compactHeight)} />
      </div>);
      const panel = screen.getByTestId('chat-panel');
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.innerHTML = '<pi-web-app></pi-web-app>';
      const shell = doc.querySelector('pi-web-app')!.attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, { historyReady: false, messageTotal: 0, messages: [], pendingDialogs: [] });
      const history = chat.attachShadow({ mode: 'open' });
      let historyHeight = 400;
      let controlsMeasurable = true;
      const conversation = chat.parentElement!;
      for (const [slot, size] of [['composer', 100], ['status', 20]] as const) {
        const control = conversation.appendChild(doc.createElement('div'));
        control.slot = slot;
        Object.defineProperty(control, 'offsetHeight', { get: () => controlsMeasurable ? size : 0 });
      }
      // The stock hosts stay mounted even when their nested content is empty.
      const editor = conversation.querySelector('[slot="composer"]')!
        .appendChild(doc.createElement('prompt-editor')).attachShadow({ mode: 'open' });
      const suggestions = editor.appendChild(doc.createElement('autocomplete-menu')).attachShadow({ mode: 'open' });
      const tray = doc.createElement('notification-area');
      conversation.before(tray);
      const notifications = tray.attachShadow({ mode: 'open' });
      chat.getBoundingClientRect = () => new DOMRect(0, 0, 300, historyHeight);
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 300, 560);
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      expect(panel.style.maxHeight).toBe('');
      chat.historyReady = true;
      await vi.advanceTimersByTimeAsync(200);
      expect(panel.style.maxHeight).toBe('160px');

      // Typing /codex updates the menu inside the composer without changing history.
      suggestions.innerHTML = '<div data-ui-context="completions" popover="auto"><button>/codex-fast</button><button>/codex-ultrafast</button></div>';
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      suggestions.replaceChildren();
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');

      // Running the command renders a stock notification without a chat message.
      notifications.innerHTML = '<section class="notification-tray"><div class="notification-list">Fast mode enabled.</div></section>';
      const notificationTray = notifications.querySelector('.notification-tray')!;
      const notificationList = notificationTray.querySelector('.notification-list')!;
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      notificationTray.classList.add('collapsed');
      notificationList.setAttribute('hidden', '');
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);
      notificationTray.classList.remove('collapsed');
      notificationList.removeAttribute('hidden');
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      suggestions.innerHTML = '<div data-ui-context="completions" popover="auto"><button>/codex-fast</button></div>';
      await afterHistoryMutation();
      notifications.replaceChildren();
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      suggestions.replaceChildren();
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);

      // Stock mounts each picker host before its nested native dialog opens.
      // Do not dispatch focus, click, or a resize to make the frame react.
      for (const tag of ['model-picker', 'command-picker', 'auth-dialog']) {
        const parent = tag === 'auth-dialog' ? shell : conversation.parentElement!;
        const picker = parent.appendChild(doc.createElement(tag));
        await afterHistoryMutation();
        expect(panel.style.maxHeight).toBe('');
        picker.remove();
        await afterHistoryMutation();
        expect(panel.style.maxHeight).toBe('160px');
        expect(chatFrame()).toBe(frame);
      }

      let modalOpen = false;
      Object.assign(doc.querySelector('pi-web-app')!, { isRenderedModalOpen: () => modalOpen });
      modalOpen = true;
      doc.dispatchEvent(new Event('focusin'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      modalOpen = false;
      doc.dispatchEvent(new Event('focusout'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);

      const split = doc.createElement('div');
      split.className = 'shell';
      shell.appendChild(split);
      split.appendChild(shell.querySelector('main')!);
      split.appendChild(doc.createElement('workspace-panel'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      split.classList.add('two-column-layout', 'navigation-panel-collapsed');
      const sidebar = split.appendChild(doc.createElement('aside'));
      sidebar.id = 'navigation-panel';
      sidebar.appendChild(doc.createElement('app-navigation-panel'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');

      split.classList.remove('navigation-panel-collapsed');
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      split.classList.remove('two-column-layout');
      split.classList.add('navigation-panel-collapsed');
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      split.classList.add('two-column-layout');
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);

      // A hidden document can report an empty layout during reconnection.
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      try {
        controlsMeasurable = false;
        history.appendChild(doc.createElement('div'));
        await afterHistoryMutation();
        expect(panel.style.maxHeight).toBe('160px');
        controlsMeasurable = true;
      } finally { hidden.mockRestore(); }
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(panel.style.maxHeight).toBe('160px');

      // A foreground relayout briefly reports history almost as tall as the frame.
      // That cannot be a usable cap: it would clip even the existing composer.
      historyHeight = 559;
      history.appendChild(doc.createElement('div'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      expect(chatFrame()).toBe(frame);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      historyHeight = 400;
      controlsMeasurable = false;
      history.replaceChildren();
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      controlsMeasurable = true;
      history.appendChild(doc.createElement('div'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      Object.assign(chat, { pendingDialogs: [{}] });
      history.innerHTML = '<div role="dialog"></div>';
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      Object.assign(chat, { pendingDialogs: [], messageTotal: 1, messages: [{ role: 'system' }] });
      history.innerHTML = '<article class="system"></article>';
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('160px');
      Object.assign(chat, { messageTotal: 2, messages: [{ role: 'system' }, { role: 'user' }] });
      history.innerHTML = '<article class="system"></article><article class="user"></article>';
      await afterHistoryMutation();
      expect(chatFrame()).toBe(frame);
      expect(panel.style.maxHeight).toBe('');
    } finally { vi.useRealTimers(); }
  });

  it('compacts an empty history that becomes ready after startup sampling ends, without reloading', async () => {
    vi.useFakeTimers();
    try {
      const [height, setHeight] = createSignal<number>();
      render(() => <div aria-label="Workspace" role="group" style={{ 'max-height': height() === undefined ? undefined : `${height()}px` }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          onPanelSize={size => setHeight(size?.compactHeight)} />
      </div>);
      const panel = screen.getByRole('group', { name: 'Workspace' });
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      const shell = app.attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view><div slot="composer"></div><div slot="status"></div></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, { historyReady: false, messageTotal: 0, messages: [] });
      for (const [part, value] of [[frame, 560], [chat, 400], [shell.querySelector('[slot="composer"]')!, 100],
        [shell.querySelector('[slot="status"]')!, 20]] as const) {
        Object.defineProperty(part, 'offsetHeight', { value });
      }
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 300, 560);
      chat.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(panel.style.maxHeight).toBe('');
      // No child mutation or load event accompanies this late, empty result.
      chat.historyReady = true;
      chat.dispatchEvent(new Event('codeflare-transcript-readiness', { bubbles: true, composed: true }));
      await Promise.resolve();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);
    } finally { vi.useRealTimers(); }
  });

  it('compacts when composer and status finish layout after the empty history has mounted', async () => {
    const resize = new Set<(element: Element) => void>();
    vi.stubGlobal('ResizeObserver', class {
      private targets = new Set<Element>();
      constructor(notify: () => void) {
        resize.add(element => { if (this.targets.has(element)) notify(); });
      }
      observe(element: Element) { this.targets.add(element); }
      unobserve(element: Element) { this.targets.delete(element); }
      disconnect() { this.targets.clear(); }
    });
    try {
      const [height, setHeight] = createSignal<number>();
      render(() => <div role="group" aria-label="Chat workspace" style={{ 'max-height': height() === undefined ? undefined : `${height()}px` }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          onPanelSize={size => setHeight(size?.compactHeight)} />
      </div>);
      const panel = screen.getByRole('group', { name: 'Chat workspace' });
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector('chat-view')!, { historyReady: true, messageTotal: 0, messages: [] });
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 300, 560);
      chat.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      let measured = false;
      const composer = doc.createElement('div');
      const status = doc.createElement('div');
      composer.slot = 'composer';
      status.slot = 'status';
      Object.defineProperty(composer, 'offsetHeight', { get: () => measured ? 100 : 0 });
      Object.defineProperty(status, 'offsetHeight', { get: () => measured ? 20 : 0 });
      chat.parentElement!.append(composer, status);
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      measured = true;
      for (const notify of resize) notify(composer);
      await Promise.resolve();
      expect(panel.style.maxHeight).toBe('160px');
      expect(chatFrame()).toBe(frame);
    } finally { vi.unstubAllGlobals(); }
  });

  it('undocks phone Chat when Back closes the keyboard without blurring the prompt', async () => {
    vi.useFakeTimers();
    const viewport = Object.assign(new EventTarget(), { height: 550, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    const layout = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    try {
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      const frame = loadChatFrame(chatFrame());
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const editor = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement('div'));
      editor.className = 'cm-content';
      editor.setAttribute('contenteditable', 'true');
      editor.dispatchEvent(new Event('focusin', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(600);
      expect(region).toHaveAttribute('data-chat-keyboard');
      viewport.height = 810;
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(region.style.marginBlockEnd).toBe('90px');
      viewport.height = 899.625;
      await vi.advanceTimersByTimeAsync(500);
      expect(region).not.toHaveAttribute('data-chat-keyboard');
      expect(region.style.marginBlockEnd).toBe('0px');
      expect(chatFrame()).toBe(frame);
    } finally { layout.mockRestore(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it.each(['focusout', 'click'])('releases stale phone space after an embedded composer %s without a final resize', async event => {
    vi.useFakeTimers();
    const viewport = Object.assign(new EventTarget(), { height: 540, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    const layout = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    try {
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      const frame = loadChatFrame(chatFrame());
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const doc = frame.contentDocument!;
      const editor = doc.body.appendChild(doc.createElement('prompt-editor')).attachShadow({ mode: 'open' });
      const send = editor.appendChild(doc.createElement('button'));
      send.dataset.composerAction = 'send';
      expect(region.style.marginBlockEnd).toBe('360px');
      send.dispatchEvent(new Event(event, { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(100);
      expect(region.style.marginBlockEnd).toBe('360px');
      viewport.height = 900;
      await vi.advanceTimersByTimeAsync(400);
      expect(region.style.marginBlockEnd).toBe('0px');
      expect(chatFrame()).toBe(frame);
    } finally { layout.mockRestore(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it.each([false, true])('refits on prompt focus and typing without a resize event (tablet: %s)', async tablet => {
    vi.useFakeTimers();
    const viewport = Object.assign(new EventTarget(), { height: 900, offsetTop: 0, scale: 1 });
    const layout = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: tablet }));
    try {
      const [inset, setInset] = createSignal(0);
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        fitTabletKeyboard={tablet} onKeyboardInset={setInset} />);
      const frame = loadChatFrame(chatFrame());
      const doc = frame.contentDocument!;
      const editor = doc.body.appendChild(doc.createElement('prompt-editor')).attachShadow({ mode: 'open' });
      const prompt = editor.appendChild(doc.createElement('div'));
      prompt.setAttribute('contenteditable', 'true');
      prompt.className = 'cm-content';
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const clearance = () => inset() + parseFloat(region.style.marginBlockEnd);
      prompt.dispatchEvent(new Event('focusin', { bubbles: true, composed: true }));
      viewport.height = 570;
      await vi.advanceTimersByTimeAsync(450);
      expect(clearance()).toBe(330);
      prompt.textContent = 'line one\nline two';
      viewport.height = 510;
      prompt.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      await vi.advanceTimersByTimeAsync(35);
      expect(clearance()).toBe(390);
      expect(prompt.textContent).toBe('line one\nline two');
      expect(chatFrame()).toBe(frame);
    } finally { layout.mockRestore(); vi.unstubAllGlobals(); vi.useRealTimers(); }
  });

  it('fits tablet Chat outside the frame through keyboard open, close and reopen', async () => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    try {
      const [inset, setInset] = createSignal(0);
      render(() => <div aria-label="Workspace" role="group" style={{ 'padding-block-end': `${inset()}px` }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          fitTabletKeyboard onKeyboardInset={setInset} />
      </div>);
      const workspace = screen.getByRole('group', { name: 'Workspace' });
      const frame = chatFrame();
      const url = frame.src;
      for (const loss of [300, 0, 240, 0]) {
        viewport.height = window.innerHeight - loss;
        viewport.dispatchEvent(new Event('resize'));
        await Promise.resolve();
        expect(workspace.style.paddingBlockEnd).toBe(`${loss}px`);
        expect(screen.getByRole('region', { name: 'Pi Chat' }).style.marginBlockEnd).toBe('0px');
        expect(chatFrame()).toBe(frame);
        expect(frame.src).toBe(url);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it('fits a touch tablet with a fine primary pointer to the actual workspace edge', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 900, offsetTop: 0, scale: 1 });
    const root = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', (media: string) => Object.assign(new EventTarget(), {
      matches: media.includes('any-pointer'),
    }));
    try {
      let workspaceBottom = 900;
      const [inset, setInset] = createSignal(0);
      render(() => <div class="layout-workspace layout-workspace--chat" data-testid="tablet-workspace"
        ref={el => { el.getBoundingClientRect = () => new DOMRect(0, 0, 800, workspaceBottom); }}
        style={{ 'padding-block-end': `${inset()}px` }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          fitTabletKeyboard onKeyboardInset={setInset} />
      </div>);
      const workspace = screen.getByTestId('tablet-workspace');
      const frame = chatFrame();
      viewport.height = 600;
      root.mockReturnValue(600);
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(workspace.style.paddingBlockEnd).toBe('300px');
      workspaceBottom = 600;
      window.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(workspace.style.paddingBlockEnd).toBe('0px');
      workspaceBottom = viewport.height = 900;
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(workspace.style.paddingBlockEnd).toBe('0px');
      expect(chatFrame()).toBe(frame);
    } finally { root.mockRestore(); vi.unstubAllGlobals(); }
  });

  it.each([false, true])('keeps an empty Chat usable when the visual viewport shrinks (tablet: %s)', async tablet => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: tablet }));
    try {
      const [height, setHeight] = createSignal<number>();
      render(() => <div style={{ 'max-height': height() === undefined ? undefined : `${height()}px` }} data-testid="chat-panel">
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          fitTabletKeyboard={tablet} onPanelSize={size => setHeight(size?.compactHeight)} />
      </div>);
      const panel = screen.getByTestId('chat-panel');
      const frame = chatFrame();
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      const app = doc.body.appendChild(doc.createElement('pi-web-app'));
      const shell = app.attachShadow({ mode: 'open' });
      shell.innerHTML = '<main class="chat-view"><conversation-layout><chat-view></chat-view></conversation-layout></main>';
      const chat = Object.assign(shell.querySelector<HTMLElement>('chat-view')!, { historyReady: true, messageTotal: 0, messages: [] });
      let composerHeight = 100;
      let availableFrameHeight = Infinity;
      let extraChromeHeight = 0;
      const borderHeight = tablet ? 2 : 0;
      frame.style.border = tablet ? '1px solid gray' : '0';
      const footerBottom = () => historyHeight() + composerHeight + 60 + extraChromeHeight;
      for (const slot of ['composer', 'status'] as const) {
        const control = chat.parentElement!.appendChild(doc.createElement('div'));
        control.slot = slot;
        Object.defineProperty(control, 'offsetHeight', { get: () => slot === 'composer' ? composerHeight : 20 });
        if (slot === 'status') control.getBoundingClientRect = () =>
          new DOMRect(0, footerBottom() - 20, 300, 20);
      }
      // Model only the relevant flex geometry: the keyboard margin takes space
      // inside the outer cap, and only the stock history can flex down to zero.
      const frameHeight = () => Math.min(availableFrameHeight, Math.max(0,
        parseFloat(panel.style.maxHeight || '560') - parseFloat(region.style.marginBlockEnd)));
      const viewportHeight = () => frameHeight() - borderHeight;
      const historyHeight = () => Math.max(0, viewportHeight() - composerHeight - 60 - extraChromeHeight);
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 300, frameHeight());
      chat.getBoundingClientRect = () => new DOMRect(0, 0, 300, historyHeight());
      Object.defineProperty(frame, 'offsetHeight', { get: () => Math.round(frameHeight()) });
      Object.defineProperty(frame, 'clientHeight', { get: () => Math.round(viewportHeight()) });
      Object.defineProperty(chat, 'offsetHeight', { get: () => Math.round(historyHeight()) });
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      const initialHeight = 160 + borderHeight;
      expect(frameHeight()).toBe(initialHeight);

      // Rotation adds chrome before the keyboard has ever opened. Test both
      // the borderless phone and the tablet's smaller inner viewport.
      const main = shell.querySelector('main')!;
      extraChromeHeight = 44.375;
      main.classList.add('portrait');
      await afterHistoryMutation();
      expect(frameHeight()).toBe(initialHeight + 45);
      expect(footerBottom()).toBeLessThanOrEqual(viewportHeight());
      expect(historyHeight()).toBeLessThan(1);
      main.classList.add('resampled');
      await afterHistoryMutation();
      expect(frameHeight()).toBe(initialHeight + 45);
      expect(footerBottom()).toBeLessThanOrEqual(viewportHeight());
      extraChromeHeight = 0;
      main.classList.remove('portrait');
      await afterHistoryMutation();
      expect(frameHeight()).toBe(initialHeight);

      for (const inset of [260, 300, 0, 260]) {
        viewport.height = window.innerHeight - inset;
        viewport.dispatchEvent(new Event('resize'));
        await Promise.resolve();
        expect(frameHeight()).toBe(initialHeight);
        expect(region.hasAttribute('data-chat-keyboard')).toBe(!tablet && inset > 0);
        expect(chat.offsetHeight).toBe(0);
      }

      if (!tablet) {
        availableFrameHeight = 150;
        composerHeight = 80;
        shell.appendChild(doc.createElement('div'));
        await afterHistoryMutation();
        expect(frame.offsetHeight).toBe(140);
        expect(chat.offsetHeight).toBe(0);
      }

      Object.assign(chat, { messageTotal: 1, messages: [{ role: 'user' }] });
      shell.appendChild(doc.createElement('div'));
      await afterHistoryMutation();
      expect(panel.style.maxHeight).toBe('');
      expect(chat.offsetHeight).toBeGreaterThan(0);
      expect(chatFrame()).toBe(frame);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([false, true])('uses the layout viewport for keyboard clearance when innerHeight shrinks (tablet: %s)', async tablet => {
    const viewport = Object.assign(new EventTarget(), { height: 900, offsetTop: 0, scale: 1 });
    const layout = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    vi.stubGlobal('innerHeight', 900);
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: tablet }));
    try {
      const [inset, setInset] = createSignal(0);
      render(() => <div role="group" aria-label="Workspace" style={{ 'padding-block-end': `${inset()}px` }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          fitTabletKeyboard={tablet} onKeyboardInset={setInset} />
      </div>);
      const frame = chatFrame();
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const workspace = screen.getByRole('group', { name: 'Workspace' });
      const clearance = () => tablet ? workspace.style.paddingBlockEnd : region.style.marginBlockEnd;
      expect(clearance()).toBe('0px');
      viewport.height = 600;
      vi.stubGlobal('innerHeight', 600);
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(clearance()).toBe('300px');
      viewport.offsetTop = 40;
      viewport.dispatchEvent(new Event('scroll'));
      await Promise.resolve();
      expect(clearance()).toBe('260px');
      // A late layout resize must not leave space for a keyboard already accounted for.
      layout.mockReturnValue(640);
      window.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(clearance()).toBe('0px');
      expect(chatFrame()).toBe(frame);
    } finally {
      layout.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.each([false, true])('keeps a retained Chat above the keyboard across scale rounding and a delayed return (tablet: %s)', async tablet => {
    vi.useFakeTimers();
    const viewport = Object.assign(new EventTarget(), { height: 900, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: tablet }));
    const keyboard = { overlaysContent: true };
    Object.defineProperty(navigator, 'virtualKeyboard', { configurable: true, value: keyboard });
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const [inset, setInset] = createSignal(0);
      const [selected, select] = createSignal(true);
      render(() => <div class="layout-workspace" ref={el => { el.getBoundingClientRect = () => new DOMRect(0, 0, tablet ? 800 : 390, 900); }}>
        <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
          fitTabletKeyboard={selected()} onKeyboardInset={setInset} />
      </div>);
      const frame = chatFrame();
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      const clearance = () => inset() + parseFloat(region.style.marginBlockEnd);
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      const draft = doc.body.appendChild(doc.createElement('textarea'));
      draft.value = 'unsent';
      select(false);
      await Promise.resolve();
      keyboard.overlaysContent = true;
      viewport.height = 600;
      select(true);
      await Promise.resolve();
      expect(keyboard.overlaysContent).toBe(false);
      expect(clearance()).toBe(300);
      viewport.scale = 1.0000001;
      viewport.height = 525;
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(clearance()).toBe(375);
      viewport.height = 0;
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(clearance()).toBe(375);
      hidden.mockReturnValue(true);
      visible.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      viewport.height = 900;
      hidden.mockReturnValue(false);
      visible.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      viewport.height = 580; // Browser settles after foregrounding, without a resize event.
      await vi.advanceTimersByTimeAsync(35);
      expect(clearance()).toBe(320);
      expect(chatFrame()).toBe(frame);
      expect(frame.contentDocument!.querySelector('textarea')?.value).toBe('unsent');
      viewport.scale = 1.5;
      viewport.height = 600;
      viewport.dispatchEvent(new Event('resize'));
      await Promise.resolve();
      expect(clearance()).toBe(0);
    } finally {
      Reflect.deleteProperty(navigator, 'virtualKeyboard');
      hidden.mockRestore(); visible.mockRestore(); vi.unstubAllGlobals(); vi.useRealTimers();
    }
  });

  it.each(['visibilitychange', 'pageshow'] as const)('refits the existing Chat frame on %s without a viewport resize event', async event => {
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight - 260, offsetTop: 0, scale: 1 });
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.stubGlobal('visualViewport', viewport);
    try {
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active} />);
      const frame = chatFrame();
      const region = screen.getByRole('region', { name: 'Pi Chat' });
      expect(region.style.marginBlockEnd).toBe('260px');
      if (event === 'visibilitychange') {
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event(event));
      }
      viewport.height = window.innerHeight;
      visibility.mockReturnValue('visible');
      if (event === 'visibilitychange') document.dispatchEvent(new Event(event));
      else window.dispatchEvent(new PageTransitionEvent(event, { persisted: true }));
      await Promise.resolve();
      expect(region.style.marginBlockEnd).toBe('0px');
      expect(chatFrame()).toBe(frame);
    } finally {
      visibility.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('starts the grace period when stock Chat already removed the loader before load', async () => {
    vi.useFakeTimers();
    try {
      const ready = vi.fn();
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={active}
        onStartupReady={ready} />);
      const frame = chatFrame();
      const doc = document.implementation.createHTMLDocument();
      Object.defineProperty(doc, 'URL', { value: frame.src });
      doc.body.innerHTML = '<pi-web-app></pi-web-app>';
      Object.defineProperty(frame, 'contentDocument', { value: doc });
      fireEvent.load(frame);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(5000);
      expect(ready).toHaveBeenLastCalledWith(true);
    } finally { vi.useRealTimers(); }
  });

  it.each(['resume', 'passive', 'hidden', 'replacement', 'question', 'parked', 'retry', 'foreign view', 'ambiguous', 'failed read'])(
    'limits early writer reads to a validated Chat start: %s', async scenario => {
      const reads: string[] = [];
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(scenario === 'hidden' || scenario === 'replacement');
      vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
        const url = new URL(input, location.origin);
        reads.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
        if (scenario === 'failed read') throw new Error('offline');
        return Response.json({});
      });
      const chatUrl = scenario === 'foreign view' ? CHAT_URL.replace('view=chat', 'view=files')
        : CHAT_URL + (scenario === 'ambiguous' ? '&session=other' : '');
      let ready = false;
      const view = render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
        prepareChatStart={scenario !== 'passive'} recoveryEnabled={scenario !== 'parked'} retryBudget={{ attempts: scenario === 'retry' ? 1 : 0 }}
        status={{ ...opening, target: 'chat', chatUrl, startupQuestion: scenario === 'question' }}
        onStartupReady={value => { ready = value; }} />);
      try {
        const frame = chatFrame();
        const doc = document.implementation.createHTMLDocument();
        Object.defineProperty(doc, 'URL', { value: frame.src });
        doc.documentElement.setAttribute('data-pi-web-loading', '');
        doc.body.innerHTML = '<pi-web-app></pi-web-app>';
        Object.defineProperty(frame, 'contentDocument', { value: doc, configurable: true });
        expect(reads).toEqual(['resume', 'failed read'].includes(scenario)
          ? [`GET ${SCOPE}api/machines/local/sessions/native-pi-a/status?cwd=%2Fhome%2Fuser%2Fworkspace`] : []);
        expect(ready).toBe(false);
        fireEvent.load(frame);
        if (scenario === 'replacement') {
          hidden.mockReturnValue(false);
          document.dispatchEvent(new Event('visibilitychange'));
          const replacement = document.implementation.createHTMLDocument();
          Object.defineProperty(replacement, 'URL', { value: frame.src });
          replacement.documentElement.setAttribute('data-pi-web-loading', '');
          replacement.body.innerHTML = '<pi-web-app></pi-web-app>';
          Object.defineProperty(frame, 'contentDocument', { value: replacement });
        }
        fireEvent.load(frame);
        await Promise.resolve();
        expect(reads).toEqual(['resume', 'failed read'].includes(scenario)
          ? [`GET ${SCOPE}api/machines/local/sessions/native-pi-a/status?cwd=%2Fhome%2Fuser%2Fworkspace`] : []);
        expect(ready).toBe(false);
        expect(chatFrame()).toBe(frame);
      } finally { view.unmount(); hidden.mockRestore(); vi.unstubAllGlobals(); }
    });

  it('recovers failed navigation at the same Chat URL without switching writers', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      const onRetry = () => { throw new Error('Reload must not dispatch a handoff'); };
      const [status, setStatus] = createSignal<typeof active | (typeof opening & { target: 'chat'; chatUrl: string })>(
        { ...opening, target: 'chat', chatUrl: CHAT_URL });
      render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()}
        onRetry={onRetry} onStartupReady={() => {}} />);
      const failedFrame = chatFrame();
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      const errorDocument = document.implementation.createHTMLDocument();
      Object.defineProperty(errorDocument, 'URL', { value: failedFrame.src });
      Object.defineProperty(failedFrame, 'contentDocument', { value: errorDocument });
      fireEvent.load(failedFrame);
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(0);
      expect(failedFrame).not.toBeInTheDocument();
      expect(chatFrame().src).toBe(failedFrame.src);
      expect(chatFrame()).not.toBeVisible();
      const second = chatFrame();
      Object.defineProperty(second, 'contentDocument', { value: errorDocument });
      fireEvent.load(second);
      await vi.advanceTimersByTimeAsync(1000);
      const last = chatFrame();
      expect(last).not.toBe(second);
      Object.defineProperty(last, 'contentDocument', { configurable: true, value: errorDocument });
      fireEvent.load(last);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(chatFrame()).toBe(last);
      const good = document.implementation.createHTMLDocument();
      Object.defineProperty(good, 'URL', { value: last.src });
      good.body.appendChild(good.createElement('pi-web-app'));
      let currentDocument = good;
      Object.defineProperty(last, 'contentDocument', { configurable: true, get: () => currentDocument });
      fireEvent.load(last);
      await vi.advanceTimersByTimeAsync(5000);
      expect(chatFrame()).toBe(last);
      currentDocument = errorDocument;
      fireEvent.load(last);
      await vi.advanceTimersByTimeAsync(1000);
      expect(chatFrame()).not.toBe(last);
      expect(chatFrame().src).toBe(last.src);
      setStatus(active);
      await Promise.resolve();
      expect(screen.queryByRole('button', { name: 'Reload Chat' })).not.toBeInTheDocument();
    } finally { hidden.mockRestore(); vi.useRealTimers(); }
  });

  it('REQ-AGENT-273 AC1: announces the destination without replacing the source frame', async () => {
    const [status, setStatus] = createSignal<typeof active | typeof waiting | typeof stopping>(active);
    render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} />);
    const source = loadChatFrame(chatFrame());
    const sourceUrl = source.src;
    expect(screen.queryByText(ENTERING_CODE, { exact: true })).not.toBeInTheDocument();

    const expectStoppingInPlace = () => {
      const announced = screen.getByRole('status');
      expect(announced.textContent).toBe(ENTERING_CODE);
      expect(announced).toBeVisible();
      expect(chatFrame()).toBe(source);
      expect(source.src).toBe(sourceUrl);
      expect(source).toBeVisible();
    };
    setStatus(waiting);
    await Promise.resolve();
    expectStoppingInPlace();
    setStatus(stopping);
    await Promise.resolve();
    expectStoppingInPlace();
  });

  it('REQ-AGENT-272 AC7: mounts the known stock row during startup without admitting another switch', () => {
    render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION}
      status={{ phase: 'opening', target: 'chat', surface: null, chatUrl: CHAT_URL }} />);
    expect(chatFrame()).not.toBeVisible();
    expect(new URL(chatFrame().src).searchParams.get('session')).toBe('native-pi-a');
    expect(screen.queryByRole('button', { name: /terminal/i })).not.toBeInTheDocument();
  });

  it('REQ-AGENT-280 AC3: never offers browser cancellation even without the mode menu', async () => {
    const [status, setStatus] = createSignal<typeof waiting | typeof stopping | typeof releasing | typeof opening>(waiting);
    render(() => <PiWebChat sessionId={SESSION_ID} generation={GENERATION} status={status()} progressInMenu={false} />);
    const source = chatFrame();
    for (const phase of [waiting, stopping, releasing, opening]) {
      setStatus(phase);
      await Promise.resolve();
      expect(screen.queryByRole('button', { name: 'Cancel switch' })).not.toBeInTheDocument();
      if (phase.surface === 'chat') expect(chatFrame()).toBe(source);
    }
  });
});

it.each([['chat', 'Entering Vibe mode...'], ['terminal', 'Entering Code mode...']] as const)(
  'announces %s immediately and keeps the same status through the handoff phases', async (target, announcement) => {
    const [switching, setSwitching] = createSignal(true);
    const [phase, setPhase] = createSignal<'active' | 'waiting' | 'stopping' | 'releasing' | 'opening' | 'complete'>('active');
    render(() => <PiWebSwitchControls phase={phase()} target={target} switching={switching()} />);
    expect(screen.getByRole('status')).toHaveTextContent(announcement);
    setSwitching(false);
    for (const pending of ['waiting', 'stopping', 'releasing', 'opening'] as const) {
      setPhase(pending);
      await Promise.resolve();
      expect(screen.getByRole('status')).toHaveTextContent(announcement);
    }
    setPhase('complete');
    await Promise.resolve();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  },
);

it('REQ-AGENT-272 AC5: never mounts an old, foreign, or malformed Chat frame for the current generation', async () => {
  const [status, setStatus] = createSignal(active);
  const [generation, setGeneration] = createSignal(GENERATION);
  render(() => <PiWebChat sessionId={SESSION_ID} generation={generation()} status={status()} />);
  expect(loadChatFrame(chatFrame())).toBeVisible();
  setGeneration(GENERATION + 1);
  await Promise.resolve();
  expect(screen.queryByTitle('Pi Chat')).not.toBeInTheDocument();
  expect(screen.getByText('Chat could not be opened.')).toBeVisible();
  const matching = CHAT_URL.replace('/g/7/', '/g/8/');
  for (const chatUrl of [`https://other.example${matching}`, `/unrelated${matching}`, 'http://[invalid']) {
    setStatus({ ...active, chatUrl });
    await Promise.resolve();
    expect(screen.queryByTitle('Pi Chat')).not.toBeInTheDocument();
    expect(screen.getByText('Chat could not be opened.')).toBeVisible();
  }
  setStatus({ ...active, chatUrl: matching });
  await Promise.resolve();
  expect(new URL(chatFrame().src).pathname).toBe(`/api/pi-web/${SESSION_ID}/g/8/a/${ATTACHMENT}/`);
});

it('offers the existing retry action without presenting an unconfirmed Chat writer', async () => {
  const [retried, setRetried] = createSignal(false);
  render(() => <><PiWebChat sessionId={SESSION_ID} generation={GENERATION}
    status={{ phase: 'failed', surface: null, target: 'chat', chatUrl: CHAT_URL }}
    problem="Chat startup did not settle." onRetry={() => setRetried(true)} />
    {retried() && <output>Retry requested</output>}</>);
  expect(screen.queryByTitle('Pi Chat')).not.toBeInTheDocument();
  expect(screen.getByText('Chat startup did not settle.')).toBeVisible();
  await fireEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
  expect(screen.getByText('Retry requested')).toBeVisible();
});
