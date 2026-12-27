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
  editor.innerHTML = '<div class="editor-input"></div><button data-composer-action="model"></button><div class="codeflare-todo-header"></div>';
  for (const el of editor.children) el.getBoundingClientRect = rect;
  const steps = visibleSteps('vibe', caps);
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

it('shows GitHub and VS Code steps only for available actions', () => {
  document.body.innerHTML = '<div data-tour="repos"></div><button data-tour="clone" disabled></button><button data-tour="profile"></button><button data-tour-editor="opened"></button>';
  expect(visibleSteps('github', caps)).toHaveLength(1);
  expect(visibleSteps('github', { ...caps, github: false })).toHaveLength(0);
  expect(visibleSteps('vscode', caps, 'other')).toHaveLength(0);
  expect(visibleSteps('vscode', caps, 'opened')[0].target).toBe(document.querySelector('[data-tour-editor]'));
  expect(visibleSteps('vscode', { ...caps, vscode: false }, 'opened')).toHaveLength(0);
});
