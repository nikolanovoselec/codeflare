import { createEffect, createMemo, createSignal, For, onFlush, onSettled, Show, untrack } from 'solid-js';
import { Portal } from '@solidjs/web';
import { BUTTON_LABEL_VISIBLE_DURATION_MS } from '../lib/constants';
import { loadSettings } from '../lib/settings';
import { placeVibeLabels, vibeCaptions } from '../lib/vibe-label-layout';
import '../styles/floating-terminal-buttons.css';

const actions = vibeCaptions.map(caption => caption.replace(/\n/g, ' '));

type Props = { frame: HTMLIFrameElement; shell: ShadowRoot; keyboardOpen: boolean };
type Controls = { editor: ShadowRoot; input: Element; buttons: Element[] };

/** The compact iframe has no history space. Paint in the embedder, not in
 * the editor, so the hints can extend above it without growing the frame. */
export default function VibeButtonLabels(props: Props) {
  const { frame, shell } = untrack(() => ({ frame: props.frame, shell: props.shell }));
  const doc = shell.ownerDocument;
  // Keep the active composer separate from its transient hint. A render or
  // resize of the same Chat must not restart a dismissed or expired hint.
  let current: Controls | undefined;
  const [hint, setHint] = createSignal<Controls>();
  const dismiss = () => setHint(undefined);
  const reveal = () => {
    if (!current || frame.hasAttribute('data-codeflare-todo-open') || loadSettings().showButtonLabels === false) return dismiss();
    setHint(current);
  };
  // A phone can dismiss and reopen the keyboard without blurring CodeMirror.
  const keyboardOpen = createMemo(() => props.keyboardOpen);
  createEffect(keyboardOpen, open => {
    if (!open) dismiss();
    else if (current?.editor.activeElement?.matches('.cm-content[contenteditable="true"]')) reveal();
  }, { defer: true });

  onSettled(() => {
    const sync = () => {
      const active = !document.hidden && frame.isConnected && frame.contentDocument === doc &&
        frame.closest('.pi-web-chat--active') && !frame.closest('[inert], [hidden]');
      const editor = active ? shell.querySelector('main.chat-view > conversation-layout [slot="composer"] prompt-editor')?.shadowRoot : null;
      if (current && editor === current.editor && current.input.isConnected && current.buttons.every(button => button.isConnected)) return;
      pending.disconnect();
      current = undefined;
      dismiss();
      if (!editor) return;
      const input = editor.querySelector('.editor-input');
      const buttons = actions.map(name => editor.querySelector(`button.codeflare-workflow-button[aria-label="${name}"]`))
        .filter(button => button !== null);
      if (!input || buttons.length !== actions.length) {
        // The workflow controls can arrive after the editor's first render.
        pending.observe(editor, { childList: true, subtree: true });
        return;
      }
      current = { editor, input, buttons };
      reveal();
    };
    const pending = new MutationObserver(sync);
    const changes = new MutationObserver(sync);
    // Files switches inside the stock shell. Open clears an outer inert gate;
    // session selection changes the active wrapper without reloading the frame.
    changes.observe(shell, { subtree: true, childList: true, attributeFilter: ['class'] });
    for (let pane = frame.parentElement; pane; pane = pane.parentElement) {
      changes.observe(pane, { attributeFilter: ['class', 'inert', 'hidden'] });
    }
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { sync(); reveal(); }
    };
    // A desktop app switch can leave the tab visible. Moving focus between
    // the page and its iframe keeps the top-level document focused.
    let away = false;
    const leave = () => {
      if (!document.hasFocus()) { away = true; dismiss(); }
    };
    const resume = () => {
      if (!away || !document.hasFocus()) return;
      away = false;
      sync();
      reveal();
    };
    const windows = [window, doc.defaultView];
    for (const target of windows) {
      target?.addEventListener('blur', leave);
      target?.addEventListener('focus', resume);
    }
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', restore);
    sync();
    return () => {
      pending.disconnect();
      changes.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', restore);
      for (const target of windows) {
        target?.removeEventListener('blur', leave);
        target?.removeEventListener('focus', resume);
      }
    };
  });
  createEffect(hint, controls => {
    if (!controls) return;
    const events = ['focusout', 'pointerdown', 'keydown', 'input', 'codeflare-todo-open'];
    for (const type of events) doc.addEventListener(type, dismiss, true);
    document.addEventListener('pointerdown', dismiss, true);
    return () => {
      for (const type of events) doc.removeEventListener(type, dismiss, true);
      document.removeEventListener('pointerdown', dismiss, true);
    };
  });

  return <Show when={hint()} keyed>{controls => <Portal>
    <Captions frame={frame} controls={controls} dismiss={dismiss} />
  </Portal>}</Show>;
}

function Captions(props: { frame: HTMLIFrameElement; controls: Controls; dismiss: () => void }) {
  let layer!: HTMLDivElement;
  const captions: HTMLSpanElement[] = [];
  const [visible, setVisible] = createSignal(true);
  onSettled(() => {
    const { frame, dismiss } = props;
    const { editor, input, buttons } = props.controls;
    const workspace = frame.closest('.layout-workspace');
    const main = editor.host.closest('main.chat-view');
    if (!workspace || !main) return dismiss();
    const notices = workspace.querySelector('.repository-restore-anchor--chat .repository-restore-notices');
    const viewport = window.visualViewport;
    // Match Terminal: start the shared opacity transition after three seconds,
    // then remove the portal, including when reduced motion skips the fade.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      setVisible(false);
      onFlush(() => {
        if (!layer.isConnected) return;
        const fades = captions[0].getAnimations?.() ?? [];
        if (!fades.length) return dismiss();
        void Promise.allSettled(fades.map(fade => fade.finished)).then(() => {
          if (layer.isConnected) dismiss();
        });
      });
    };
    const update = () => {
      if (!frame.isConnected || frame.contentDocument !== editor.ownerDocument || frame.closest('[inert]') ||
          !main.matches('.chat-view') || !editor.host.isConnected || buttons.some(button => !button.isConnected)) return dismiss();
      const box = frame.getBoundingClientRect();
      const prompt = input.getBoundingClientRect();
      const icons = buttons.map(button => button.getBoundingClientRect());
      if (!box.width || !box.height || !prompt.width || !prompt.height || icons.some(rect => !rect.width || !rect.height)) {
        layer.style.visibility = 'hidden';
        return;
      }
      timeout ??= setTimeout(expire, BUTTON_LABEL_VISIBLE_DURATION_MS);
      const originX = box.left + frame.clientLeft;
      const originY = box.top + frame.clientTop;
      const compact = workspace.hasAttribute('data-chat-compact');
      const header = workspace.querySelector(':scope > header')?.getBoundingClientRect();
      const notice = notices?.getBoundingClientRect();
      // On Dashboard return the header slides up over the retained frame.
      // Its transform doesn't trigger ResizeObserver. Anchor to its resting
      // edge, keeping a separate phone header above the caption area.
      const attached = header && header.bottom >= box.top - 1;
      const history = main.querySelector('conversation-layout > chat-view')?.getBoundingClientRect();
      const left = viewport?.offsetLeft ?? 0;
      const bottom = compact ? (attached ? box.top - header.height : box.top) : originY + prompt.top;
      const ceiling = compact ? (attached ? 0 : header?.bottom ?? 0) : originY + (history?.top ?? 0);
      const bounds = {
        left: Math.max(left, originX + prompt.left) + 6,
        right: Math.min(left + (viewport?.width ?? window.innerWidth), originX + prompt.right) - 6,
        top: Math.max(viewport?.offsetTop ?? 0, workspace.getBoundingClientRect().top, ceiling,
          notice?.height && notice.top < bottom ? notice.bottom : 0) + 6,
        bottom,
      };
      const labels = icons.map((rect, index) => {
        // Stop just above the centered 18px glyph so its state stays legible.
        return { x: originX + rect.left + rect.width / 2, y: originY + rect.top + rect.height / 2 - 13,
          width: captions[index].offsetWidth, height: captions[index].offsetHeight };
      });
      const positions = placeVibeLabels(bounds, labels);
      layer.style.visibility = positions.length ? 'visible' : 'hidden';
      positions.forEach(({ left, top, lineX, lineHeight }, index) => {
        const style = captions[index].style;
        style.left = `${left}px`;
        style.top = `${top}px`;
        style.setProperty('--line-x', `${lineX}px`);
        style.setProperty('--line-height', `${lineHeight}px`);
      });
    };
    // Observe only during the hint, including movement with no iframe resize
    // (a docked, already compact frame moving as the keyboard slides in).
    const resize = new ResizeObserver(update);
    for (const element of [workspace, frame, input, ...buttons, ...captions]) resize.observe(element);
    if (notices) resize.observe(notices);
    const changes = new MutationObserver(update);
    changes.observe(workspace, { attributes: true, attributeFilter: ['data-chat-compact', 'style'] });
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    update();
    return () => {
      clearTimeout(timeout);
      resize.disconnect();
      changes.disconnect();
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    };
  });
  return <div ref={layer} class="vibe-button-labels" aria-hidden="true">
    <For each={vibeCaptions}>{(name, index) => <span ref={element => { captions[index()] = element; }}
      class={{ 'floating-btn-label': true, visible: visible() }}>{name}</span>}</For>
  </div>;
}
