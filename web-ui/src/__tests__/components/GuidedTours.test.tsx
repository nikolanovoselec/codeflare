import { fireEvent, render, screen, waitFor, cleanup } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTourProgress, updateTourProgress } from '../../api/guided-tours';
import { createGuidedTours } from '../../lib/guided-tours/controller';
import { catalogue, type TourId } from '../../lib/guided-tours/catalogue';
import GuidedTourHost from '../../components/tours/GuidedTourHost';

vi.mock('../../api/guided-tours', () => ({ getTourProgress: vi.fn(), updateTourProgress: vi.fn() }));
const read = vi.mocked(getTourProgress);
const save = vi.mocked(updateTourProgress);
const capabilities = { demo: true, pi: true, github: true, vscode: true };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const visible = () => new DOMRect(20, 20, 130, 40);

function mount(surface: TourId = 'dashboard') {
  const [owner, changeOwner] = createSignal('first');
  const [current, change] = createSignal<TourId | undefined>(surface);
  const [caps, setCaps] = createSignal(capabilities);
  const [blocked, block] = createSignal(false);
  const [editor, launch] = createSignal<string | undefined>(undefined, { equals: false });
  let tours!: ReturnType<typeof createGuidedTours>;
  const create = vi.fn();
  const view = render(() => {
    tours = createGuidedTours(owner, caps);
    return <>
      <div data-tour="dashboard-home" />
      <button data-tour="dashboard-profile">Account</button>
      <button data-tour="dashboard-settings">Preferences</button>
      <button data-tour="dashboard-create" onClick={create}>Create</button>
      <div id="accordion-panel-appearance"><button id="settings-show-tips">Tips</button></div>
      <div id="accordion-panel-session"><button id="settings-fast-start">Fast Start</button></div>
      <div id="accordion-panel-tours"><ul class="settings-tours-list"><li class="settings-tour-row">Dashboard</li></ul></div>
      <div data-tour="terminal" />
      <button data-tour="switcher" />
      <button data-tour-editor="workspace" />
      <GuidedTourHost editorSession={editor()} tours={tours} surface={current()} blocked={blocked()} />
    </>;
  });
  return { ...view, tours, change, changeOwner, setCaps, block, create, launch };
}

beforeEach(() => {
  read.mockResolvedValue({ automatic: true, tours: {} });
  save.mockResolvedValue(undefined);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(visible);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('REQ-TERM-055: Guided Tours', () => {
  it('guides a first visit through available controls without triggering the real action', async () => {
    const { create, tours } = mount();
    await screen.findByRole('heading', { name: 'Your dashboard' });
    click('Next');
    expect(screen.getByRole('heading')).toHaveTextContent('Revisit Guided Setup');
    click('Back');
    expect(screen.getByRole('heading')).toHaveTextContent('Your dashboard');
    click('Next'); click('Next');
    expect(screen.getByRole('heading')).toHaveTextContent('Make it yours');
    click('Next');
    expect(screen.getByRole('heading')).toHaveTextContent('Start a session');
    click('Finish');
    expect(create).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tours.items().find(i => i.id === 'dashboard')?.status).toBe('Completed');
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ tour: 'dashboard', step: 'completed' }));
  });

  it('remembers dismissal across visits and permits manual replay with automatic tours off', async () => {
    const { tours, change } = mount();
    await screen.findByRole('dialog'); click('Close tour');
    await waitFor(() => expect(save).toHaveBeenCalledWith({ tour: 'dashboard', step: 'dismissed' }));
    change('settings');
    await screen.findByRole('dialog'); click('Turn off tours');
    change('dashboard');
    expect(tours.automatic()).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
    tours.start('dashboard'); await screen.findByRole('dialog');
    click('Close tour'); tours.reset();
    flush();
    expect(tours.automatic()).toBe(true);
    expect(tours.items().every(item => item.status === 'Not started')).toBe(true);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ reset: true }));
  });

  it('includes both browsers when replaying Dashboard with automatic tours off', async () => {
    read.mockResolvedValue({ automatic: false, tours: { dashboard: 'completed', github: 'completed', storage: 'path' } });
    const { container, tours } = mount();
    container.insertAdjacentHTML('beforeend', `<div class="dashboard-browsers">
      <div class="panel-flip-face panel-flip-face--github"><div data-tour="repos"></div></div>
      <div class="panel-flip-face panel-flip-face--storage"><div data-tour="storage-browser"></div>
        <button data-tour="storage-upload">Upload</button></div></div>`);
    await waitFor(() => expect(tours.ready()).toBe(true));
    tours.start('dashboard');
    await screen.findByRole('dialog');
    click('Next'); click('Next'); click('Next');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Start a session');
    click('Next');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('GitHub Browser');
    click('Next');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Storage Browser');
    click('Next');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/current folder/i);
    click('Finish');
    expect(tours.saved('dashboard')).toBe('completed');
    expect(tours.saved('github')).toBe('completed');
    expect(tours.saved('storage')).toBe('path');
    expect(tours.automatic()).toBe(false);
  });

  it('follows the visible mobile browser through both flips and reverse-button focus', async () => {
    read.mockResolvedValue({ automatic: true, tours: { dashboard: 'completed' } });
    const { container, tours } = mount();
    container.insertAdjacentHTML('beforeend', `
      <div class="panel-flip-face panel-flip-face--github">
        <div data-tour="repos"></div><button class="github-flip-btn">Show storage</button>
      </div>
      <div class="panel-flip-face panel-flip-face--storage" hidden>
        <nav data-tour="storage-path"></nav><button class="panel-flip-back-btn">Show GitHub</button>
      </div>`);
    const [github, storage] = container.querySelectorAll<HTMLElement>('.panel-flip-face');
    const flip = (from: HTMLElement, to: HTMLElement) => {
      fireEvent.click(from.querySelector('button')!);
      from.hidden = true;
      to.hidden = false;
      to.querySelector('button')!.focus();
    };
    await waitFor(() => expect(tours.ready()).toBe(true));
    flip(github, storage);
    await screen.findByRole('heading', { name: 'Find your files' });
    click('Close tour');
    flip(storage, github);
    await screen.findByRole('heading', { name: 'Your repositories' });
  });

  it('restores the manual step after a tab switch with automatic tours off', async () => {
    read.mockResolvedValue({ automatic: false, tours: {} });
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const { tours } = mount();
    await waitFor(() => expect(tours.ready()).toBe(true));
    tours.start('dashboard');
    await screen.findByRole('dialog');
    click('Next'); click('Next'); click('Next');
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await screen.findByRole('heading', { name: 'Start a session' });
    expect(tours.automatic()).toBe(false);
  });

  it('requires a fresh VS Code launch after enabling tours, reset or account changes', async () => {
    read.mockResolvedValueOnce({ automatic: false, tours: {} });
    const { tours, launch, changeOwner } = mount();
    await waitFor(() => expect(tours.ready()).toBe(true));
    launch('workspace');
    flush(); // The first launch occurred while automatic tours were off.
    tours.setAutomatic(true);
    await screen.findByRole('heading', { name: 'Your dashboard' });
    launch('workspace');
    await screen.findByRole('heading', { name: 'Your VS Code workspace' });
    tours.reset();
    await screen.findByRole('heading', { name: 'Your dashboard' });
    launch('workspace');
    await screen.findByRole('heading', { name: 'Your VS Code workspace' });
    changeOwner('next');
    await screen.findByRole('heading', { name: 'Your dashboard' });
  });

  it('resumes a saved step, pauses for a blocking surface and advances on the actual control', async () => {
    read.mockResolvedValue({ automatic: true, tours: { settings: 'session' } });
    const { block } = mount('settings');
    await screen.findByRole('heading', { name: 'Fast Start' });
    block(true);
    flush();
    expect(screen.queryByRole('dialog')).toBeNull();
    block(false); await screen.findByRole('dialog');
    click('Fast Start');
    await screen.findByRole('heading', { name: 'Replay a tour' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('does not start over typing or on a failed read; retries and isolates account changes', async () => {
    read.mockRejectedValueOnce(new Error('offline'));
    const { tours, changeOwner } = mount();
    await waitFor(() => expect(tours.error()).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    tours.retry(); await screen.findByRole('dialog');
    fireEvent.keyDown(document.body, { key: 'a' });
    expect(screen.queryByRole('dialog')).toBeNull();
    read.mockResolvedValue({ automatic: false, tours: { code: 'completed' } });
    changeOwner('second');
    await waitFor(() => expect(tours.items().find(i => i.id === 'code')?.status).toBe('Completed'));
    expect(tours.items().find(i => i.id === 'dashboard')?.status).toBe('Not started');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits for the next visit if typing begins before progress arrives', async () => {
    let ready!: () => void;
    read.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve({ automatic: true, tours: {} }); }));
    const { tours, change } = mount();
    fireEvent.keyDown(document.body, { key: 'a' });
    ready();
    await waitFor(() => expect(tours.ready()).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    change('settings');
    await screen.findByRole('heading', { name: 'Dashboard tips' });
  });

  it('ignores a late read for an account that is no longer active', async () => {
    let answer!: () => void;
    read.mockReturnValueOnce(new Promise(resolve => { answer = () => resolve({ automatic: false, tours: { dashboard: 'dismissed' } }); }));
    const { tours, changeOwner } = mount();
    changeOwner('new-owner');
    await screen.findByRole('dialog');
    answer(); await Promise.resolve();
    expect(tours.automatic()).toBe(true);
    expect(screen.getByRole('heading')).toHaveTextContent('Your dashboard');
  });

  it('queues a requested tour until its screen opens and retries a failed save', async () => {
    read.mockResolvedValue({ automatic: false, tours: {} });
    const { tours, change } = mount();
    await waitFor(() => expect(tours.ready()).toBe(true));
    tours.start('code');
    flush();
    expect(tours.pending()).toBe('Code Mode');
    expect(screen.queryByRole('dialog')).toBeNull();
    change('code'); await screen.findByRole('dialog');
    expect(tours.pending()).toBeUndefined();
    save.mockRejectedValueOnce(new Error('offline'));
    click('Close tour');
    await waitFor(() => expect(tours.error()).toBeTruthy());
    tours.retry();
    await waitFor(() => expect(tours.error()).toBeUndefined());
    expect(save).toHaveBeenLastCalledWith({ tour: 'code', step: 'dismissed' });
  });

  it('resumes the retired graph stop at task actions and skips vanished buttons without drafting', async () => {
    read.mockResolvedValue({ automatic: true, tours: { tasks: 'graph' } });
    const { container, change, tours } = mount();
    const pane = container.appendChild(document.createElement('div'));
    pane.className = 'pi-web-chat--active';
    const frame = pane.appendChild(document.createElement('iframe'));
    frame.className = 'pi-web-chat__frame';
    frame.setAttribute('data-codeflare-todo-open', '');
    const doc = frame.contentDocument!;
    const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
    shell.innerHTML = '<main class="chat-view"><conversation-layout><div slot="composer"><prompt-editor></prompt-editor></div></conversation-layout></main>';
    const editor = shell.querySelector('prompt-editor')!.attachShadow({ mode: 'open' });
    editor.innerHTML = `<div class="codeflare-todo-heading"><span class="codeflare-todo-detail">2 open · 1 done</span></div>
      <div class="codeflare-todo-actions"><button aria-label="Update Tasks"></button><button aria-label="+ New Task"></button></div>
      <div class="codeflare-todo-row"><span class="codeflare-todo-status">Pending</span></div>`;
    for (const el of editor.querySelectorAll('*')) el.getBoundingClientRect = visible;
    let drafted = false;
    editor.addEventListener('click', () => { drafted = true; });
    change('vibe');
    await screen.findByRole('heading', { name: 'Update Tasks' });
    click('Back'); expect(screen.getByRole('heading')).toHaveTextContent('Task counts');
    click('Next'); click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('New Task');
    editor.querySelector('.codeflare-todo-actions')!.remove();
    await screen.findByRole('heading', { name: 'Task status and dependencies' });
    click('Finish'); tours.start('tasks');
    await screen.findByRole('heading', { name: 'Task counts' });
    expect(drafted).toBe(false);
  });

  it.each([[390, 844], [820, 1180], [1440, 900]])('walks Vibe controls without scrolling to past events at %i by %i', async (width, height) => {
    const { container, tours, change, setCaps } = mount();
    await screen.findByRole('dialog');
    setCaps({ ...capabilities, demo: false });
    const pane = container.appendChild(document.createElement('div'));
    pane.className = 'pi-web-chat--active';
    const frame = pane.appendChild(document.createElement('iframe'));
    frame.className = 'pi-web-chat__frame';
    frame.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
    const doc = frame.contentDocument!;
    const shell = doc.body.appendChild(doc.createElement('pi-web-app')).attachShadow({ mode: 'open' });
    shell.innerHTML = `<main class="chat-view"><app-mobile-main-tabs></app-mobile-main-tabs><conversation-layout>
      <chat-view></chat-view><div slot="composer"><prompt-editor></prompt-editor></div></conversation-layout></main>`;
    const tabs = shell.querySelector('app-mobile-main-tabs')!.attachShadow({ mode: 'open' });
    tabs.innerHTML = '<button aria-label="Events" aria-pressed="true"></button>';
    tabs.querySelector('button')!.getBoundingClientRect = visible;
    const chat = shell.querySelector('chat-view')!;
    chat.getBoundingClientRect = () => new DOMRect(0, 0, width, height - 160);
    const history = chat.attachShadow({ mode: 'open' });
    history.innerHTML = '<details class="event-group"><summary>Past</summary></details><details class="event-group"><summary>Live</summary></details>';
    const [past, live] = history.querySelectorAll('summary');
    past.getBoundingClientRect = () => new DOMRect(10, -70, 130, 32);
    past.scrollIntoView = () => { throw new Error('Scrolled to an old event'); };
    live.getBoundingClientRect = visible;
    const editor = shell.querySelector('prompt-editor')!.attachShadow({ mode: 'open' });
    editor.innerHTML = `<div class="editor-input"></div><button data-composer-action="model"></button>
      <button data-composer-action="thinking"></button><button aria-label="Tasks & Graphs"></button>
      <button aria-label="Validator"></button><button aria-label="Loop"></button><button aria-label="Goal"></button>`;
    for (const el of editor.children) el.getBoundingClientRect = visible;
    Object.assign(doc.documentElement.dataset, { codeflareTodoState: 'active', codeflareValidatorState: 'enabled',
      codeflareLoopState: 'enabled', codeflareGoalState: 'none' });
    const actions: Event[] = [];
    editor.addEventListener('click', event => actions.push(event));
    change('vibe');
    await screen.findByRole('heading', { name: 'Switch sessions' });
    click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('Events');
    click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('Inspect an event');
    // A compact frame can retain a measurable disclosure during the transition.
    change('dashboard');
    doc.documentElement.setAttribute('data-codeflare-chat-compact', '');
    change('vibe');
    await screen.findByRole('heading', { name: 'Ask Codeflare' });
    expect(tours.saved('vibe')).toBe('prompt');
    click('Back'); expect(screen.getByRole('heading')).toHaveTextContent('Events');
    chat.getBoundingClientRect = () => new DOMRect(0, 20, width, 1);
    doc.documentElement.removeAttribute('data-codeflare-chat-compact');
    window.dispatchEvent(new Event('resize'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('Ask Codeflare');
    click('Back');
    chat.getBoundingClientRect = () => new DOMRect(0, 0, width, height - 160);
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(screen.getByText('Step 2 of 10')).toBeInTheDocument());
    click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('Inspect an event');
    live.remove();
    await screen.findByRole('heading', { name: 'Ask Codeflare' });
    for (const name of ['Choose your model', 'Adjust reasoning effort', 'Tasks & Graphs', 'Validator', 'Loop', 'Goal']) {
      click('Next'); expect(screen.getByRole('heading')).toHaveTextContent(name);
    }
    click('Finish');
    expect(actions).toEqual([]);
    tours.start('vibe');
    await screen.findByRole('heading', { name: 'Switch sessions' });
    click('Next'); click('Next'); expect(screen.getByRole('heading')).toHaveTextContent('Ask Codeflare');
  });

  it('restricts provider guidance to demo agent prompts and removes unavailable features', async () => {
    for (const id of ['code', 'vibe'] as const) {
      const steps = catalogue[id].steps;
      const visibleTo = (caps: typeof capabilities) => steps.filter(s => !s.when || s.when(caps)).map(s => s.body).join(' ');
      expect(visibleTo(capabilities)).toMatch(/\/login.*subscription.*API key/);
      expect(visibleTo({ ...capabilities, demo: false })).not.toContain('/login');
      expect(visibleTo({ ...capabilities, pi: false })).not.toContain('/login');
    }
    const { tours, setCaps } = mount();
    await screen.findByRole('dialog');
    setCaps({ demo: false, pi: false, github: false, vscode: false });
    flush();
    expect(tours.items().map(i => i.id)).toEqual(['dashboard', 'code', 'storage', 'switcher', 'settings']);
  });
});
