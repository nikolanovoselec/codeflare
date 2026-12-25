const loop = 22_000;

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
  const failed = new WeakSet<HTMLElement>();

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
    const enlarge = figure.querySelector<HTMLButtonElement>('[data-enlarge]')!;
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
    enlarge.hidden = typeof dialog.showModal !== 'function';
    fallback.hidden = !enlarge.hidden;
    link.draggable = false;
    link.tabIndex = -1;
    link.setAttribute('aria-label', slider.getAttribute('aria-label')!);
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
      if (failed.has(stage)) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || enlarge.hidden) return;
      event.preventDefault();
      const rect = link.getBoundingClientRect();
      const edge = value() + Math.min(7, value(), 100 - value()) * (2 * (event.clientY - rect.top) / rect.height - 1);
      choose((event.clientX - rect.left) / rect.width * 100 < edge ? 100 : 0);
    });
    enlarge.addEventListener('click', () => {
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
      enlarge.focus({ preventScroll: true });
    });
  }

  function sync(active: boolean, paused: boolean, reduced: boolean) {
    const stage = enlarged ?? strip.querySelector<HTMLElement>('figure:not([hidden]) .comparison');
    for (const [item, animations] of players) {
      if (item !== stage || reduced) {
        animations.forEach(animation => animation.cancel());
        players.delete(item);
        clock = undefined;
        item.querySelectorAll('[data-reel]').forEach(image => image.remove());
      }
    }
    if (!stage) return false;
    render(stage);
    const visible = (active || !!enlarged) && !doc.hidden;
    const playing = visible && !paused && !reduced;
    if (visible || !doc.defaultView!.IntersectionObserver) {
      const template = stage.querySelector('template')!;
      if (template.content.childElementCount) template.after(template.content);
    }
    if (playing && !players.has(stage) && !failed.has(stage)) {
      const animations: Animation[] = [];
      players.set(stage, animations);
      const tracks = Array.from(stage.querySelectorAll<HTMLElement>('[data-track]'));
      let loaded = 0;
      for (const track of tracks) {
        const image = doc.createElement('img');
        image.alt = '';
        image.dataset.reel = '';
        image.hidden = true;
        image.onerror = () => {
          if (players.get(stage) !== animations) return;
          failed.add(stage);
          const link = stage.querySelector('a')!;
          link.tabIndex = 0;
          link.setAttribute('aria-label', link.querySelector('img')!.alt);
          stage.querySelectorAll('[data-reel]').forEach(frame => frame.remove());
          (stage.closest('figure') ?? strip.querySelector('figure:not([hidden])'))!.querySelector<HTMLElement>('figcaption a')!.hidden = false;
        };
        image.onload = () => {
          if (failed.has(stage) || players.get(stage) !== animations || ++loaded !== tracks.length) return;
          for (const layer of tracks) {
            const sheet = layer.querySelector('img')!;
            const seconds = layer.dataset.seconds!.split(',').map(Number);
            const rows = Math.ceil(seconds.length / 3);
            sheet.hidden = false;
            const frames = seconds.map((second, i) => ({
              offset: second * 1000 / loop, easing: 'steps(1, end)',
              transform: `translate(${-100 * (i % 3) / 3}%, ${-100 * Math.floor(i / 3) / rows}%)`,
            }));
            frames.push({ ...frames[frames.length - 1], offset: 1 });
            animations.push(sheet.animate(frames, { duration: loop, iterations: Infinity }));
          }
          clock = stage.animate([], { duration: loop });
          clock.onfinish = () => { if (!manual && !enlarged && !doc.hidden && players.get(stage) === animations) next(); };
          animations.push(clock);
          refresh();
        };
        track.append(image);
        image.src = track.dataset.track!;
      }
    }
    for (const animation of players.get(stage) ?? []) {
      if (!playing || (animation === clock && (manual || enlarged))) animation.pause();
      else if (animation.playState !== 'finished') animation.play();
    }
    return true;
  }
  return { sync, resume: () => { manual = false; } };
}
