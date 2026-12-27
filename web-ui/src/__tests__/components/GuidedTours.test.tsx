import { fireEvent, render, screen, waitFor, cleanup } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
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
      <button data-tour="settings-appearance">Appearance</button>
      <button data-tour="settings-session">Session Defaults</button>
      <button data-tour="settings-tours">Guided Tours</button>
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
    tours.setAutomatic(true);
    await screen.findByRole('heading', { name: 'Your dashboard' });
    launch('workspace');
    await screen.findByRole('heading', { name: 'Your editor opens in a new tab' });
    tours.reset();
    await screen.findByRole('heading', { name: 'Your dashboard' });
    launch('workspace');
    await screen.findByRole('heading', { name: 'Your editor opens in a new tab' });
    changeOwner('next');
    await screen.findByRole('heading', { name: 'Your dashboard' });
  });

  it('resumes a saved step, pauses for a blocking surface and advances on the actual control', async () => {
    read.mockResolvedValue({ automatic: true, tours: { settings: 'session' } });
    const { block } = mount('settings');
    await screen.findByRole('heading', { name: 'Session defaults' });
    block(true); expect(screen.queryByRole('dialog')).toBeNull();
    block(false); await screen.findByRole('dialog');
    click('Session Defaults');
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
    await screen.findByRole('heading', { name: 'Adjust your display' });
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
    tours.start('code'); expect(tours.pending()).toBe('Code Mode');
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
    expect(tours.items().map(i => i.id)).toEqual(['dashboard', 'code', 'storage', 'switcher', 'settings']);
  });
});
