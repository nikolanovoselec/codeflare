import { comparisons } from './workspace-demo';
import { animateWord } from '../lib/shuffle';

/** Offer the cue at most once per landscape shot, never over the enlarged view. */
function rotationHint(strip: HTMLElement, dialog: HTMLDialogElement, reduced: MediaQueryList, portrait: MediaQueryList) {
  const doc = strip.ownerDocument;
  const shown = new WeakSet<HTMLElement>();
  let active: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let stopShuffle: (() => void) | undefined;

  function dismiss() {
    if (!active) return;
    clearTimeout(timer);
    stopShuffle?.();
    stopShuffle = undefined;
    active.hidden = true;
    active = null;
  }

  return (inView: boolean) => {
    const hint = inView && portrait.matches && !reduced.matches && !doc.hidden && !dialog.open
      ? strip.querySelector<HTMLElement>('figure:not([hidden]) [data-rotate]') : null;
    if (hint === active) return;
    dismiss();
    if (!hint || shown.has(hint)) return;
    shown.add(hint);
    active = hint;
    hint.hidden = false;
    const phone = hint.lastElementChild!;
    const word = phone.textContent!;
    const shuffle = (blue: boolean) => {
      hint.toggleAttribute('data-blue', blue);
      stopShuffle = animateWord(phone, word, () => {
        if (blue) {
          timer = setTimeout(() => shuffle(false), 3000);
        } else {
          hint.setAttribute('data-fading', '');
          timer = setTimeout(dismiss, 300);
        }
      });
    };
    timer = setTimeout(() => shuffle(true), 350);
  };
}

/** Share the same playback and visibility rules across all seven views. */
function appearance(strip: HTMLElement, dialog: HTMLDialogElement, advance: () => void) {
  const doc = strip.ownerDocument;
  const win = doc.defaultView!;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const portrait = win.matchMedia('(max-width: 750px) and (orientation: portrait) and (pointer: coarse)');
  const updateHint = rotationHint(strip, dialog, reduced, portrait);
  const toggle = strip.querySelector<HTMLButtonElement>('.playback')!;
  let mostlyVisible = false;
  let visible = false;
  let paused = false;
  const demos = comparisons(strip, dialog, toggle, advance, refresh);
  function refresh() {
    updateHint(mostlyVisible && !paused);
    toggle.hidden = reduced.matches || !win.IntersectionObserver || typeof strip.animate !== 'function';
    demos.sync(visible && !dialog.open, paused, reduced.matches || typeof strip.animate !== 'function');
  }
  if (win.IntersectionObserver && typeof strip.animate === 'function') {
    new win.IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      mostlyVisible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      visible = entry.isIntersecting;
      refresh();
    }, { threshold: [0, 0.5] }).observe(strip);
    portrait.addEventListener('change', () => updateHint(mostlyVisible && !paused));
    reduced.addEventListener('change', refresh);
    doc.addEventListener('visibilitychange', refresh);
  }
  toggle.addEventListener('click', () => {
    paused = !paused;
    if (!paused) demos.resume();
    toggle.toggleAttribute('data-paused', paused);
    toggle.setAttribute('aria-label', paused ? 'Resume automatic switching' : 'Pause automatic switching');
    refresh();
  });
  return { refresh, selectingText: demos.selectingText, still: demos.still };
}

/** Native links remain usable without scripting, including full-resolution zoom. */
export function enhanceWorkspace(root: HTMLElement): void {
  const nav = root.querySelector('nav')!;
  const buttons = Array.from(nav.querySelectorAll('button'));
  const strip = root.querySelector<HTMLElement>('.views')!;
  const desktop = Array.from(strip.querySelectorAll('figure'), (figure, index) => ({
    figure, button: buttons[index], links: Array.from(figure.querySelectorAll<HTMLAnchorElement>('.shot')),
  }));
  const mobile = desktop.find(view => view.links.length > 1)!;
  const phoneViews = root.querySelector<HTMLElement>('.phone-caption')!;
  const dialog = root.querySelector('dialog')!;
  const narrow = root.ownerDocument.defaultView!.matchMedia('(max-width: 750px)');
  let views = desktop;
  let current = 0;
  let shot = 0;
  const motion = appearance(strip, dialog, () => {
    const focused = views[current].links.some(link => link === root.ownerDocument.activeElement);
    step(1);
    if (focused) views[current].links[shot].focus({ preventScroll: true });
  });

  function select(index: number, position = 0) {
    current = (index + views.length) % views.length;
    shot = position;
    views.forEach(({ figure, links, button }, i) => {
      figure.hidden = i !== current;
      button.setAttribute('aria-pressed', String(i === current));
      links.forEach((link, j) => { link.hidden = narrow.matches && i === current && j !== shot; });
    });
    phoneViews.hidden = !narrow.matches || views[current] !== mobile;
    (phoneViews.previousElementSibling as HTMLElement).hidden = !phoneViews.hidden;
    if (!phoneViews.hidden) {
      phoneViews.querySelector('strong')!.textContent = mobile.links[shot].dataset.label!;
      phoneViews.querySelector('[data-position]')!.textContent = `${shot + 1} of ${mobile.links.length}`;
    }
    motion.refresh();
  }

  function destination(direction: number) {
    const next = shot + direction;
    if (narrow.matches && next >= 0 && next < views[current].links.length) {
      return { index: current, position: next };
    }
    const index = (current + direction + views.length) % views.length;
    const position = narrow.matches && direction < 0 ? views[index].links.length - 1 : 0;
    return { index, position };
  }

  function step(direction: number) {
    const { index, position } = destination(direction);
    select(index, position);
  }

  function order() {
    views = narrow.matches ? [mobile, ...desktop.filter(view => view !== mobile)] : desktop;
    const following = views[views.indexOf(mobile) + 1]?.button ?? null;
    if (mobile.button.nextElementSibling !== following) nav.insertBefore(mobile.button, following);
  }
  narrow.addEventListener('change', () => {
    const selected = views[current];
    order();
    select(views.indexOf(selected), shot);
  });
  for (const view of desktop) {
    view.button.addEventListener('click', () => {
      if (view !== views[current]) select(views.indexOf(view));
    });
  }
  nav.addEventListener('keydown', (event) => {
    const index = views.findIndex(view => view.button === event.target);
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: views.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    select(target[event.key as keyof typeof target]);
    views[current].button.focus({ preventScroll: true });
  });
  strip.addEventListener('keydown', (event) => {
    if (!narrow.matches || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    step(event.key === 'ArrowRight' ? 1 : -1);
    views[current].links[shot].focus({ preventScroll: true });
  });

  let start: Touch | undefined;
  strip.addEventListener('touchstart', (event) => {
    start = event.touches.length === 1 ? event.changedTouches[0] : undefined;
  }, { passive: true });
  strip.addEventListener('touchcancel', () => { start = undefined; });
  strip.addEventListener('touchend', (event) => {
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    const dy = end.clientY - start.clientY;
    start = undefined;
    if (motion.selectingText()) return;
    if (Math.abs(dx) > Math.max(50, Math.abs(dy))) step(dx < 0 ? 1 : -1);
  });

  let opener: HTMLAnchorElement | undefined;
  for (const { links } of views) {
    links.forEach((link, index) => {
      link.addEventListener('focus', () => { shot = index; });
      if (link.closest('.live')) return;
      const matchStill = () => { link.href = motion.still(link).src; };
      link.addEventListener('contextmenu', matchStill);
      link.addEventListener('auxclick', matchStill);
      link.addEventListener('click', (event) => {
        if (event.defaultPrevented) return;
        matchStill();
        if (typeof dialog.showModal !== 'function' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        shot = index;
        opener = link;
        // Do not copy the thumbnail's responsive candidates into the zoom view.
        const photo = link.ownerDocument.createElement('img');
        photo.alt = link.querySelector('img')!.alt;
        photo.src = link.href;
        dialog.querySelector('img')?.remove();
        dialog.append(photo);
        dialog.showModal();
        motion.refresh();
      });
    });
  }
  dialog.querySelector('button')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (opener) {
      opener.href = motion.still(opener).src;
      opener.focus({ preventScroll: true });
      opener = undefined;
    }
    motion.refresh();
  });
  const selectEditor = () => {
    const index = views.findIndex(({ figure }) => figure.id && `#${figure.id}` === root.ownerDocument.location.hash);
    if (index >= 0) select(index);
  };
  order();
  select(0);
  selectEditor();
  root.ownerDocument.defaultView!.addEventListener('hashchange', selectEditor);
  nav.hidden = false;
}
