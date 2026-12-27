import { catalogue, type Capabilities, type TourId } from './catalogue';

const activeFrame = () => document.querySelector<HTMLIFrameElement>('.pi-web-chat--active iframe.pi-web-chat__frame');

function presented(el: HTMLElement) {
  if (!el.isConnected || el.closest('[inert], [hidden], [aria-hidden="true"], .layout-hidden-handoff-pane')
    || el.matches(':disabled,[aria-disabled="true"]')) return false;
  const { width, height } = el.getBoundingClientRect();
  return width > 0 && height > 0 && el.ownerDocument.defaultView?.getComputedStyle(el).visibility !== 'hidden';
}

function find(selector: string, root: ParentNode = document) {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).find(presented);
}

export function chatTargets() {
  const frame = activeFrame();
  if (!frame || !presented(frame)) return;
  const app = frame.contentDocument?.querySelector<HTMLElement & {
    isRenderedModalOpen?(): boolean; isChatVisible?(): boolean;
  }>('pi-web-app');
  const shell = app?.shadowRoot;
  const chat = shell?.querySelector<HTMLElement & { questionActions?: unknown }>('main.chat-view > conversation-layout');
  const editor = chat?.querySelector('[slot="composer"] prompt-editor')?.shadowRoot;
  const history = chat?.querySelector<HTMLElement & { pendingDialogs?: unknown[] }>('chat-view');
  return { frame, shell, editor, history, blocked: !editor || app?.isChatVisible?.() === false
    || !!shell?.querySelector('main.chat-view > :is(model-picker, command-picker), auth-dialog')
    || app?.isRenderedModalOpen?.() || chat?.questionActions !== undefined || !!history?.pendingDialogs?.length
    || !!editor?.querySelector('autocomplete-menu')?.shadowRoot?.querySelector('[data-ui-context="completions"]') };
}

const editorTargets: Record<string, string> = {
  prompt: '.editor-input', model: '[data-composer-action="model"]', tasks: '[aria-label="Tasks & Graphs"]',
  thinking: '[data-composer-action="thinking"]', validator: '[aria-label="Validator"]',
  loop: '[aria-label="Loop"]', goal: '[aria-label="Goal"]',
  'task-summary': '.codeflare-todo-header', 'task-list': '.codeflare-todo-list', 'task-new': '[aria-label="+ New Task"]',
};

// A phone keeps both browsers mounted, but only one can be measured. Include
// the other face in navigation without ever spotlighting it while it is hidden.
function browserTarget(browser: 'github' | 'storage', selector: string, includeFolded: boolean) {
  const face = document.querySelector<HTMLElement>(`.dashboard-browsers > .panel-flip-face--${browser}`);
  if (!face) return;
  if (!face.hidden) return find(selector, face);
  const band = face.parentElement;
  if (!includeFolded || !band || band.dataset.layout !== 'flip' || !presented(band)) return;
  return Array.from(face.querySelectorAll<HTMLElement>(selector)).find(el => el.closest('[hidden]') === face
    && !el.closest('[inert], [aria-hidden="true"]') && !el.matches(':disabled, [aria-disabled="true"]'));
}

export function visibleSteps(id: TourId, caps: Capabilities, editorSession?: string, includeFolded = false) {
  const tour = catalogue[id];
  if (tour.when && !tour.when(caps)) return [];
  const chat = id === 'vibe' || id === 'tasks' ? chatTargets() : undefined;
  if ((id === 'vibe' || id === 'tasks') && (!chat?.editor || chat.blocked)) return [];
  const resolve = (key: string, browser?: 'github' | 'storage') => {
    const selector = key === 'repo-search' ? '.github-connected-header [aria-label="Search repositories"]'
      : key === 'github-connect' ? '.github-panel [data-tour="github-connect"]' : `[data-tour="${key}"]`;
    if (browser) return browserTarget(browser, selector, includeFolded);
    if (key === 'dashboard-actions') return find('.dashboard-session-list [data-tour="session-actions"]');
    if (key === 'session-actions') return find('.session-dropdown [data-tour="session-actions"]');
    if (key === 'history') return chat?.history && presented(chat.history) ? chat.history : undefined;
    if (chat?.editor && editorTargets[key]) return find(editorTargets[key], chat.editor);
    if (key === 'editor-launch') {
      if (!editorSession) return;
      return Array.from(document.querySelectorAll<HTMLElement>('[data-tour-editor]'))
        .find(el => el.dataset.tourEditor === editorSession && presented(el));
    }
    return find(selector);
  };
  // A late frame or connecting terminal must not silently skip the initial prompt.
  const terminal = id === 'code' ? resolve('terminal') : undefined;
  if ((id === 'vibe' && !resolve('prompt')) || (id === 'code' && !terminal)) return [];
  return tour.steps.flatMap(step => {
    if (step.id === 'provider' && id === 'code' && terminal?.dataset.tourProvider !== 'pi') return [];
    if (step.browser && catalogue[step.browser].when?.(caps) === false) return [];
    const target = (!step.when || step.when(caps)) && resolve(step.target, step.browser);
    if (!target) return [];
    const folded = step.browser ? target.closest<HTMLElement>('.panel-flip-face[hidden]') : null;
    return [{ ...step, target, folded }];
  });
}

export function resolveTour(base?: TourId, context?: TourId): TourId | undefined {
  if (!base || document.hidden || find('dialog[open], [role="alertdialog"], [role="dialog"]:not(.tour-card,.settings-panel,.storage-panel), .session-context-menu, .header-user-dropdown, .tiling-overlay')) return;
  if (base === 'settings' || base === 'storage') return base;
  if (find('.session-dropdown')) return 'switcher';
  if (base === 'vibe' && activeFrame()?.hasAttribute('data-codeflare-todo-open')) return 'tasks';
  if (base === 'dashboard' && (context === 'storage' || context === 'github') && find(`.panel-flip-face--${context}`)) return context;
  return base;
}
