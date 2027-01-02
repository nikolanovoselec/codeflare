import { catalogue, type Capabilities, type TourId } from './catalogue';
import { project } from './project';
import type { OperatorTourId } from './operators';

const activeFrame = () => document.querySelector<HTMLIFrameElement>('.pi-web-chat--active iframe.pi-web-chat__frame');

function presented(el: HTMLElement) {
  if (!el.isConnected || el.closest('[inert], [hidden], [aria-hidden="true"], .layout-hidden-handoff-pane, dialog:not([open]), details:not([open]) > :not(summary)')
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
  const tabs = shell?.querySelector('main > app-mobile-main-tabs')?.shadowRoot;
  return { frame, shell, editor, history, tabs, blocked: !editor || app?.isChatVisible?.() === false
    || !!shell?.querySelector('main.chat-view > :is(model-picker, command-picker), auth-dialog')
    || app?.isRenderedModalOpen?.() || chat?.questionActions !== undefined || !!history?.pendingDialogs?.length
    || !!editor?.querySelector('autocomplete-menu')?.shadowRoot?.querySelector('[data-ui-context="completions"]') };
}

// Never pull a reader away from the current part of the conversation.
function visibleEvent(history: HTMLElement) {
  const page = history.ownerDocument.documentElement;
  if (page.hasAttribute('data-codeflare-chat-compact') || page.hasAttribute('data-codeflare-events-hidden') || !presented(history)) return;
  const pane = history.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const view = { left, top, right: left + (viewport?.width ?? window.innerWidth),
    bottom: top + (viewport?.height ?? window.innerHeight) };
  const groups = history.shadowRoot?.querySelectorAll<HTMLElement>('details.event-group > summary');
  if (!groups) return;
  for (let i = groups.length - 1; i >= 0; i--) {
    const summary = groups[i];
    const box = summary.getBoundingClientRect();
    if (box.top >= pane.top && box.bottom <= pane.bottom && presented(summary) && project(summary, view)?.clipped === false) return summary;
  }
}

const editorTargets: Record<string, string> = {
  attach: '[data-composer-action=attach]', send: '[data-composer-action=send]', stop: '[data-composer-action=stop]',
  prompt: '.editor-input', model: '[data-composer-action="model"]', tasks: '[aria-label="Tasks & Graphs"]',
  thinking: '[data-composer-action="thinking"]', validator: '[aria-label="Validator"]',
  loop: '[aria-label="Loop"]', goal: '[aria-label="Goal"]',
  'task-summary': '.codeflare-todo-heading:has(.codeflare-todo-detail)',
  'task-update': '[aria-label="Update Tasks"]', 'task-new': '[aria-label="+ New Task"]',
  'task-status': '.codeflare-todo-row:has(.codeflare-todo-status)',
};

const controls: Record<string, string> = {
  'repo-search': '.github-connected-header [aria-label="Search repositories"]',
  'repo-refresh': '.github-connected-header [aria-label="Refresh repositories"]',
  'repo-manage': '.github-connected-header [aria-label="Manage GitHub connection"]',
  'repo-disconnect': '.github-connected-header [aria-label="Disconnect GitHub"]',
  'repo-retry': '.github-panel .github-retry-btn',
  'github-connect': '.github-panel [data-tour="github-connect"]',
  recent: '.dashboard-session-list .session-stat-card:has(.session-stat-card__selector)',
  'card-timer': '.dashboard-session-list .session-stat-card__timer',
  'dashboard-actions': '.dashboard-session-list [data-tour="session-actions"]',
  'session-actions': '.session-dropdown [data-tour="session-actions"]',
  'session-vault': '[data-overflow-action="vault"] button',
  'session-operators': '[data-overflow-action="operators"] .operator-activity-trigger',
  'terminal-tab': '[data-tour="terminals"] [role="tab"]',
  tiling: '.tiling-button',
  'switcher-choices': '.session-dropdown .session-agent-choices',
  'switcher-multiview': '.session-dropdown .session-dropdown__multiview',
  'switcher-card': '.session-dropdown .session-stat-card:has(.session-stat-card__selector):not([data-selecting="true"] *)',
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

function settingsTarget(section: string, selector: string) {
  const panel = document.getElementById(`accordion-panel-${section}`);
  if (!panel || panel.closest('[inert], [hidden]')) return;
  const folded = panel.getAttribute('aria-hidden') === 'true' ? panel : null;
  // The portal list is fetched on expansion. Keep its place in the sequence
  // even when an account has no configured portals or the request fails.
  const control = panel.querySelector<HTMLElement>(selector) ?? (section === 'mcp'
    ? panel.querySelector<HTMLElement>('.settings-hint') : null);
  if (!control || control.matches(':disabled,[aria-disabled="true"]') || control.closest('[hidden], [inert]')) return;
  if (!folded && !presented(control)) return;
  return { target: control, folded };
}

// Pick a single live workflow. In particular, My Operators keeps its drafts
// mounted under hidden tabs, and My activity keeps the list below the detail.
const operatorViews: [string, OperatorTourId][] = [
  ['.operator-diagnostic-panel', 'operator-diagnostics'],
  ['.operator-recovery-panel', 'operator-recovery'],
  ['.operator-activity-detail, .operator-owned-detail', 'operator-result'],
  ['.operator-update-heading', 'operator-updates'],
  ['.operator-release-facts', 'operator-release'],
  ['.operator-create', 'operator-create'],
  ['.operator-import', 'operator-import'],
  ['.operator-submission', 'operator-submit'],
  ['.operator-manual-review', 'operator-run'],
  ['.operator-remove-confirm', 'operator-remove'],
  ['.operator-consent-card', 'operator-schedule'],
  ['.operator-installed-item[data-editing="true"]', 'operator-configure'],
  ['#operator-installed-panel', 'operator-installed'],
  ['#operator-catalog-panel', 'operator-catalog'],
  ['#operator-runs-panel', 'operator-runs'],
  ['.operator-permission', 'operator-audience'],
  ['.operator-access-content h3[tabindex]', 'operator-limits'],
  ['.operator-access-content', 'operator-access'],
  ['.operator-version-detail', 'operator-review'],
  ['.operator-submissions', 'operator-submissions'],
  ['[aria-label="My activity"]', 'operator-activity'],
  ['[aria-label="Register operator"]', 'operator-register'],
  ['section.operator-publication form, section.operator-publication .operator-withdrawal', 'operator-publication'],
  ['#operator-versions', 'operator-versions'],
  ['#operator-permissions', 'operator-permissions'],
  ['#operator-installed .admin-profile-editor', 'operator-policy'],
  ['#operator-installed', 'operator-shared'],
  ['section.operator-publication, .operator-update-detail', 'operator-publication'],
  ['[aria-label="Operator catalog"]', 'operator-management'],
];

export function operatorView() {
  const root = find('.operator-dropdown, .operator-management');
  if (!root) return;
  for (const [selector, id] of operatorViews) {
    const view = find(selector, root);
    if (!view) continue;
    // Never mix fields from different open copies or widen a result to the list.
    return { id, root: id === 'operator-configure' || view.matches('.operator-owned-detail, .operator-consent-card, .operator-remove-confirm, .operator-recovery-panel') ? view : root };
  }
}

export function visibleSteps(id: TourId, caps: Capabilities, editorSession?: string, includeFolded = false) {
  const tour = catalogue[id];
  if (tour.when && !tour.when(caps)) return [];
  const operator = id.startsWith('operator-') ? operatorView() : undefined;
  if (id.startsWith('operator-') && operator?.id !== id) return [];
  const chat = id === 'vibe' || id === 'tasks' ? chatTargets() : undefined;
  if ((id === 'vibe' || id === 'tasks') && (!chat?.editor || chat.blocked)) return [];
  const resolve = (key: string, browser?: 'github' | 'storage') => {
    if (operator) return find(key, operator.root);
    const selector = controls[key] ?? `[data-tour="${key}"]`;
    if (browser) return browserTarget(browser, selector, includeFolded);
    if (key === 'events') return chat?.tabs ? find('button[aria-label="Events"]', chat.tabs) : undefined;
    if (key === 'workspace-files') return chat?.tabs ? find('[title="Files"]', chat.tabs) : undefined;
    if (key === 'visible-event') return chat?.history && visibleEvent(chat.history);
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
    if (step.section) {
      const match = settingsTarget(step.section, step.target);
      if (!match) return [];
      const body = typeof step.body === 'function' ? step.body(match.target) : step.body;
      return [{ ...step, ...match, body }];
    }
    const target = (!step.when || step.when(caps)) && resolve(step.target, step.browser);
    if (!target) return [];
    const folded = step.browser ? target.closest<HTMLElement>('.panel-flip-face[hidden]') : null;
    return [{ ...step, target, folded, body: typeof step.body === 'function' ? step.body(target) : step.body }];
  });
}

export function resolveTour(base?: TourId, context?: TourId): TourId | undefined {
  if (!base || document.hidden || find('dialog[open], [role="alertdialog"], [role="dialog"]:not(.tour-card,.settings-panel,.storage-panel,.operator-dropdown), .session-context-menu, .header-user-dropdown, .tiling-overlay, .operator-grant-picker [role=listbox], .operator-role-help')) return;
  if (base === 'operator-management' || base === 'operator-runs' || document.querySelector('.operator-dropdown')) {
    const view = operatorView();
    if (view || base.startsWith('operator-')) return view?.id;
  }
  if (base === 'settings' && find('[data-tour="reset-tours"][aria-expanded="true"]')) return;
  if (base === 'settings' || base === 'storage') return base;
  if (find('.session-dropdown')) return 'switcher';
  if (base === 'vibe' && activeFrame()?.hasAttribute('data-codeflare-todo-open')) return 'tasks';
  if (base === 'dashboard' && (context === 'storage' || context === 'github') && find(`.panel-flip-face--${context}`)) return context;
  return base;
}
