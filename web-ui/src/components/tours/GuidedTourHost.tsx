import { batch, createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import { catalogue, type TourId } from '../../lib/guided-tours/catalogue';
import type { createGuidedTours } from '../../lib/guided-tours/controller';
import { chatTargets, resolveTour, visibleSteps } from '../../lib/guided-tours/targets';
import TourSpotlight from './TourSpotlight';

interface Props {
  tours: ReturnType<typeof createGuidedTours>;
  surface?: TourId;
  blocked?: boolean;
  editorSession?: string;
}

export default function GuidedTourHost(props: Props) {
  const tours = props.tours;
  const [revision, refresh] = createSignal(0);
  const [context, select] = createSignal<TourId>();
  const [paused, pause] = createSignal<TourId>();
  const [editor, setEditor] = createSignal<string>();
  // Finish leaving the previous surface before a queued request can enter the next one.
  const [activeSurface, setActiveSurface] = createSignal<TourId>();
  createEffect(on([() => props.surface, tours.generation], () => {
    select(undefined); pause(undefined); setEditor(undefined); tours.leave();
    setActiveSurface(props.surface);
  }));
  // Sample eligibility at the launch, not when a later preference change enables tours.
  createEffect(on(() => props.editorSession, session => {
    setEditor(tours.ready() && tours.allowed('vscode') ? session : undefined);
  }));
  const current = createMemo(() => {
    revision();
    if (!tours.ready() || props.blocked) return;
    const base = resolveTour(activeSurface(), tours.request() ?? context());
    if (base && base !== 'settings' && base !== 'storage' && base === activeSurface() && editor() && tours.allowed('vscode')) return 'vscode';
    return base;
  });
  const sequence = createMemo(() => {
    revision();
    const id = current();
    if (!id || !tours.allowed(id) || (paused() === id && !tours.request())) return;
    const saved = tours.saved(id);
    if ((saved === 'completed' || saved === 'dismissed') && tours.request() !== id) return;
    const steps = visibleSteps(id, tours.caps(), editor(), id === 'dashboard');
    if (!steps.length) return;
    const index = Math.max(0, steps.findIndex(item => item.id === saved));
    return { id, steps, index, step: steps[index] };
  });
  // Dashboard owns the mobile face. Its hidden attribute change schedules a
  // fresh visibility check before we expose the target or attach a listener.
  createEffect(() => {
    sequence()?.step.folded?.dispatchEvent(new Event('tour-reveal', { bubbles: true }));
  });
  const resolved = createMemo(() => {
    const active = sequence();
    return active?.step.folded ? undefined : active;
  });
  createEffect(() => {
    const active = resolved();
    if (active && tours.request() === active.id) batch(() => {
      pause(undefined);
      if (active.id === 'github' || active.id === 'storage') select(active.id);
      tours.enter(active.id, active.step.id);
    });
  });
  createEffect(() => {
    if (editor() && (!tours.allowed('vscode') || (current() === 'vscode' && !resolved()))) setEditor(undefined);
  });
  const close = (result: 'completed' | 'dismissed') => {
    const active = resolved();
    if (!active) return;
    batch(() => {
      tours.save(active.id, result);
      tours.leave();
      if (active.id === 'vscode') setEditor(undefined);
    });
  };
  const move = (offset: number) => {
    const active = resolved();
    if (!active) return;
    const next = active.steps[active.index + offset];
    if (next) tours.save(active.id, next.id);
    else if (offset > 0) close('completed');
  };

  const listening = createMemo(() => !tours.ready() || tours.automatic() || !!tours.request() || !!tours.manual());
  // Keep selectors scoped to the current surface. Ignore terminal output,
  // rotating text and spotlight geometry, and coalesce changes before paint.
  createEffect(() => {
    const surface = activeSurface();
    if (!surface || !listening()) return;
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
      attributeFilter: ['inert', 'hidden', 'open', 'aria-hidden', 'data-tour', 'data-codeflare-todo-open', 'disabled'] });
    const typing = (event: Event) => {
      const key = (event as KeyboardEvent).key;
      const target = event.target as Element | null;
      if (target?.closest?.('.tour-card,.tour-notice') || (key && key.length !== 1 && key !== 'Backspace')) return;
      // Space activates the focused switch on keyup; it is not editor input.
      if (surface === 'dashboard' && key === ' ' && target?.matches?.('button.github-flip-btn, button.panel-flip-back-btn')) return;
      // The editor owns the gesture. Never inspect the draft, prevent input or
      // submit commands. Resume on a later visit rather than cover suggestions.
      pause(current() ?? surface);
    };
    const embedded = new MutationObserver(schedule);
    let previous: Document | undefined;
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
      for (const node of [doc?.body, targets?.shell, targets?.editor]) {
        if (node) embedded.observe(node, { childList: true, subtree: true, attributeFilter: ['disabled', 'hidden', 'aria-expanded'] });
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
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('load', schedule, true);
    window.addEventListener('resize', schedule);
    schedule();
    onCleanup(() => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect(); embedded.disconnect();
      previous?.removeEventListener('beforeinput', typing, true);
      previous?.removeEventListener('keydown', typing, true);
      document.removeEventListener('click', interact, true);
      document.removeEventListener('focusin', interact, true);
      document.removeEventListener('keydown', typing, true);
      document.removeEventListener('beforeinput', typing, true);
      document.removeEventListener('visibilitychange', schedule);
      document.removeEventListener('load', schedule, true);
      window.removeEventListener('resize', schedule);
    });
  });
  createEffect(() => {
    const active = resolved();
    if (!active) return;
    const target = active.step.target;
    if (!target.matches('button, a, [role=button]')) return;
    const advance = () => {
      if (resolved()?.step === active.step) move(1);
    };
    target.addEventListener('click', advance, true);
    onCleanup(() => target.removeEventListener('click', advance, true));
  });

  return <Show when={resolved()} fallback={
    <Show when={!props.blocked && props.surface !== 'settings' && tours.request()}>{id => (
      <div class="tour-notice" role="status">
        <span>{catalogue[id()].hint} Your tour will start there.</span>
        <button type="button" onClick={tours.cancelPending}>Cancel tour</button>
      </div>
    )}</Show>
  }>{active => (
    <TourSpotlight target={active().step.target} title={active().step.title} body={active().step.body}
      tour={catalogue[active().id].name} index={active().index} count={active().steps.length}
      onBack={() => move(-1)} onNext={() => move(1)} onClose={() => close('dismissed')}
      onDisable={() => tours.setAutomatic(false)} />
  )}</Show>;
}
