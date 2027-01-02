import { createEffect, createMemo, createSignal, onFlush, Show, untrack } from 'solid-js';
import { catalogue, type TourId } from '../../lib/guided-tours/catalogue';
import type { createGuidedTours } from '../../lib/guided-tours/controller';
import { chatTargets, operatorView, resolveTour, visibleSteps } from '../../lib/guided-tours/targets';
import TourSpotlight from './TourSpotlight';

interface Props {
  tours: ReturnType<typeof createGuidedTours>;
  surface?: TourId;
  blocked?: boolean;
  editorSession?: string;
}

export default function GuidedTourHost(props: Props) {
  const tours = untrack(() => props.tours);
  const [revision, refresh] = createSignal(0);
  const [context, select] = createSignal<TourId>();
  const [paused, pause] = createSignal<TourId>();
  const [editor, setEditor] = createSignal<string>();
  // Finish leaving the previous surface before a queued request can enter the next one.
  const [activeSurface, setActiveSurface] = createSignal<TourId>();
  const surfaceId = createMemo(() => props.surface);
  createEffect(() => [surfaceId(), tours.generation()] as const, ([surface]) => {
    select(undefined); pause(undefined); setEditor(undefined); tours.leave();
    setActiveSurface(surface);
  });
  // Sample eligibility at the launch, not when a later preference change enables tours.
  createEffect(() => props.editorSession, session => {
    setEditor(untrack(() => tours.ready() && tours.allowed('vscode')) ? session : undefined);
  });
  const current = createMemo(() => {
    revision();
    if (!tours.ready() || props.blocked || activeSurface() !== surfaceId()) return;
    const base = resolveTour(activeSurface(), tours.request() ?? context());
    if (base && base !== 'settings' && base !== 'storage' && base === activeSurface() && editor() && tours.allowed('vscode')) return 'vscode';
    return base;
  });
  // A local replay belongs to the selected workflow, not another record
  // visited later. A blocking overlay or a hidden document only suspends it.
  createEffect(() => {
    const id = current();
    const manual = tours.manual();
    return id && manual?.startsWith('operator-') && manual !== id && !tours.request();
  }, leave => { if (leave) tours.leave(); });
  const sequence = createMemo(() => {
    revision();
    const id = current();
    if (!id || !tours.allowed(id) || (paused() === id && !tours.request())) return;
    const saved = tours.restarting(id) ? undefined : tours.saved(id);
    if ((saved === 'completed' || saved === 'dismissed') && tours.request() !== id) return;
    const steps = visibleSteps(id, tours.caps(), editor(), id === 'dashboard');
    if (!steps.length) return;
    // A vanished optional control must not send the tour back to the header.
    const order = catalogue[id].steps.map(item => item.id);
    const resume = id === 'tasks' && saved === 'graph' ? 'update' : saved;
    const position = resume ? order.indexOf(resume) : -1;
    const next = steps.findIndex(item => order.indexOf(item.id) >= position);
    const index = next === -1 ? steps.length - 1 : next;
    return { id, steps, index, step: steps[index] };
  });
  // Dashboard and Settings reveal their own content. Wait for the visibility
  // mutation before exposing the target or attaching a listener.
  createEffect(sequence, active => {
    active?.step.folded?.dispatchEvent(new Event('tour-reveal', { bubbles: true }));
  });
  const resolved = createMemo(() => {
    const active = sequence();
    return active?.step.folded ? undefined : active;
  });
  // Resolve the request and its saved step together. The callback commits
  // that snapshot without opening another untracked read of the queue.
  createEffect(() => {
    const active = resolved();
    return active && { active, requested: tours.request() === active.id,
      retired: active.id === 'vibe' && tours.saved('vibe') === 'history' && active.step.id !== 'history' };
  }, state => {
    if (!state) return;
    const { active, requested, retired } = state;
    if (retired) tours.save('vibe', active.step.id);
    if (requested) {
      pause(undefined);
      if (active.id === 'github' || active.id === 'storage') select(active.id);
      tours.enter(active.id, active.step.id);
    }
  });
  createEffect(() => editor() && (!tours.allowed('vscode') || (current() === 'vscode' && !resolved())), clear => {
    if (clear) setEditor(undefined);
  });
  const close = (result: 'completed' | 'dismissed') => {
    const active = resolved();
    if (!active) return;
    tours.save(active.id, result);
    tours.leave();
    if (active.id === 'vscode') setEditor(undefined);
  };
  const move = (offset: number) => {
    const active = resolved();
    if (!active) return;
    const next = active.steps[active.index + offset];
    if (next) tours.save(active.id, next.id);
    else if (offset > 0) close('completed');
  };

  const listening = createMemo(() => !tours.ready() || tours.automatic() || !!tours.request() || !!tours.manual());
  const trackVibe = createMemo(() => {
    const status = tours.saved('vibe');
    return tours.allowed('vibe') && (tours.request() === 'vibe' ||
      (paused() !== 'vibe' && status !== 'completed' && status !== 'dismissed'));
  });
  // Keep selectors scoped to the current surface. Ignore terminal output,
  // rotating text and spotlight geometry, and coalesce changes before paint.
  createEffect(() => {
    const surface = activeSurface();
    return surface && listening() ? { surface, history: surface === 'vibe' && trackVibe() } : undefined;
  }, scope => {
    if (!scope) return;
    const { surface, history: watchHistory } = scope;
    let frame: number | undefined;
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(() => {
        frame = undefined;
        observeChat();
        refresh(value => value + 1);
      });
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => !(record.target as Element).closest?.('.tour-spotlight,.xterm,.tips-card,.tour-notice')
        && (record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1)))) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true,
      attributeFilter: ['inert', 'hidden', 'open', 'aria-hidden', 'data-tour', 'data-codeflare-todo-open', 'disabled', 'aria-disabled', 'data-selecting', 'data-launch', 'data-editing'] });
    const typing = (event: Event) => {
      const key = (event as KeyboardEvent).key;
      const target = event.target as Element | null;
      if (target?.closest?.('.tour-card,.tour-notice') || (key && key.length !== 1 && key !== 'Backspace')) return;
      // Space activates the focused switch on keyup; it is not editor input.
      if (surface === 'dashboard' && key === ' ' && target?.matches?.('button.github-flip-btn, button.panel-flip-back-btn')) return;
      // The editor owns the gesture. Never inspect the draft, prevent input or
      // submit commands. Resume on a later visit rather than cover suggestions.
      const active = current();
      if (target?.closest?.('.operator-dropdown,.operator-management') && !active?.startsWith('operator-')) {
        // The panel may have opened before the progress read or the next paint.
        pause(operatorView()?.id ?? surface);
      } else pause(active ?? surface);
    };
    const embedded = new MutationObserver(schedule);
    let previous: Document | undefined;
    let transcript: ShadowRoot | null | undefined;
    function observeChat() {
      if (surface !== 'vibe') return;
      const targets = chatTargets();
      const doc = targets?.frame.contentDocument ?? undefined;
      if (previous !== doc) {
        previous?.removeEventListener('beforeinput', typing, true);
        previous?.removeEventListener('keydown', typing, true);
        doc?.addEventListener('beforeinput', typing, true);
        doc?.addEventListener('keydown', typing, true);
        previous = doc;
      }
      embedded.disconnect();
      const history = watchHistory ? targets?.history?.shadowRoot : undefined;
      if (history !== transcript) {
        transcript?.removeEventListener('scroll', schedule, true);
        transcript = history;
        transcript?.addEventListener('scroll', schedule, true);
      }
      if (doc) embedded.observe(doc.documentElement, { attributeFilter: ['data-codeflare-chat-compact', 'data-codeflare-events-hidden',
        'data-codeflare-todo-state', 'data-codeflare-validator-state', 'data-codeflare-loop-state', 'data-codeflare-goal-state'] });
      for (const node of [doc?.body, targets?.shell, targets?.editor, targets?.tabs, transcript]) {
        if (node) embedded.observe(node, { childList: true, subtree: true,
          attributeFilter: ['disabled', 'hidden', 'aria-disabled', 'aria-expanded', 'aria-pressed'] });
      }
    }
    observeChat();
    const interact = (event: Event) => {
      const node = event.target as Element;
      if (!node.closest || node.closest('.tour-spotlight,.tour-notice')) return;
      if (surface === 'dashboard') {
        const face = node.closest('.panel-flip-face');
        const activated = event.type === 'click';
        const flip = activated && node.closest('.github-flip-btn') ? 'storage'
          : activated && node.closest('.panel-flip-back-btn') ? 'github' : undefined;
        const active = sequence();
        if (face && active?.id === 'dashboard') {
          // Follow a manual switch before the visibility observer can reveal
          // the old face. Ordinary focus must not start a standalone tour.
          if (flip && active.step.browser) {
            const destination = active.steps.find(step => step.browser === flip);
            if (destination) tours.save('dashboard', destination.id);
            else pause('dashboard');
          }
          return;
        }
        select(flip ?? (face?.classList.contains('panel-flip-face--storage') ? 'storage' : face ? 'github' : undefined));
        schedule();
      }
    };
    document.addEventListener('click', interact, true);
    document.addEventListener('focusin', interact, true);
    document.addEventListener('keydown', typing, true);
    document.addEventListener('beforeinput', typing, true);
    document.addEventListener('compositionstart', typing, true);
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('load', schedule, true);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect(); embedded.disconnect();
      transcript?.removeEventListener('scroll', schedule, true);
      previous?.removeEventListener('beforeinput', typing, true);
      previous?.removeEventListener('keydown', typing, true);
      document.removeEventListener('click', interact, true);
      document.removeEventListener('focusin', interact, true);
      document.removeEventListener('keydown', typing, true);
      document.removeEventListener('beforeinput', typing, true);
      document.removeEventListener('compositionstart', typing, true);
      document.removeEventListener('visibilitychange', schedule);
      document.removeEventListener('load', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  });
  createEffect(resolved, active => {
    if (!active) return;
    const target = active.step.target;
    if (!target.matches('button, a, [role=button]')) return;
    // Reset opens an inline confirmation. Leave progress here until the user
    // cancels or confirms, rather than revealing the next Settings section.
    if (active.id === 'settings' && active.step.id === 'reset') return;
    const advance = () => {
      if (resolved()?.step !== active.step) return;
      if (active.id === 'switcher' && active.step.id === 'new' && target.hasAttribute('aria-expanded')) {
        // Click capture precedes the picker toggle. Recompute the sequence
        // after the choices mount or unmount, without advancing another step.
        requestAnimationFrame(() => {
          if (!target.isConnected || resolved()?.step.target !== target) return;
          refresh(value => value + 1);
          onFlush(() => {
            if (target.isConnected && resolved()?.step.target === target) move(1);
          });
        });
      } else move(1);
    };
    target.addEventListener('click', advance, true);
    return () => target.removeEventListener('click', advance, true);
  });

  return <Show when={resolved()} fallback={
    <Show when={!props.blocked && props.surface !== 'settings' && tours.request()}>{id => (
      <div class="tour-notice" role="status">
        <span>{catalogue[id()].hint} Your tour will start there.</span>
        <button type="button" onClick={tours.cancelPending}>Cancel tour</button>
      </div>
    )}</Show>
  }>{active => (
    <TourSpotlight target={active().step.target} inset={active().step.inset}
      preventScroll={active().id === 'vibe' && active().step.id === 'history'} title={active().step.title} body={active().step.body}
      tour={catalogue[active().id].name} index={active().index} count={active().steps.length}
      onBack={() => move(-1)} onNext={() => move(1)} onClose={() => close('dismissed')}
      onDisable={() => tours.setAutomatic(false)} />
  )}</Show>;
}
