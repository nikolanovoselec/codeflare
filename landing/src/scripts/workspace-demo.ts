const seconds = 22;
const loop = seconds * 1000;

/** Keep the same DOM and animation timelines when the comparison moves into the dialog. */
export function comparisons(strip: HTMLElement, dialog: HTMLDialogElement, toggle: HTMLButtonElement,
  next: () => void, refresh: () => void) {
  const doc = strip.ownerDocument;
  const narrow = doc.defaultView!.matchMedia('(max-width: 750px)');
  let choice: number | undefined;
  let manual = false;
  let clock: Animation | undefined;
  let enlarged: HTMLElement | undefined;
  const stages = Array.from(strip.querySelectorAll<HTMLElement>('.comparison'));
  const players = new Map<HTMLElement, Animation[]>();
  let typing: ReturnType<typeof typePrompts> | undefined;
  let selecting: HTMLElement | undefined;

  function containsSelection(stage: HTMLElement) {
    const selection = doc.getSelection();
    return selection && !selection.isCollapsed && stage.contains(selection.anchorNode);
  }

  // Keep the selected characters stable, including across the loop boundary.
  doc.addEventListener('selectionchange', () => {
    const selected = stages.find(containsSelection);
    if (selected === selecting) return;
    selecting = selected;
    refresh();
  });

  function render(stage: HTMLElement, value = choice ?? (narrow.matches ? 100 : 50)) {
    const slider = stage.querySelector<HTMLElement>('[role=slider]')!;
    stage.style.setProperty('--split', `${value}%`);
    stage.style.setProperty('--slant', `${Math.min(7, value, 100 - value)}%`);
    slider.setAttribute('aria-valuenow', String(value));
    slider.setAttribute('aria-valuetext', `${value}% coral, ${100 - value}% blue`);
  }

  for (const stage of stages) {
    const link = stage.querySelector('a')!;
    const slider = stage.querySelector<HTMLElement>('[role=slider]')!;
    const figure = stage.closest('figure')!;
    const fallback = figure.querySelector('figcaption a') as HTMLAnchorElement;
    const value = () => Number(slider.getAttribute('aria-valuenow'));
    const choose = (amount: number) => {
      manual = true;
      clock?.pause();
      choice = Math.min(100, Math.max(0, Math.round(amount)));
      stages.forEach(item => render(item));
    };
    render(stage);
    stage.dataset.ready = '';
    slider.hidden = false;
    const zoomable = typeof dialog.showModal === 'function';
    fallback.hidden = zoomable;
    link.draggable = false;

    slider.addEventListener('focus', () => {
      manual = true;
      clock?.pause();
    });
    slider.addEventListener('keydown', event => {
      const target = { ArrowLeft: value() - 5, ArrowDown: value() - 5, ArrowRight: value() + 5,
        ArrowUp: value() + 5, Home: 0, End: 100 };
      if (!Object.hasOwn(target, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      choose(target[event.key as keyof typeof target]);
    });
    let drag: { id: number; previous?: number } | undefined;
    slider.addEventListener('pointerdown', event => {
      if (drag || event.button > 0) return;
      slider.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, previous: choice };
      manual = true;
      clock?.pause();
    });
    slider.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      const rect = link.getBoundingClientRect();
      choose((event.clientX - rect.left) / rect.width * 100);
    });
    slider.addEventListener('pointerup', event => { if (drag?.id === event.pointerId) drag = undefined; });
    const cancel = (event: PointerEvent) => {
      if (!drag || drag.id !== event.pointerId) return;
      choice = drag.previous;
      drag = undefined;
      stages.forEach(item => render(item));
    };
    slider.addEventListener('pointercancel', cancel);
    slider.addEventListener('lostpointercapture', cancel);
    slider.addEventListener('touchstart', event => event.stopPropagation(), { passive: true });
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !zoomable) return;
      event.preventDefault();
      if (containsSelection(stage)) return;
      const rect = link.getBoundingClientRect();
      if (rect.width && value() > 0 && value() < 100 && (event.detail || event.clientX)) {
        const edge = value() + Math.min(7, value(), 100 - value()) * (2 * (event.clientY - rect.top) / rect.height - 1);
        choose((event.clientX - rect.left) / rect.width * 100 < edge ? 100 : 0);
        return;
      }
      if (enlarged) return;
      manual = true;
      clock?.pause();
      enlarged = stage;
      figure.style.minHeight = `${figure.offsetHeight}px`;
      dialog.querySelector(':scope > img')?.remove();
      dialog.append(stage, toggle);
      dialog.showModal();
      refresh();
    });
    dialog.addEventListener('close', () => {
      if (enlarged !== stage) return;
      enlarged = undefined;
      figure.prepend(stage);
      figure.style.minHeight = '';
      strip.append(toggle);
      link.focus({ preventScroll: true });
    });
  }

  function sync(active: boolean, paused: boolean, reduced: boolean) {
    const stage = enlarged ?? strip.querySelector<HTMLElement>('figure:not([hidden]) .comparison');
    for (const [item, animations] of players) {
      if (item !== stage || reduced) {
        animations.forEach(animation => animation.cancel());
        typing?.stop();
        typing = undefined;
        players.delete(item);
        clock = undefined;
        item.querySelectorAll<HTMLElement>('[data-track]').forEach(track => { track.hidden = true; });
      }
    }
    if (!stage) return false;
    render(stage);
    const visible = (active || !!enlarged) && !doc.hidden;
    const playing = visible && !paused && !reduced && selecting !== stage;
    if (visible || !doc.defaultView!.IntersectionObserver) {
      const template = stage.querySelector('template')!;
      if (template.content.childElementCount) template.after(template.content);
    }
    if (playing && !players.has(stage)) {
      const animations: Animation[] = [];
      players.set(stage, animations);
      for (const track of stage.querySelectorAll<HTMLElement>('[data-track]')) {
        track.hidden = false;
        animateSession(track, animations);
      }
      clock = stage.animate([], { duration: loop });
      clock.onfinish = () => {
        if (!manual && !enlarged && !doc.hidden && players.get(stage) === animations) next();
      };
      animations.push(clock);
      typing = typePrompts(stage, animations[0]);
    }
    for (const animation of players.get(stage) ?? []) {
      if (!playing || (animation === clock && (manual || enlarged))) animation.pause();
      else if (animation.playState !== 'finished') animation.play();
    }
    typing?.play(playing);
    return true;
  }
  return { sync, selectingText: () => stages.some(containsSelection), resume: () => { manual = false; } };
}

// Each cue uses the same document timeline. Moving the stage into the dialog
// or pausing it does not create a new set of animations.
function animateSession(track: HTMLElement, animations: Animation[]) {
  const timing = { duration: loop, iterations: Infinity };
  const ease = 'cubic-bezier(.2,.7,.2,1)';
  for (const node of track.querySelectorAll<HTMLElement>('[data-at]')) {
    const start = Number(node.dataset.at) / seconds;
    const end = Number(node.closest<HTMLElement>('[data-until]')?.dataset.until ?? seconds) / seconds;
    const hidden = { opacity: 0, visibility: 'hidden' };
    const shown = { opacity: 1, visibility: 'visible', transform: 'none' };
    animations.push(node.animate([
      { ...hidden, offset: 0 },
      { ...hidden, offset: start, transform: 'translateY(.55em)', easing: ease },
      { ...shown, offset: start + .016 },
      { ...shown, offset: end - .009 },
      { ...hidden, offset: end },
      { ...hidden, offset: 1 },
    ], timing));
  }
  for (const icon of track.querySelectorAll<HTMLElement>('.spinner')) {
    animations.push(icon.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(1turn)' }],
      { duration: 850, iterations: Infinity }));
  }
  for (const node of track.querySelectorAll<HTMLElement>('[data-scroll]')) {
    const [start, distance] = node.dataset.scroll!.split(' ').map(Number);
    animations.push(node.animate([
      { transform: 'none', offset: 0 },
      { transform: 'none', offset: start / seconds, easing: ease },
      { transform: `translateY(-${distance}cqw)`, offset: (start + .85) / seconds },
      { transform: `translateY(-${distance}cqw)`, offset: 1 },
    ], timing));
  }
}

/** Append real characters without replacing the text node under the cursor. */
function typePrompts(stage: HTMLElement, timeline: Animation) {
  const win = stage.ownerDocument.defaultView!;
  const prompts = Array.from(stage.querySelectorAll<HTMLElement>('[data-type]'), node => {
    const [start, duration] = node.dataset.type!.split(' ').map(Number);
    const source = node.textContent ?? '';
    const text = node.ownerDocument.createTextNode('');
    node.replaceChildren(text);
    return { text, source, start, duration };
  });
  let frame = 0;
  function tick() {
    const elapsed = Number(timeline.currentTime ?? 0) % loop / 1000;
    for (const { text, source, start, duration } of prompts) {
      const progress = Math.min(1, Math.max(0, (elapsed - start) / duration));
      const count = Math.floor(source.length * progress);
      if (count < text.length) text.deleteData(count, text.length - count);
      if (count > text.length) text.appendData(source.slice(text.length, count));
    }
    frame = win.requestAnimationFrame(tick);
  }
  function play(enabled: boolean) {
    if (enabled && !frame) tick();
    if (!enabled && frame) {
      win.cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  return { play, stop() {
    play(false);
    for (const { text, source } of prompts) text.data = source;
  } };
}
