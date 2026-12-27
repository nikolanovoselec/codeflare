import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveTour, visibleSteps } from '../../lib/guided-tours/targets';

const caps = { demo: true, pi: true, vscode: true, github: true };
const rect = () => new DOMRect(15, 40, 140, 36);
beforeEach(() => { vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(rect); });
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

it('targets only the active Vibe prompt and the opened Tasks panel, never a parked editor or a question', () => {
  document.body.innerHTML = '<div inert><iframe class="pi-web-chat__frame"></iframe></div><div class="pi-web-chat--active"><iframe class="pi-web-chat__frame"></iframe></div>';
  const frame = document.querySelectorAll('iframe')[1];
  const doc = frame.contentDocument!;
  const app = doc.body.appendChild(doc.createElement('pi-web-app'));
  const shell = app.attachShadow({ mode: 'open' });
  shell.innerHTML = '<main class="chat-view"><conversation-layout><div slot="composer"><prompt-editor></prompt-editor></div></conversation-layout></main>';
  const editor = shell.querySelector('prompt-editor')!.attachShadow({ mode: 'open' });
  editor.innerHTML = `<div class="editor-input"></div>
    <button data-composer-action="model"></button>
    <div class="codeflare-todo-header"></div>
    <button data-composer-action="thinking"></button>
    <button aria-label="Validator"></button>
    <button aria-label="Loop" disabled></button>
    <button aria-label="Goal"></button>`;
  for (const el of editor.children) el.getBoundingClientRect = rect;
  const steps = visibleSteps('vibe', caps);
  expect(steps.find(s => s.target === editor.querySelector('[data-composer-action="thinking"]'))?.body).toMatch(/reasoning/i);
  expect(steps.find(s => s.target === editor.querySelector('[aria-label="Validator"]'))?.body).toMatch(/task/i);
  expect(steps.find(s => s.target === editor.querySelector('[aria-label="Goal"]'))?.body).toMatch(/objective/i);
  expect(steps.some(s => s.target.matches(':disabled'))).toBe(false);
  expect(steps[0].target).toBe(editor.querySelector('.editor-input'));
  expect(steps[0].body).toContain('/login');
  expect(visibleSteps('vibe', { ...caps, demo: false })[0].body).not.toContain('/login');
  frame.setAttribute('data-codeflare-todo-open', '');
  expect(resolveTour('vibe')).toBe('tasks');
  expect(visibleSteps('tasks', caps)[0].target).toBe(editor.querySelector('.codeflare-todo-header'));
  const picker = shell.querySelector('main')!.appendChild(doc.createElement('model-picker'));
  expect(visibleSteps('vibe', caps)).toEqual([]);
  picker.remove();
  Object.assign(app, { isRenderedModalOpen: () => true });
  expect(visibleSteps('tasks', caps)).toEqual([]);
});

it('prioritizes the open session switcher and pauses behind real dialogs', () => {
  document.body.innerHTML = '<div class="session-dropdown"><h2 data-tour="switcher-title"></h2></div>';
  expect(resolveTour('code')).toBe('switcher');
  expect(visibleSteps('switcher', caps)).toHaveLength(1);
  document.body.insertAdjacentHTML('beforeend', '<dialog open>Confirm</dialog>');
  expect(resolveTour('code')).toBeUndefined();
});

it('never targets the closed or hidden storage browser, and selects the visible dashboard face on request', () => {
  document.body.innerHTML = '<aside inert><nav data-tour="storage-path"></nav></aside><div class="panel-flip-face--storage" hidden><nav data-tour="storage-path"></nav></div>';
  expect(visibleSteps('storage', caps)).toHaveLength(0);
  document.querySelector('div')!.hidden = false;
  expect(resolveTour('dashboard', 'storage')).toBe('storage');
  expect(visibleSteps('storage', caps)[0].target).toBe(document.querySelector('div nav'));
});

it('separates the dashboard shortcuts from browser and workspace actions', () => {
  document.body.innerHTML = `<section data-tour="dashboard-github"><button data-tour="latest-clone" disabled></button></section>
    <section data-tour="storage-usage"></section><div data-tour="terminal"></div><button data-tour="new-terminal"></button>
    <button data-tour="storage-select"></button><button data-tour="storage-upload"></button><button data-tour="storage-folder" hidden></button>
    <a data-tour="repo-link"></a><button data-tour="clone"></button>`;
  expect(visibleSteps('dashboard', { ...caps, github: false }).map(s => s.id)).toEqual(['usage']);
  expect(visibleSteps('dashboard', caps).map(s => s.id)).toEqual(['latest', 'usage']);
  expect(visibleSteps('code', caps).find(s => s.target === document.querySelector('button[data-tour="new-terminal"]'))?.body).toMatch(/terminal/i);
  expect(visibleSteps('storage', caps).map(s => s.id)).toEqual(['select', 'upload']);
  expect(visibleSteps('github', caps).map(s => s.id)).toEqual(['open', 'clone']);
});

it('guides only available Code browser controls, independently of the summary cards', () => {
  document.body.innerHTML = `<button data-tour="github-connect">Summary</button><aside inert><button data-tour="storage-sync"></button></aside>
    <div class="dashboard-browsers">
      <div class="panel-flip-face panel-flip-face--github"><h2 data-tour="repos"></h2>
        <section class="github-panel"><button data-tour="github-connect">Browser</button></section></div>
      <div class="panel-flip-face panel-flip-face--storage"><h2 data-tour="storage-browser"></h2>
        <nav data-tour="storage-path"></nav><button data-tour="storage-sync" disabled></button>
        <button data-tour="storage-hidden"></button><button data-tour="storage-select"></button>
        <div hidden><button data-tour="storage-folder"></button></div><button data-tour="storage-upload"></button>
        <button data-tour="storage-refresh"></button></div>
    </div>`;
  const dashboard = visibleSteps('dashboard', caps);
  expect(dashboard.find(s => /Connect GitHub/.test(s.title))?.target.textContent).toBe('Browser');
  const storage = visibleSteps('dashboard', { ...caps, github: false });
  expect(storage.map(s => s.title)).toEqual(['Storage Browser', 'Find your files', 'Show hidden files',
    'Select several items', 'Upload from your device', 'Refresh the listing']);
  document.querySelector<HTMLButtonElement>('.dashboard-browsers [data-tour="storage-sync"]')!.disabled = false;
  const enabled = visibleSteps('dashboard', caps);
  expect(enabled.find(s => s.title === 'Sync your work')?.body).toMatch(/running sessions/i);
  const dashboardActions = enabled.filter(step => step.browser === 'storage').map(step => step.title);
  expect(dashboardActions.slice(1, 4)).toEqual(['Find your files', 'Sync your work', 'Show hidden files']);
  expect(visibleSteps('storage', caps).slice(0, 3).map(step => step.title))
    .toEqual(['Find your files', 'Show hidden files', 'Sync your work']);
});

it('shows GitHub and VS Code steps only for available actions', () => {
  document.body.innerHTML = '<div data-tour="repos"></div><button data-tour="clone" disabled></button><button data-tour="profile"></button><button data-tour-editor="opened"></button>';
  expect(visibleSteps('github', caps)).toHaveLength(1);
  expect(visibleSteps('github', { ...caps, github: false })).toHaveLength(0);
  expect(visibleSteps('vscode', caps, 'other')).toHaveLength(0);
  expect(visibleSteps('vscode', caps, 'opened')[0].target).toBe(document.querySelector('[data-tour-editor]'));
  expect(visibleSteps('vscode', { ...caps, vscode: false }, 'opened')).toHaveLength(0);
});
