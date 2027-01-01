import { Show, createEffect, createMemo, createSignal, onSettled, untrack } from 'solid-js';
import { piWebPrefix, type PiWebStatus } from '../api/pi-web';
import { readUiScale } from '../lib/brand';
import { disableVirtualKeyboardOverlay, getVirtualKeyboard } from '../lib/mobile';
import { showGrantedAgentEvent } from '../lib/agent-notifications';
import { sessionStore } from '../stores/session';
import { parseControlMessage, reconnectBackoffMs } from '../stores/terminal-protocol';
import { WS_CONNECT_TIMEOUT_MS } from '../lib/constants';
import PiWebSwitchControls from './PiWebSwitchControls';
import VibeButtonLabels from './VibeButtonLabels';
import { bindVibeEnter } from '../lib/vibe-enter';
import { delegateDirectRequest } from '../api/operator-creation';
import { bindOperatorSend } from '../lib/operator-creation';

export type ChatPanelSize = { compactHeight?: number; expanding?: boolean };

export type ChatConversationAction = 'new' | 'select';
type ChatConversationPhase = 'start' | 'accepted' | 'rejected' | 'unchanged';
type ConversationFeedback = {
  onActivate?: () => void;
  conversationAction?: ChatConversationAction;
  onConversationChange?: (action: ChatConversationAction, phase: ChatConversationPhase) => void;
};

type WorkflowState = {
  agents?: string;
  todo: 'active' | 'none' | 'unavailable';
  validator: 'enabled' | 'paused' | 'unavailable';
  loop: 'enabled' | 'paused' | 'unavailable';
  goal: 'active' | 'resumable' | 'none' | 'unavailable';
};

function parseWorkflowState(raw: string): WorkflowState | undefined {
  if (raw.length > 160) return;
  try {
    const message = JSON.parse(raw);
    if (message?.type !== 'workflow-state' || Object.keys(message).some(key => !['type', 'loop', 'goal', 'todo', 'validator', 'running', 'queued'].includes(key))) return;
    const { loop, goal, todo = 'unavailable', validator = 'unavailable', running, queued } = message;
    let agents: string | undefined;
    if (running !== undefined || queued !== undefined) {
      if (![running, queued].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 999999)) return;
      const count = (n: number) => `${n} agent${n === 1 ? '' : 's'}`;
      if (running) agents = `${count(running)} running${queued ? ` · ${queued} queued` : ''}`;
      else if (queued) agents = `${count(queued)} queued`;
    }
    if ((loop === 'enabled' || loop === 'paused' || loop === 'unavailable')
      && (goal === 'active' || goal === 'resumable' || goal === 'none' || goal === 'unavailable')
      && (validator === 'enabled' || validator === 'paused' || validator === 'unavailable')
      && (todo === 'active' || todo === 'none' || todo === 'unavailable')) return { loop, goal, todo, validator, agents };
  } catch { /* Invalid attention frames are ignored. */ }
}

type TodoTask = {
  id: number; subject: string; status: 'pending' | 'in_progress' | 'completed'; blockedBy: number[];
  validation?: 'checking' | 'accepted' | 'reopened' | 'unverified'; reason?: string;
};

function validTodoTask(task: TodoTask): boolean {
  if (!task || !Number.isSafeInteger(task.id) || typeof task.subject !== 'string'
    || !['pending', 'in_progress', 'completed'].includes(task.status)
    || !Array.isArray(task.blockedBy) || !task.blockedBy.every(Number.isSafeInteger)) return false;
  const { validation, reason } = task;
  if (Object.keys(task).length !== 4 + Number(validation !== undefined) + Number(reason !== undefined)) return false;
  if (validation === undefined) return reason === undefined;
  if (validation === 'checking' || validation === 'accepted') return task.status === 'completed' && reason === undefined;
  if (validation !== 'unverified' && !(validation === 'reopened' && task.status !== 'completed')) return false;
  return reason === undefined || (typeof reason === 'string' && reason.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason));
}

type TodoMessage = { type: 'todo-list'; requestId: string; revision: string | null; tasks: TodoTask[] | null }
  | { type: 'todo-invalidated'; requestId: string };
const todoRequestId = /^[A-Za-z0-9_-]{1,64}$/;
const todoReplyTimeoutMs = 5_000;

function parseTodoMessage(raw: string): TodoMessage | undefined {
  if (raw.length > 65_792) return;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.requestId !== 'string' || !todoRequestId.test(value.requestId)) return;
    if (value.type === 'todo-invalidated' && Object.keys(value).length === 2) return value;
    if (value.type !== 'todo-list' || Object.keys(value).length !== 4
      || !(value.revision === null || typeof value.revision === 'string' && todoRequestId.test(value.revision))) return;
    if (value.tasks !== null && (!Array.isArray(value.tasks) || !value.tasks.every(validTodoTask)
      || new TextEncoder().encode(JSON.stringify(value.tasks)).length > 65_536)) return;
    return value;
  } catch { /* Invalid frames never reach the editor. */ }
}

export interface ChatAttachmentBudget { attempts: number; startupRequested?: boolean }

interface PiWebChatProps extends ConversationFeedback {
  vibeEnterSends?: boolean;
  sessionId: string;
  generation: number;
  status: PiWebStatus;
  onRetry?: () => void;
  problem?: string;
  progressInMenu?: boolean;
  switchingTarget?: PiWebStatus['target'];
  onStartupReady?: (ready: boolean, focusPrompt?: () => void) => void;
  onConnectionChange?: (connected: boolean) => void;
  onFrameExhausted?: () => void;
  recoveryEnabled?: boolean;
  retryBudget?: ChatAttachmentBudget;
  prepareChatStart?: boolean;
  onPanelSize?: (size?: ChatPanelSize) => void;
  onKeyboardInset?: (inset: number) => void;
  fitTabletKeyboard?: boolean;
}

type ChatController = { hostUpdated(): void; hostDisconnected(): void };
type StockApp = Element & {
  isRenderedModalOpen?(): boolean;
  state?: { selectedSession?: { id?: string }; conversationSync?: string };
  addController?(controller: ChatController): void;
  removeController?(controller: ChatController): void;
};

type StockHistory = HTMLElement & {
  sessionId?: string; historyReady?: boolean; messageTotal?: number; messages?: unknown[]; hasMore?: boolean;
  pendingDialogs?: unknown[]; closedDialogs?: unknown[];
};

function focusStockStartupPrompt(frame: HTMLIFrameElement, doc: Document, src: string) {
  // Optional integration with the pinned Pi Web 1.202611.5 components. A
  // changed/inaccessible stock UI must not interfere with the normal Open.
  try {
    if (!frame.isConnected || frame.closest('[inert]') || getComputedStyle(frame).visibility !== 'visible'
      || frame.contentDocument !== doc || doc.documentElement.hasAttribute('data-pi-web-loading')) return;
    const expected = new URL(src);
    const current = new URL(doc.URL);
    if (current.origin !== expected.origin || current.pathname !== expected.pathname
      || ['project', 'workspace', 'session', 'view'].some(key => current.searchParams.get(key) !== expected.searchParams.get(key))
      || expected.searchParams.get('view') !== 'chat') return;
    const sessionId = expected.searchParams.get('session');
    const projectId = expected.searchParams.get('project');
    const workspaceId = expected.searchParams.get('workspace');
    if (!sessionId || !projectId || !workspaceId) return;

    const app = doc.querySelector<HTMLElement & { isChatVisible?(): boolean; isRenderedModalOpen?(): boolean }>('pi-web-app');
    if (app?.isChatVisible?.() !== true || app.isRenderedModalOpen?.() !== false) return;
    const conversation = app.shadowRoot?.querySelector<HTMLElement & { questionActions?: unknown }>('main.chat-view > conversation-layout');
    if (!conversation) return;
    const children = Array.from(conversation.children);
    const history = children.find(child => child.localName === 'chat-view') as StockHistory | undefined;
    if (!history || history.sessionId !== sessionId || history.historyReady !== true || history.messageTotal !== 0
      || history.hasMore !== false || !Array.isArray(history.messages) || history.messages.length !== 0
      || !Array.isArray(history.pendingDialogs) || history.pendingDialogs.length !== 0
      || !Array.isArray(history.closedDialogs) || history.closedDialogs.length !== 0 || conversation.questionActions !== undefined) return;

    const slot = children.find(child => child.slot === 'composer');
    const composer = Array.from(slot?.children ?? []).find(child => child.localName === 'prompt-editor') as (HTMLElement & {
      sessionId?: string; projectId?: string; workspaceId?: string; disabled?: boolean; focusInput?(): void;
    }) | undefined;
    if (!composer || composer.sessionId !== sessionId || composer.projectId !== projectId || composer.workspaceId !== workspaceId
      || composer.disabled !== false || composer.closest('[inert], [hidden]')) return;
    const editable = composer.shadowRoot?.querySelector('.cm-content[contenteditable="true"]');
    if (!editable?.getClientRects().length || doc.defaultView?.getComputedStyle(editable).visibility !== 'visible') return;
    composer.focusInput?.();
  } catch { /* The normal Open already revealed Chat. Never retry focus. */ }
}

const CHAT_STYLE_BUDGET_MS = 1500;

// Chat adopts constructed sheets, so DOM mutations alone cannot signal
// that the controls and local @font-face declarations have both taken effect.
function waitForChatStyles(doc: Document, historyReady: () => boolean, ready: () => void, remaining = CHAT_STYLE_BUDGET_MS) {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let layoutFrame: number | undefined;
  const cancel = () => {
    stopped = true;
    if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
    clearTimeout(retry);
    clearTimeout(deadline);
  };
  const finish = () => {
    if (stopped) return;
    cancel();
    ready();
  };
  const deadline = setTimeout(finish, remaining);
  const checkStyles = () => {
    // Sample used faces only after the selected transcript can contribute code.
    const style = historyReady() ? doc.defaultView?.getComputedStyle(doc.documentElement) : undefined;
    const family = style?.getPropertyValue('--pi-font').trim();
    if (!style || !family || style.getPropertyValue('--codeflare-chrome-ready').trim() !== '1'
        || style.getPropertyValue('--codeflare-fonts-ready').trim() !== '1') {
      retry = setTimeout(checkStyles, 50);
      return;
    }
    // The parent can report history before its descendants render code. Flush
    // their layout before capturing the current (possibly replaced) ready promise.
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined;
      if (!historyReady()) return checkStyles();
      doc.documentElement.getBoundingClientRect();
      void Promise.allSettled([doc.fonts.load(`400 14px ${family}`), doc.fonts.ready]).then(finish);
    });
  };
  checkStyles();
  return cancel;
}

function StockChatFrame(props: ConversationFeedback & {
  sessionId: string; generation: number;
  vibeEnterSends?: boolean;
  watchShell: boolean;
  startupBudget?: ChatAttachmentBudget;
  onShellTimeout: () => void;
  onComposerViewport: (focused?: boolean) => void;
  onConnectionChange?: PiWebChatProps['onConnectionChange']; src: string; workflowState?: WorkflowState; workflowBlocked: boolean; onTodoIntent: (source: string, frame: HTMLIFrameElement, doc: Document, type: 'todo-open' | 'todo-close', requestId: string, allowReconnect?: boolean) => void; keyboardInset: number; keyboardOpen: boolean; startupQuestion?: boolean; showFailure: boolean; onStartupReady?: PiWebChatProps['onStartupReady']; onStartupFailure?: (failed: false | 'navigation' | 'bootstrap') => void; onPanelSize?: PiWebChatProps['onPanelSize'] }) {
  // Pi Web 1.202611.5 prefers a saved browser theme to the gateway default.
  // Return to the Codeflare default once per origin, before the stock frame reads storage.
  try {
    const migrationKey = 'codeflare:pi-web-default-theme-v1';
    if (localStorage.getItem(migrationKey) === null) {
      localStorage.removeItem('pi-web-app-theme');
      localStorage.setItem(migrationKey, '1');
    }
  } catch { /* Stock also tolerates unavailable browser storage. */ }

  // Warm only the selected shell face while the scoped document navigates.
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
  if (family && document.fonts) void document.fonts.load(`400 14px ${family}`).catch(() => {});

  // Seed navigation before the same-origin frame starts, preserving existing choices.
  try {
    const key = 'pi-web:navigation-preferences';
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ pinnedIds: ['chat', 'files:workspace.files'], mobileCollapsed: false }));
    }
  } catch { /* Stock also tolerates unavailable browser storage. */ }

  // Pi Web reads the Sessions sidebar separately from its Chat and Files tabs.
  try {
    const key = 'pi-web:panel-collapse:v1';
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ version: 1, navigationPanelCollapsed: true, workspacePanelCollapsed: true }));
    }
  } catch { /* Stock also tolerates unavailable browser storage. */ }

  let observer: MutationObserver | undefined;
  let stopHistorySignal: (() => void) | undefined;
  let stopConnectionWatch: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let transcriptPoll: ReturnType<typeof setInterval> | undefined;
  let compactWatch: ReturnType<typeof watchCompactHistory> | undefined;
  createEffect(() => props.keyboardInset, () => compactWatch?.sample());
  // The embedded document can paint before the iframe load event. Keep it
  // laid out, but covered from mount through the existing style check.
  const [styling, setStyling] = createSignal(true);
  const [labelShell, setLabelShell] = createSignal<ShadowRoot | null>(null);
  // Undefined leaves desktop and parked frames alone; false requests multiline entry.
  createEffect(() => [props.vibeEnterSends, !props.workflowBlocked && !props.startupQuestion
    && !props.conversationAction && !props.showFailure && labelShell()] as const, ([enabled, shell]) => {
    if (shell && enabled !== undefined) return bindVibeEnter(shell, enabled);
  });
  createEffect(() => !props.workflowBlocked && !props.startupQuestion && !props.conversationAction && !props.showFailure && labelShell(), shell => {
    if (!shell) return;
    const submit = (event: Event) => {
      if (!event.isTrusted || !sessionStore.operatorsAvailable || document.hidden || !shell.host.isConnected) return;
      const editor = shell.querySelector<Element & Parameters<typeof bindOperatorSend>[0]>(
        'main.chat-view > conversation-layout [slot="composer"] prompt-editor');
      if (!editor || !event.composedPath().includes(editor)) return;
      const button = editor.shadowRoot?.querySelector<HTMLButtonElement>('[data-composer-action="send"]');
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
      if (event.type === 'click') { if (!event.composedPath().includes(button)) return; }
      else {
        const key = event as KeyboardEvent;
        if (key.key !== 'Enter' || key.isComposing || key.repeat || key.ctrlKey || key.altKey || key.metaKey
          || key.shiftKey === (props.vibeEnterSends ?? true) || !event.composedPath().some(node => (node as Element).matches?.('.cm-content'))) return;
      }
      const editorBody = editor.shadowRoot?.querySelector<HTMLElement>('.cm-content[contenteditable="true"]');
      const text = editorBody?.innerText?.trim();
      if (text && typeof editor.onSend === 'function') {
        const { sessionId, generation } = props;
        bindOperatorSend(editor, text, generation, submission => {
          void delegateDirectRequest(sessionId, generation, text, submission).catch(() => { /* No grant: the lifecycle stays closed. */ });
        }, event);
      }
    };
    shell.addEventListener('keydown', submit, true);
    shell.addEventListener('click', submit, true);
    return () => { shell.removeEventListener('keydown', submit, true); shell.removeEventListener('click', submit, true); };
  });
  let stopStyling: (() => void) | undefined;
  let brandingObserver: MutationObserver | undefined;
  let stopBootstrapWatch: (() => void) | undefined;
  let updateBootstrapWatch: (() => void) | undefined;
  createEffect(() => props.startupQuestion, () => updateBootstrapWatch?.());
  const cancel = () => {
    observer?.disconnect(); brandingObserver?.disconnect(); clearTimeout(timer); clearInterval(transcriptPoll);
    stopStyling?.(); stopStyling = undefined;
    setLabelShell(null);
    stopHistorySignal?.(); stopHistorySignal = undefined;
    stopConnectionWatch?.(); stopConnectionWatch = undefined;
    stopBootstrapWatch?.(); stopBootstrapWatch = undefined;
    compactWatch?.dispose();
    compactWatch = undefined;
  };
  let compactHeight: number | undefined;
  let expansionTimer: ReturnType<typeof setTimeout> | undefined;
  let todoNeedsSpace = false;
  const compact = (doc: Document | undefined, height?: number, animate = false) => {
    if (height === compactHeight) return;
    clearTimeout(expansionTimer);
    props.onPanelSize?.(height === undefined ? (animate ? { expanding: true } : undefined) : { compactHeight: height });
    compactHeight = height;
    doc?.documentElement.toggleAttribute('data-codeflare-chat-compact', height !== undefined);
    if (animate) expansionTimer = setTimeout(() => props.onPanelSize?.(), 300);
  };

  onSettled(() => () => {
    cancel();
    clearTimeout(expansionTimer);
    props.onPanelSize?.();
    props.onStartupReady?.(false);
  });

  let firstDocument: Document | undefined;
  const [feedbackDocument, setFeedbackDocument] = createSignal<Document>();
  createEffect(feedbackDocument, doc => {
    if (!doc) return;
    // A same-origin iframe is a separate event tree. Only its current,
    // validated document can claim focus for this MultiView member.
    const activate = () => {
      if (loadedFrame?.contentDocument === doc && loadedFrame.isConnected) props.onActivate?.();
    };
    doc.addEventListener('pointerdown', activate, true);
    doc.addEventListener('focusin', activate, true);
    // Tapping an already focused editor can reopen the keyboard without a
    // new focus or resize event. Input also covers keyboard height changes.
    const refit = (event: Event) => {
      if (loadedFrame?.contentDocument !== doc) return;
      const path = event.composedPath() as Element[];
      if (path.some(node => node.matches?.('.cm-content[contenteditable="true"]'))) {
        props.onComposerViewport(event.type !== 'focusout');
      } else if (props.keyboardOpen && (event.type === 'focusout' || (event.type === 'click'
        && path.some(node => node.hasAttribute?.('data-composer-action'))))) {
        props.onComposerViewport();
      }
    };
    const events = ['focusin', 'focusout', 'click', 'input'];
    for (const type of events) doc.addEventListener(type, refit, true);
    return () => {
      doc.removeEventListener('pointerdown', activate, true);
      doc.removeEventListener('focusin', activate, true);
      for (const type of events) doc.removeEventListener(type, refit, true);
    };
  });
  createEffect(() => [feedbackDocument(), props.conversationAction] as const, ([doc, action]) => {
    if (!doc) return;
    if (action) doc.documentElement.setAttribute('data-codeflare-conversation-change', action);
    else doc.documentElement.removeAttribute('data-codeflare-conversation-change');
  });
  createEffect(feedbackDocument, doc => {
    if (!doc) return;
    const receive = (event: Event) => {
      const { action, phase } = (event as CustomEvent).detail ?? {};
      if ((action === 'new' || action === 'select') && (phase === 'start' || phase === 'accepted' || phase === 'rejected' || phase === 'unchanged')) {
        props.onConversationChange?.(action, phase);
      }
    };
    doc.addEventListener('codeflare-conversation-change', receive);
    return () => doc.removeEventListener('codeflare-conversation-change', receive);
  });
  let loadedFrame: HTMLIFrameElement | undefined;
  // Navigation and module evaluation can stall before load. Once stock mounts,
  // leave the longer transcript deadline in charge, even on a slow resume.
  let shellFrame!: HTMLIFrameElement;
  const shellIdleMs = 4000;
  let shellRemaining = shellIdleMs;
  let shellHandled = false;
  let progressDoc: Document | undefined;
  let lastResponse = 0;
  // Read only at lifecycle boundaries and deadlines. A response first seen
  // on resume spent no foreground time during the pause.
  const creditProgress = (resuming: boolean) => {
    const doc = shellFrame.contentDocument;
    const clock = doc?.defaultView?.performance;
    if (!doc || doc.URL !== shellFrame.src || typeof clock?.getEntriesByType !== 'function') return;
    if (doc !== progressDoc) {
      progressDoc = doc;
      lastResponse = 0;
    }
    const navigation = clock.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    let progress = navigation?.responseEnd ?? 0;
    for (const resource of clock.getEntriesByType('resource') as PerformanceResourceTiming[]) {
      if (resource.initiatorType === 'script' || resource.initiatorType === 'link') {
        progress = Math.max(progress, resource.responseEnd);
      }
    }
    if (progress <= lastResponse) return;
    lastResponse = progress;
    const age = resuming ? 0 : Math.max(0, clock.now() - progress);
    shellRemaining = Math.max(shellRemaining, Math.ceil(shellIdleMs - age));
  };
  let countedLoad = false;
  const [shellLoaded, setShellLoaded] = createSignal(false);
  const watchShell = createMemo(() => props.watchShell && !props.startupQuestion);
  createEffect(() => [shellLoaded(), watchShell()] as const, ([loaded, watch]) => {
    if (loaded && !countedLoad) {
      countedLoad = true;
      shellRemaining = shellIdleMs;
    }
    if (!watch || shellHandled) return;
    creditProgress(true);
    let started = Date.now();
    let deadline: ReturnType<typeof setTimeout>;
    const checkShell = () => {
      if (!shellFrame.isConnected || document.hidden || !props.watchShell || props.startupQuestion) return;
      const doc = shellFrame.contentDocument;
      if (doc?.querySelector('pi-web-app')?.shadowRoot) return;
      if (loadedFrame && !doc?.documentElement.hasAttribute('data-pi-web-loading')) return;
      shellRemaining = 0;
      creditProgress(false);
      if (shellRemaining > 0) {
        started = Date.now();
        deadline = setTimeout(checkShell, shellRemaining);
        return;
      }
      shellHandled = true;
      props.onShellTimeout();
    };
    deadline = setTimeout(checkShell, shellRemaining);
    return () => {
      clearTimeout(deadline);
      if (shellHandled || !shellFrame.isConnected) return;
      shellRemaining = Math.max(0, shellRemaining - (Date.now() - started));
      creditProgress(false);
    };
  });
  // Retire Todo on authority changes, not on equal block flags from fresh status snapshots.
  const workflowBlocked = createMemo(() => props.workflowBlocked);
  createEffect(feedbackDocument, doc => {
    const frame = loadedFrame;
    if (!doc || frame?.contentDocument !== doc) return;
    const fit = (event: Event) => {
      const open = (event as CustomEvent<{ open?: unknown }>).detail?.open;
      if (typeof open === 'boolean' && frame.isConnected && frame.contentDocument === doc) {
        frame.toggleAttribute('data-codeflare-todo-open', open);
      }
    };
    doc.addEventListener('codeflare-todo-fit', fit);
    return () => {
      doc.removeEventListener('codeflare-todo-fit', fit);
      frame.removeAttribute('data-codeflare-todo-open');
    };
  });
  createEffect(() => [feedbackDocument(), props.workflowState, workflowBlocked()] as const, ([doc, state, blocked]) => {
    if (!doc || loadedFrame?.contentDocument !== doc) return;
    const root = doc.documentElement;
    const clear = () => {
      root.removeAttribute('data-codeflare-agents');
      root.removeAttribute('data-codeflare-todo-state');
      root.removeAttribute('data-codeflare-validator-state');
      root.removeAttribute('data-codeflare-loop-state');
      root.removeAttribute('data-codeflare-goal-state');
      root.removeAttribute('data-codeflare-workflow-blocked');
    };
    if (state) {
      if (state.agents && !blocked) root.setAttribute('data-codeflare-agents', state.agents);
      root.setAttribute('data-codeflare-todo-state', state.todo);
      root.dataset.codeflareValidatorState = state.validator;
      root.setAttribute('data-codeflare-loop-state', state.loop);
      root.setAttribute('data-codeflare-goal-state', state.goal);
    } else clear();
    root.toggleAttribute('data-codeflare-workflow-blocked', blocked);
    return clear;
  });
  createEffect(() => [feedbackDocument(), workflowBlocked()] as const, ([doc, blocked]) => {
    const frame = loadedFrame;
    if (!doc || frame?.contentDocument !== doc) return;
    let pending: string | undefined;
    const request = (event: Event) => {
      if (blocked || loadedFrame?.contentDocument !== doc) return;
      const { requestId, allowReconnect } = (event as CustomEvent<{ requestId?: unknown; allowReconnect?: unknown }>).detail ?? {};
      if (typeof requestId !== 'string' || !todoRequestId.test(requestId)) return;
      if (event.type === 'codeflare-todo-open') {
        pending = requestId;
        props.onTodoIntent(props.src, frame, doc, 'todo-open', requestId, allowReconnect === true);
      } else if (pending === requestId) {
        pending = undefined;
        props.onTodoIntent(props.src, frame, doc, 'todo-close', requestId);
      }
    };
    const fit = (event: Event) => {
      if (loadedFrame?.contentDocument !== doc) return;
      const expanded = (event as CustomEvent<{ expanded?: unknown }>).detail?.expanded;
      if (expanded === false || expanded === true && !blocked && pending) {
        todoNeedsSpace = expanded;
        compactWatch?.sample();
      }
    };
    doc.addEventListener('codeflare-todo-fit', fit);
    doc.addEventListener('codeflare-todo-open', request);
    doc.addEventListener('codeflare-todo-close', request);
    return () => {
      doc.removeEventListener('codeflare-todo-open', request);
      doc.removeEventListener('codeflare-todo-fit', fit);
      if (todoNeedsSpace) { todoNeedsSpace = false; compactWatch?.sample(); }
      doc.removeEventListener('codeflare-todo-close', request);
      if (pending) {
        props.onTodoIntent(props.src, frame, doc, 'todo-close', pending);
        doc.dispatchEvent(new CustomEvent('codeflare-todo-invalidated', { detail: { requestId: pending, revoked: true } }));
      }
    };
  });
  // Host publishes the attachment only after binding a new or restored transcript.
  // Start the writer alongside navigation, not from a later document load or
  // visibility change. The status response is never a readiness signal.
  // Resolve the lazy JSX prop in an owned computation, not inside onSettled.
  const startupBudget = createMemo(() => props.startupBudget);
  onSettled(() => {
    const budget = startupBudget();
    if (!budget || budget.attempts || budget.startupRequested || !watchShell()
      || document.hidden || !shellFrame.isConnected || shellFrame.src !== props.src) return;
    const source = new URL(props.src);
    const query = source.searchParams;
    const id = query.get('session');
    if (source.hash || !id || !/^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/.test(id)
      || query.get('view') !== 'chat' || !query.get('project') || !query.get('workspace')
      || (query.get('cfWorkflow') ?? '2') !== '2'
      || [...query.keys()].some(key => !['project', 'workspace', 'session', 'view', 'cfWorkflow'].includes(key)
        || query.getAll(key).length !== 1)) return;
    budget.startupRequested = true;
    const status = new URL(`api/machines/local/sessions/${id}/status`, source);
    status.searchParams.set('cwd', '/home/user/workspace');
    void fetch(status.href, { cache: 'no-store', redirect: 'error', mode: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' }, signal: AbortSignal.timeout(15_000) })
      .catch(() => { /* The stock snapshot still opens the session on failure. */ });
  });
  // A slow subresource can keep load pending after the stock loader clears.
  // Hand the same deadline to the style check, never a new hold on late load.
  let earlyCover: { doc: Document; until: number } | undefined;
  const applyChatBranding = (doc: Document) => {
    const shell = document.documentElement;
    if (shell.dataset.brandFont) doc.documentElement.dataset.brandFont = shell.dataset.brandFont;
    else delete doc.documentElement.dataset.brandFont;
    doc.documentElement.style.setProperty('--codeflare-ui-scale', String(readUiScale() / 100));
    doc.documentElement.style.setProperty('--codeflare-prompt-focus', getComputedStyle(shell).getPropertyValue('--color-accent').trim());
  };
  onSettled(() => {
    const cleared = () => {
      const doc = shellFrame.contentDocument;
      if (loadedFrame || earlyCover || !doc || doc.URL !== shellFrame.src
        || doc.documentElement.hasAttribute('data-pi-web-loading')) return;
      applyChatBranding(doc);
      earlyCover = { doc, until: performance.now() + CHAT_STYLE_BUDGET_MS };
      const deadline = setTimeout(() => {
        if (shellFrame.contentDocument === doc) setStyling(false);
      }, CHAT_STYLE_BUDGET_MS);
      stopStyling = () => clearTimeout(deadline);
    };
    shellFrame.addEventListener('codeflare-loader-cleared', cleared);
    return () => shellFrame.removeEventListener('codeflare-loader-cleared', cleared);
  });
  const loaded = (frame: HTMLIFrameElement) => {
    cancel();
    props.onStartupReady?.(false);
    clearTimeout(expansionTimer);
    compact(feedbackDocument());
    props.onPanelSize?.();
    const doc = frame.contentDocument;
    loadedFrame = frame;
    setFeedbackDocument(undefined);
    const source = new URL(props.src);
    const documentUrl = doc && new URL(doc.URL);
    const app = doc?.querySelector<StockApp>('pi-web-app');
    if (!doc || documentUrl?.origin !== source.origin || documentUrl.pathname !== source.pathname || !app) {
      setStyling(false);
      props.onStartupFailure?.('navigation');
      return;
    }
    setShellLoaded(true);
    setFeedbackDocument(doc);
    firstDocument ??= doc;
    const shell = document.documentElement;
    const updateChatBranding = () => {
      if (frame.contentDocument !== doc) return;
      applyChatBranding(doc);
    };
    updateChatBranding();
    brandingObserver = new MutationObserver(updateChatBranding);
    brandingObserver.observe(shell, { attributes: true, attributeFilter: ['style', 'data-brand-font', 'data-brand-scale'] });
    props.onStartupFailure?.(false);
    if (props.onPanelSize) {
      compactWatch = watchCompactHistory(frame, doc, app, {
        keyboardInset: () => props.keyboardInset,
        todoNeedsSpace: () => todoNeedsSpace,
        compact: (height, animate) => compact(doc, height, animate),
      });
    }
    if (!props.onStartupReady) { setStyling(false); return; }
    // Publish a handle to this document; only the startup Open gesture calls it.
    const focusPrompt = () => focusStockStartupPrompt(frame, doc, props.src);
    const root = doc.documentElement;
    const reportsTranscriptReadiness = root.hasAttribute('data-codeflare-transcript-readiness');
    const expectedSession = new URL(props.src).searchParams.get('session');
    const bootstrapPending = () => {
      if (root.hasAttribute('data-pi-web-loading')) return true;
      if (!reportsTranscriptReadiness) return false;
      const chat = app.shadowRoot?.querySelector<StockHistory>('main.chat-view > conversation-layout > chat-view');
      return !expectedSession || chat?.sessionId !== expectedSession || chat.historyReady !== true;
    };
    // The pinned client marks a verified transcript `checked` only on an
    // open conversation socket. Neither iframe load nor _attention proves this.
    let readyForPresence = false;
    const connection: ChatController = {
      hostUpdated() {
        if (frame.contentDocument !== doc || !frame.isConnected) return;
        const state = app.state;
        props.onConnectionChange?.(readyForPresence && !!expectedSession && state?.selectedSession?.id === expectedSession
          && state.conversationSync === 'checked');
      },
      hostDisconnected() { props.onConnectionChange?.(false); },
    };
    if (bootstrapPending()) {
      // Stock can mount before it is usable. Charge only foreground time
      // outside a Host-confirmed native startup question.
      let remaining = 30_000;
      let started: number | undefined;
      let bootstrapTimer: ReturnType<typeof setTimeout> | undefined;
      const update = () => {
        clearTimeout(bootstrapTimer);
        const now = Date.now();
        if (started !== undefined) remaining -= now - started;
        started = undefined;
        if (document.hidden || props.startupQuestion) return;
        started = now;
        bootstrapTimer = setTimeout(() => {
          started = undefined;
          if (!document.hidden && !props.startupQuestion && frame.isConnected && frame.contentDocument === doc
            && bootstrapPending()) {
            remaining = 0;
            clearInterval(transcriptPoll);
            props.onStartupFailure?.('bootstrap');
          }
        }, Math.max(0, remaining));
      };
      stopBootstrapWatch = () => {
        clearTimeout(bootstrapTimer);
        document.removeEventListener('visibilitychange', update);
        updateBootstrapWatch = undefined;
      };
      updateBootstrapWatch = update;
      document.addEventListener('visibilitychange', update);
      update();
    }
    const styleBudget = earlyCover?.doc === doc ? earlyCover.until - performance.now() : CHAT_STYLE_BUDGET_MS;
    earlyCover = undefined;
    let styled = !reportsTranscriptReadiness || !doc.fonts || !doc.defaultView || styleBudget <= 0;
    setStyling(!styled);
    let transcriptReady = false;
    let observedShell: ShadowRoot | null = null;
    const check = () => {
      clearTimeout(timer);
      if (!frame.isConnected || frame.contentDocument !== doc) return;
      if (reportsTranscriptReadiness) {
        const shell = app.shadowRoot;
        if (shell !== observedShell) {
          observer?.disconnect();
          observer?.observe(root, { attributes: true, attributeFilter: ['data-pi-web-loading'] });
          if (shell) observer?.observe(shell, { subtree: true, childList: true });
          observedShell = shell;
        }
      }
      // The app may upgrade after load. Subscribe once per stock document.
      if (props.onConnectionChange && !stopConnectionWatch && app.addController && app.removeController) {
        app.addController(connection);
        stopConnectionWatch = () => {
          app.removeController?.(connection);
          connection.hostDisconnected();
        };
      }
      readyForPresence = !bootstrapPending();
      // Start the bounded style wait at loader clearance, not at mount,
      // even if history is still pending.
      if (!styled && !stopStyling && !root.hasAttribute('data-pi-web-loading')) {
        stopStyling = waitForChatStyles(doc, () => readyForPresence, () => {
          styled = true;
          setStyling(false);
          check(); // The presentation deadline never grants transcript readiness.
        }, styleBudget);
      }
      // Do not spend the hint interval under the loader or before the selected
      // transcript and its styles are ready. Open can still be gated outside.
      setLabelShell(readyForPresence && styled ? app.shadowRoot : null);
      if (stopConnectionWatch) connection.hostUpdated();
      if (!readyForPresence) {
        if (!reportsTranscriptReadiness || transcriptReady) props.onStartupReady?.(false);
        transcriptReady = false;
      } else {
        stopBootstrapWatch?.();
        stopBootstrapWatch = undefined;
        props.onStartupFailure?.(false);
        if (reportsTranscriptReadiness) {
          clearInterval(transcriptPoll);
          if (!styled) return;
          if (!transcriptReady) {
            // Size the confirmed-empty frame before the parent can enable Open.
            // This also catches a chat-view that mounted after layout sampling ended.
            compactWatch?.sample();
            props.onStartupReady?.(true, doc === firstDocument ? focusPrompt : undefined);
          }
          transcriptReady = true;
          return;
        }
        // Older images don't expose a versioned transcript readiness signal.
        timer = setTimeout(() => {
          if (frame.isConnected && frame.contentDocument === doc && !root.hasAttribute('data-pi-web-loading')) {
            compactWatch?.sample();
            setLabelShell(app.shadowRoot);
            if (doc === firstDocument && app.shadowRoot) {
              props.onStartupReady?.(true, focusPrompt);
            } else props.onStartupReady?.(true);
          }
        }, 5000);
      }
    };
    if (reportsTranscriptReadiness) {
      doc.addEventListener('codeflare-transcript-readiness', check);
      stopHistorySignal = () => doc.removeEventListener('codeflare-transcript-readiness', check);
    }
    observer = new MutationObserver(check);
    observer.observe(root, { attributes: true, attributeFilter: ['data-pi-web-loading'] });
    // The stock chat-view can mount inside a shadow root after the iframe load.
    // Sample only during this bounded, document-scoped bootstrap.
    if (reportsTranscriptReadiness && bootstrapPending()) transcriptPoll = setInterval(check, 100);
    check();
  };
  return <>
    <iframe ref={shellFrame} class="pi-web-chat__frame" title="Pi Chat" src={props.src}
      style={{ visibility: styling() && !props.startupQuestion && !props.showFailure ? 'hidden' : undefined }}
      onLoad={event => loaded(event.currentTarget)} />
    <Show when={!workflowBlocked() && !props.conversationAction && !props.startupQuestion && !props.showFailure && labelShell()} keyed>
      {shell => <VibeButtonLabels frame={loadedFrame!} shell={shell} keyboardOpen={props.keyboardOpen} />}
    </Show>
  </>;
}

export function watchCompactHistory(frame: HTMLIFrameElement, doc: Document, app: StockApp, options: {
  keyboardInset: () => number;
  todoNeedsSpace: () => boolean;
  compact: (height?: number, animate?: boolean) => void;
}) {
  const { keyboardInset, todoNeedsSpace, compact } = options;
  // The embedded client signals history readiness even when the empty
  // transcript has no DOM changes. Brief sampling also covers older frames.
  let checkedChat: StockHistory | null | undefined;
  let observedRoots: ShadowRoot[] = [];
  let measuredCompactHeight: number | undefined;
  let observedControls: HTMLElement[] = [];
  const controls = (chat: StockHistory | null) => Array.from(chat?.parentElement?.children ?? [])
    .filter((part): part is HTMLElement => part instanceof (doc.defaultView?.HTMLElement ?? HTMLElement)
      && (part.slot === 'composer' || part.slot === 'status'));
  let complete = false;
  let disposed = false;
  let checks = 0;
  let sampling: ReturnType<typeof setInterval> | undefined;
  const dom = new MutationObserver(() => sample());
  const layout = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => sample());
  const stopSampling = () => { clearInterval(sampling); sampling = undefined; };
  const sample = () => {
    if (disposed || complete || !frame.isConnected || frame.contentDocument !== doc) return;
    const chat = app.shadowRoot?.querySelector<StockHistory>('main.chat-view > conversation-layout > chat-view') ?? null;
    const parts = controls(chat);
    // The autocomplete and notification hosts stay mounted when empty.
    // Their rendered content changes behind separate stock shadow roots.
    const editor = parts.find(part => part.slot === 'composer')?.querySelector('prompt-editor')?.shadowRoot;
    const suggestions = editor?.querySelector('autocomplete-menu')?.shadowRoot;
    const notifications = app.shadowRoot?.querySelector('main.chat-view > notification-area')?.shadowRoot;
    const roots = [chat?.shadowRoot, editor, suggestions, notifications].filter((root): root is ShadowRoot => !!root);
    if (chat !== checkedChat || roots.length !== observedRoots.length || roots.some((root, i) => root !== observedRoots[i])) {
      if (chat !== checkedChat) measuredCompactHeight = undefined;
      dom.disconnect();
      dom.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-pi-web-loading'] });
      if (app.shadowRoot) dom.observe(app.shadowRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      for (const root of roots) {
        dom.observe(root, { subtree: true, childList: true, ...(root === notifications && { attributeFilter: ['class'] }) });
      }
      checkedChat = chat;
      observedRoots = roots;
    }
    // Stock can add the composer/status slots after mounting chat-view.
    // Watch their layout even if the transcript element never changes.
    if (layout) {
      for (const prior of observedControls) if (!parts.includes(prior)) layout.unobserve(prior);
      for (const part of parts) if (!observedControls.includes(part)) layout.observe(part);
      observedControls = parts;
    }
    if (doc.documentElement.hasAttribute('data-pi-web-loading') || !chat?.historyReady
      || !Array.isArray(chat.messages) || typeof chat.messageTotal !== 'number') {
      compact();
      return;
    }
    stopSampling();
    const visibleMessage = (message: unknown) => !message || typeof message !== 'object'
      || !('role' in message) || message.role !== 'system';
    if (chat.messageTotal > chat.messages.length || chat.messages.some(visibleMessage)) complete = true;
    // Stock mounts these hosts only while their pickers are requested. The
    // native dialog opens later in a nested shadow root this watcher cannot see.
    const picker = app.shadowRoot?.querySelector(
      'main.chat-view > :is(model-picker, command-picker), auth-dialog',
    );
    if (complete || picker || todoNeedsSpace() || app.isRenderedModalOpen?.() || chat.pendingDialogs?.length || chat.closedDialogs?.length
      || suggestions?.querySelector('[data-ui-context="completions"]') || notifications?.querySelector('.notification-tray:not(.collapsed)')) {
      compact(undefined, complete);
      if (complete) dispose();
      return;
    }
    // Keep the stock Files and Sessions panes usable before the first message.
    if (app.shadowRoot?.querySelector(
      '.shell:not(.two-column-layout) > workspace-panel, ' +
      '.shell:not(.navigation-panel-collapsed) > #navigation-panel > app-navigation-panel',
    )) {
      compact();
      return;
    }
    // A parked/hidden iframe has no reliable measurements. Keep its known
    // empty layout until visibility or ResizeObserver supplies real geometry.
    if (measuredCompactHeight !== undefined && document.hidden) return;
    const { height: frameHeight, width: frameWidth } = frame.getBoundingClientRect();
    // A visible phone can temporarily have zero height until we add the
    // keyboard inset to its cap. Only a parked frame loses both dimensions.
    if (!frameHeight && !frameWidth && measuredCompactHeight !== undefined) return;
    const historyHeight = chat.getBoundingClientRect().height;
    const composerHeight = parts.find(part => part.slot === 'composer')?.offsetHeight ?? 0;
    const status = parts.find(part => part.slot === 'status');
    const statusHeight = status?.offsetHeight ?? 0;
    // At a narrower breakpoint the stock tab row can grow while the empty
    // history is already at zero. Include any footer overflow in the cap.
    const { borderTopWidth, borderBottomWidth } = getComputedStyle(frame);
    const borderHeight = (parseFloat(borderTopWidth) || 0) + (parseFloat(borderBottomWidth) || 0);
    const footerBottom = status?.getBoundingClientRect().bottom ?? 0;
    const remaining = Math.max(frameHeight, footerBottom + borderHeight) - historyHeight;
    // Add the keyboard margin back to the outer cap. Keep the previous
    // measurement only while the keyboard leaves too little room to remeasure.
    const inset = keyboardInset();
    const height = inset > 0 && historyHeight === 0 && measuredCompactHeight !== undefined && frameHeight < measuredCompactHeight
      ? measuredCompactHeight : remaining;
    measuredCompactHeight = composerHeight > 0 && statusHeight > 0 && height >= composerHeight + statusHeight
      ? height : undefined;
    compact(measuredCompactHeight === undefined ? undefined : Math.ceil(measuredCompactHeight + inset));
  };
  layout?.observe(frame);
  // Native modal focus changes can happen entirely inside stock shadow roots.
  const modalFocusChanged = () => queueMicrotask(sample);
  doc.addEventListener('codeflare-transcript-readiness', sample);
  doc.addEventListener('focusin', modalFocusChanged);
  doc.addEventListener('focusout', modalFocusChanged);
  const resampleVisible = () => { if (!document.hidden) sample(); };
  document.addEventListener('visibilitychange', resampleVisible);
  const dispose = () => {
    disposed = true;
    document.removeEventListener('visibilitychange', resampleVisible);
    stopSampling();
    dom.disconnect();
    layout?.disconnect();
    doc.removeEventListener('codeflare-transcript-readiness', sample);
    doc.removeEventListener('focusin', modalFocusChanged);
    doc.removeEventListener('focusout', modalFocusChanged);
  };
  sampling = setInterval(() => {
    sample();
    if (++checks >= 50) stopSampling();
  }, 200);
  sample();
  return { sample, dispose };
}

// A retained Chat keeps its frame and draft while the terminal owns the
// keyboard. Refit on selection even if the viewport sent no resize event.
export function watchChatViewport(section: HTMLElement, apply: (inner: number, outer: number) => void) {
  const workspace = section.closest('.layout-workspace');
  const viewport = window.visualViewport;
  const keyboard = getVirtualKeyboard();
  let composerFocused = false;
  let fitTablet = false;
  // External mice and trackpads can become the primary pointer on tablets.
  const media = window.matchMedia?.('(width > 640px) and (any-pointer: coarse)');
  // The fixed workspace can still extend below the keyboard when the browser
  // reports a smaller document viewport. Fit the box that actually owns Chat.
  const fitViewport = () => {
    // Some mobile browsers briefly report zero height or a rounded unit scale.
    if (!viewport || !(viewport.height > 0)) return;
    const layoutBottom = workspace?.getBoundingClientRect().bottom;
    const bottom = layoutBottom && layoutBottom > 0 ? layoutBottom : document.documentElement.clientHeight || window.innerHeight;
    // Zoom by itself changes the CSS height. A focused editor with a real
    // loss of visible height still needs clearance at a non-unit scale.
    const fitted = Math.abs(viewport.scale - 1) < 0.001
      || (composerFocused && viewport.height * viewport.scale < bottom - 1);
    const visibleEdge = fitted ? viewport.offsetTop + viewport.height : bottom;
    // Overlay keyboards can report geometry without a viewport resize.
    // Intersect edges rather than charging the same obstruction twice.
    const rect = keyboard?.boundingRect;
    const edge = rect && rect.height > 0 ? Math.min(visibleEdge, rect.top) : visibleEdge;
    // A rounded layout height and fractional visual viewport can differ even
    // with the keyboard closed. Any positive inset otherwise docks empty Chat.
    const inset = bottom - edge > 1 ? bottom - edge : 0;
    if (fitTablet && media?.matches) apply(0, inset);
    else apply(inset, 0);
  };
  let refit: number | undefined;
  let afterKeyboard: ReturnType<typeof setTimeout> | undefined;
  const scheduleSettledFit = () => {
    clearTimeout(afterKeyboard);
    afterKeyboard = setTimeout(fitViewport, 400);
  };
  // Android Back can retract the keyboard without blurring the editor. Its
  // last geometry event can precede the final height, just as on Send.
  const geometryChanged = () => {
    fitViewport();
    scheduleSettledFit();
  };
  keyboard?.addEventListener?.('geometrychange', geometryChanged);
  media?.addEventListener?.('change', fitViewport);
  const workspaceResize = workspace && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fitViewport) : undefined;
  if (workspace) workspaceResize?.observe(workspace);
  // The returned viewport can settle one frame after visibility without a resize.
  const fitOnVisibilityReturn = () => {
    if (refit !== undefined) cancelAnimationFrame(refit);
    if (document.visibilityState !== 'visible') return;
    fitViewport();
    refit = requestAnimationFrame(fitViewport);
  };
  const fitOnPageRestore = (event: PageTransitionEvent) => { if (event.persisted) fitOnVisibilityReturn(); };
  viewport?.addEventListener('resize', geometryChanged);
  viewport?.addEventListener('scroll', geometryChanged);
  window.addEventListener('resize', geometryChanged);
  document.addEventListener('visibilitychange', fitOnVisibilityReturn);
  window.addEventListener('pageshow', fitOnPageRestore);
  return {
    settle(focused?: boolean) {
      if (focused !== undefined) composerFocused = focused;
      // The last visualViewport resize can precede the settled height.
      // Sample at paint and once after the transition, never assume a zero inset:
      // a hardware action, queue or immediate refocus may keep the IME open.
      if (refit !== undefined) cancelAnimationFrame(refit);
      refit = requestAnimationFrame(fitViewport);
      scheduleSettledFit();
    },
    select(selected: boolean | undefined) {
      if (selected !== false) disableVirtualKeyboardOverlay();
      fitTablet = !!selected;
      fitViewport();
    },
    dispose() {
      if (refit !== undefined) cancelAnimationFrame(refit);
      clearTimeout(afterKeyboard);
      workspaceResize?.disconnect();
      keyboard?.removeEventListener?.('geometrychange', geometryChanged);
      media?.removeEventListener?.('change', fitViewport);
      viewport?.removeEventListener('resize', geometryChanged);
      viewport?.removeEventListener('scroll', geometryChanged);
      window.removeEventListener('resize', geometryChanged);
      document.removeEventListener('visibilitychange', fitOnVisibilityReturn);
      window.removeEventListener('pageshow', fitOnPageRestore);
    },
  };
}

export default function PiWebChat(props: PiWebChatProps) {
  const [innerKeyboardInset, setInnerKeyboardInset] = createSignal(0);
  const [keyboardOpen, setKeyboardOpen] = createSignal(false);
  const [frameRevision, setFrameRevision] = createSignal(0);
  const localRetryBudgets = new Map<string, ChatAttachmentBudget>();
  const [foreground, setForeground] = createSignal(!document.hidden);
  const syncVisibility = () => setForeground(!document.hidden);
  onSettled(() => {
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  });
  let viewport: ReturnType<typeof watchChatViewport> | undefined;
  onSettled(() => {
    viewport = watchChatViewport(chatSection!, (inner, outer) => {
      setInnerKeyboardInset(inner);
      setKeyboardOpen(inner + outer > 0);
      untrack(() => props.onKeyboardInset?.(outer));
    });
    viewport.select(props.fitTabletKeyboard);
    return viewport.dispose;
  });
  createEffect(() => props.fitTabletKeyboard, selected => viewport?.select(selected), { defer: true });

  const frameUrl = createMemo(() => {
    const { surface, target, phase, chatUrl } = props.status;
    if (!chatUrl || (surface !== 'chat' && !(phase === 'opening' && target === 'chat'))) return undefined;
    try {
      const url = new URL(chatUrl, window.location.origin);
      const prefix = `${piWebPrefix(props.sessionId)}g/${props.generation}/`;
      if (url.origin !== window.location.origin || !url.pathname.startsWith(prefix)
        || !/^a\/[a-f0-9-]{36}\/$/.test(url.pathname.slice(prefix.length))
        || url.username || url.password) return undefined;
      return url.href;
    } catch {
      return undefined;
    }
  });

  const attentionSource = createMemo(() => {
    const { phase, surface } = props.status;
    return surface === 'chat' && ['active', 'complete', 'cancelled', 'failed', 'waiting', 'stopping'].includes(phase)
      ? frameUrl() : undefined;
  });
  const [workflowSnapshot, setWorkflowSnapshot] = createSignal<{ source: string; state: WorkflowState }>();
  let chatSection: HTMLElement | undefined;
  let todoIntent: ((frame: HTMLIFrameElement, doc: Document, type: 'todo-open' | 'todo-close', requestId: string, allowReconnect?: boolean) => void) | undefined;
  let recoverAttention: (() => void) | undefined;
  createEffect(() => props.recoveryEnabled, () => recoverAttention?.(), { defer: true });
  createEffect(attentionSource, source => {
    if (!source) return;
    const url = new URL('_attention', source);
    // Older Hosts require a query-free upgrade. Negotiate per attachment.
    const versions = new URL(source).searchParams.getAll('cfWorkflow');
    const withValidation = versions.length === 1 && versions[0] === '2';
    if (withValidation) url.search = '?cfWorkflow=2';
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket | undefined;
    // Protocol checks must see the latest accepted packet, not the last rendered snapshot.
    let validationAvailable = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let startup: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    type TodoRead = { frame: HTMLIFrameElement; doc: Document; requestId: string };
    let todo: TodoRead | undefined;
    let todoDeadline: ReturnType<typeof setTimeout> | undefined;
    const currentDocument = ({ frame, doc }: TodoRead) => frame.isConnected && frame.contentDocument === doc;
    function revokeTodo(reconnecting = false) {
      clearTimeout(todoDeadline);
      const revoked = todo;
      todo = undefined;
      revoked?.doc.dispatchEvent(new CustomEvent('codeflare-todo-invalidated', {
        detail: { requestId: revoked.requestId, revoked: true, ...(reconnecting && { reconnecting }) },
      }));
    }
    const unavailable = ({ doc, requestId }: TodoRead, exhausted = false) =>
      doc.dispatchEvent(new CustomEvent('codeflare-todo-list', {
        detail: { requestId, revision: null, tasks: null, ...(exhausted && { exhausted }) },
      }));
    todoIntent = (frame, doc, type, requestId, allowReconnect) => {
      if (type === 'todo-close') {
        if (todo?.doc !== doc || todo.requestId !== requestId) return;
        clearTimeout(todoDeadline);
        todo = undefined;
      } else {
        clearTimeout(todoDeadline);
        const read = { frame, doc, requestId };
        if (socket?.readyState !== WebSocket.OPEN) {
          todo = undefined;
          unavailable(read);
          return;
        }
        todo = read;
        todoDeadline = setTimeout(() => {
          if (todo !== read || !currentDocument(read)) return;
          if (!allowReconnect) {
            todo = undefined;
            validationAvailable = false;
            unavailable(read, true);
            setWorkflowSnapshot(undefined);
            if (socket?.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ type: 'todo-close', requestId, refreshWorkflow: true }));
            }
            return;
          }
          // Retire the dead read and its connection's state. The popup may
          // observe the current branch anew once a fresh snapshot arrives.
          reconnect(true);
        }, todoReplyTimeoutMs);
      }
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type, requestId }));
    };
    let attempts = 0;
    const reconnect = (retryingTodo = false) => {
      clearTimeout(retry);
      clearTimeout(startup);
      const stale = socket;
      socket = undefined; // Fence messages and even synchronous close delivery before retiring the transport.
      validationAvailable = false;
      revokeTodo(retryingTodo);
      setWorkflowSnapshot(undefined);
      stale?.close();
      attempts = 0;
      connect();
    };
    const active = () => document.visibilityState === 'visible' && document.hasFocus() && !!chatSection
      && !chatSection.closest('[inert]') && chatSection.getClientRects().length > 0
      && getComputedStyle(chatSection).visibility === 'visible';
    const scheduleRetry = () => {
      retry = setTimeout(connect, Math.max(3_000, reconnectBackoffMs(attempts)));
    };
    const connect = () => {
      if (disposed || (attempts >= 3 && (document.visibilityState !== 'visible' || props.recoveryEnabled === false))) return;
      attempts++;
      clearTimeout(startup);
      try { socket = new WebSocket(url); }
      catch { scheduleRetry(); return; }
      const client = socket;
      validationAvailable = false;
      const cancelled = new Set<string>();
      const send = (payload: object) => {
        if (!disposed && client === socket && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
      };
      const disposition = (eventId: string) => send({ type: 'agent-event-disposition', eventId,
        disposition: active() ? 'suppress' : 'display-request' });
      const disconnected = () => {
        if (disposed || client !== socket) return;
        socket = undefined;
        clearTimeout(startup);
        revokeTodo();
        setWorkflowSnapshot(undefined);
        scheduleRetry();
      };
      client.onclose = disconnected;
      // A stalled upgrade or an open socket with no initial flags can strand all
      // workflow controls even while the separate conversation stream is healthy.
      startup = setTimeout(() => {
        if (disposed || client !== socket) return;
        disconnected();
        client.close();
      }, WS_CONNECT_TIMEOUT_MS);
      client.onmessage = async event => {
        if (disposed || client !== socket || client.readyState !== WebSocket.OPEN || typeof event.data !== 'string') return;
        const state = parseWorkflowState(event.data);
        if (state) {
          if (withValidation || state.validator === 'unavailable') {
            clearTimeout(startup);
            attempts = 0;
            validationAvailable = withValidation && state.validator !== 'unavailable';
            setWorkflowSnapshot({ source, state });
          }
          return;
        }
        const todoMessage = parseTodoMessage(event.data);
        if (todoMessage) {
          if (todoMessage.type === 'todo-list' && todoMessage.tasks?.some(task => task.validation !== undefined)
            && !validationAvailable) return;
          if (todo?.requestId === todoMessage.requestId && currentDocument(todo)) {
            clearTimeout(todoDeadline);
            const { doc } = todo;
            if (todoMessage.type === 'todo-invalidated') todo = undefined;
            doc.dispatchEvent(new CustomEvent(`codeflare-${todoMessage.type}`, { detail: todoMessage }));
          }
          return;
        }
        const parsed = parseControlMessage(event.data);
        if (parsed.kind !== 'agent-event' || !parsed.message) return;
        const message = parsed.message;
        if (message.type === 'agent-event') { disposition(message.eventId); return; }
        if (message.type === 'agent-event-cancelled') {
          cancelled.add(message.eventId);
          if (cancelled.size > 64) cancelled.delete(cancelled.values().next().value!);
          return;
        }
        if (cancelled.has(message.eventId)) return;
        if (active()) { disposition(message.eventId); return; }
        const session = sessionStore.sessions.find(item => item.id === props.sessionId);
        if (!session || session.agentType !== 'pi') return;
        const displayed = await showGrantedAgentEvent({ eventId: message.eventId, kind: message.kind,
          agent: 'Pi', sessionName: session.name, sessionPath: `/app/session/${session.id}` });
        if (displayed && !cancelled.has(message.eventId)) {
          if (active()) disposition(message.eventId);
          else send({ type: 'agent-event-displayed', eventId: message.eventId });
        }
      };
    };
    // A mobile browser can preserve OPEN across suspension without delivering
    // close. After the first flags there is no idle timer, and the Host sends
    // only changes. Renew once on return, not on every visible notification.
    const foregroundChat = () => document.visibilityState === 'visible' && props.recoveryEnabled !== false;
    let suspended = !foregroundChat();
    const suspend = () => { suspended = true; };
    const recover = () => {
      if (!foregroundChat()) return suspend();
      if (!suspended && socket && socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) return;
      suspended = false;
      reconnect();
    };
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', recover);
    window.addEventListener('online', recover);
    document.addEventListener('visibilitychange', recover);
    recoverAttention = recover;
    connect();
    return () => {
      disposed = true;
      recoverAttention = undefined;
      todoIntent = undefined;
      revokeTodo();
      setWorkflowSnapshot(undefined);
      clearTimeout(retry);
      clearTimeout(startup);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', recover);
      window.removeEventListener('online', recover);
      document.removeEventListener('visibilitychange', recover);
      socket?.close();
    };
  });

  const frame = createMemo(() => {
    const src = frameUrl();
    frameRevision();
    if (!src) return;
    const attachment = new URL(src).pathname;
    const budget = props.retryBudget ?? localRetryBudgets.get(attachment) ?? { attempts: 0 };
    if (!props.retryBudget) localRetryBudgets.set(attachment, budget);
    return { src, budget };
  });

  // Reset failure with the keyed attachment, before retry effects inspect its budget.
  const [frameFailed, setFrameFailed] = createSignal<false | 'navigation' | 'bootstrap'>(() => {
    frame();
    return false as const;
  });
  const retryFrame = (source: NonNullable<ReturnType<typeof frame>>) => {
    if (frame() !== source || document.hidden || props.recoveryEnabled === false || props.status.startupQuestion) return;
    if (source.budget.attempts >= 2) {
      props.onFrameExhausted?.();
      return;
    }
    source.budget.attempts++;
    setFrameRevision(value => value + 1);
  };

  createEffect(() => {
    const source = frame();
    const failure = frameFailed();
    if (!source || !failure || !foreground() || props.recoveryEnabled === false || props.status.startupQuestion) return;
    return { source, failure };
  }, failed => {
    if (!failed) return;
    const { source, failure } = failed;
    if (source.budget.attempts >= 2) {
      props.onFrameExhausted?.();
      return;
    }
    const retry = setTimeout(() => {
      if (frameFailed()) retryFrame(source);
    }, failure === 'navigation' ? 0 : 1000);
    return () => clearTimeout(retry);
  });

  return (
    <section ref={chatSection} class="pi-web-chat" aria-label="Pi Chat" data-chat-keyboard={innerKeyboardInset() > 0 ? '' : undefined}
      style={{ 'margin-block-end': `${innerKeyboardInset()}px` }}>
      <PiWebSwitchControls progressInMenu={props.progressInMenu} phase={props.status.phase} surface={props.status.surface} target={props.switchingTarget ?? props.status.target}
        switching={!!props.switchingTarget} problem={props.problem} onRetry={props.onRetry} />
      <div class="pi-web-chat__space">
        <Show when={frame()} keyed
          fallback={<p role="status">{props.status.chatUrl ? 'Chat could not be opened.' : 'Preparing Chat…'}</p>}>
          {source => <StockChatFrame sessionId={props.sessionId} generation={props.generation} src={source.src} onActivate={props.onActivate} vibeEnterSends={props.vibeEnterSends}
            startupBudget={props.prepareChatStart && props.status.surface === null && !props.switchingTarget
              && !props.conversationAction ? source.budget : undefined}
            watchShell={props.status.phase === 'opening' && props.status.target === 'chat'
              && foreground() && props.recoveryEnabled !== false && !frameFailed()}
            onShellTimeout={() => retryFrame(source)}
            onComposerViewport={focused => viewport?.settle(focused)}
            showFailure={!!props.problem || props.status.phase === 'uncertain'
              || (props.status.phase === 'failed' && !(props.status.surface === 'chat' && props.status.target === 'terminal'))}
            onConnectionChange={props.onConnectionChange} workflowState={workflowSnapshot()?.source === source.src ? workflowSnapshot()?.state : undefined}
            workflowBlocked={!!props.switchingTarget || props.status.surface !== 'chat'
              || !['active', 'complete', 'cancelled', 'failed'].includes(props.status.phase)}
            onTodoIntent={(src, frame, doc, type, requestId, allowReconnect) => {
              if (src === attentionSource()) todoIntent?.(frame, doc, type, requestId, allowReconnect);
            }}
            conversationAction={props.conversationAction}
            onConversationChange={props.onConversationChange} keyboardInset={innerKeyboardInset()} keyboardOpen={keyboardOpen()}
            startupQuestion={props.status.startupQuestion} onPanelSize={props.onPanelSize} onStartupReady={(...result) => {
            if (result[0]) source.budget.attempts = 0;
            props.onStartupReady?.(...result);
          }} onStartupFailure={setFrameFailed} />}
        </Show>
      </div>
    </section>
  );
}
