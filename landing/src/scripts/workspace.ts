import { comparisons } from './workspace-demo';
import { animateWord } from '../lib/shuffle';

const duration = 10_000;
const outward = 0.24;
// Keep the entire coral rest up to the point where a second sweep would start.
const interval = duration * (1 + outward);
const tilt = 0.55;
// Input fraction where cubic-bezier(.52,.01,.3,1) reaches 50% coverage.
const easedMidpoint = 0.431032;

// Draw the same edge in each image's coordinates. The pitch spans an image
// and the gap to its neighbour, so resizing keeps the diagonal continuous.
function wipe(index: number, count: number) {
  const x = (fraction: number) => count === 1
    ? `${fraction * 100}%`
    : `calc(50% + ${fraction * count - index - 0.5} * var(--phone-pitch))`;
  const edge = (top: number, bottom: number) => `polygon(0 0, ${x(top)} 0, ${x(bottom)} 100%, 0 100%)`;
  const coral = edge(-tilt, 0);
  const blue = edge(1, 1 + tilt);
  const easing = count === 1 ? 'cubic-bezier(.52,.01,.3,1)' : 'linear';
  return [
    { offset: 0, clipPath: coral },
    { offset: outward, clipPath: coral, easing },
    { offset: 0.37, clipPath: blue },
    { offset: 0.75, clipPath: blue, easing },
    { offset: 0.89, clipPath: coral },
    { offset: 1, clipPath: coral },
  ];
}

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

/** Load the active group together and start its sweep and progress on one frame. */
function appearance(strip: HTMLElement, dialog: HTMLDialogElement, prepare: () => void, advance: () => void) {
  const doc = strip.ownerDocument;
  const win = doc.defaultView!;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const portrait = win.matchMedia('(max-width: 750px) and (orientation: portrait) and (pointer: coarse)');
  const updateHint = rotationHint(strip, dialog, reduced, portrait);
  const ready = new WeakSet<HTMLImageElement>();
  let mostlyVisible = false;
  let visible = false;
  const toggle = strip.querySelector<HTMLButtonElement>('.playback')!;
  const progress = strip.querySelector<HTMLElement>('.track span')!;
  let paused = false;
  let animations: Animation[] = [];
  let clock: Animation | undefined;
  const outgoing = strip.querySelector<HTMLElement>('.outgoing')!;
  let transition: Animation[] = [];

  const demos = comparisons(strip, dialog, toggle, advance, refresh);

  function layer(link: HTMLAnchorElement) {
    const template = link.querySelector('template')!;
    const image = template.content.querySelector('img');
    if (image) {
      image.addEventListener('load', () => {
        ready.add(image);
        start();
      }, { once: true });
      link.append(template.content);
    }
    return link.querySelector<HTMLImageElement>('img[aria-hidden]')!;
  }

  function start() {
    if (demos.sync(visible, paused, reduced.matches || typeof strip.animate !== 'function')) return;
    if (clock || paused || !visible || doc.hidden || dialog.open || reduced.matches) return;
    const links = strip.querySelectorAll<HTMLAnchorElement>('figure:not([hidden]) .shot:not([hidden])');
    if (!links.length) return;
    const layers = Array.from(links, layer);
    if (layers.every((image) => ready.has(image))) {
      prepare();
      animations = layers.map((image, index) => image.animate(wipe(index, layers.length), { duration }));
      clock = progress.closest('[hidden]')
        ? strip.animate([], { duration: interval })
        : progress.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: interval });
      clock.onfinish = () => {
        if (paused || doc.hidden || dialog.open || reduced.matches || !visible) return;
        // At this boundary only the base previews are visible. Crossfade those
        // pixels without duplicating live links, captions or animation layers.
        const before = strip.offsetHeight;
        const width = strip.offsetWidth;
        const frames = Array.from(links, link => {
          const photo = link.querySelector('img')!.cloneNode(false) as HTMLImageElement;
          photo.style.width = `${link.offsetWidth}px`;
          return photo;
        });
        const restoreFocus = Array.from(links).some(link => link === doc.activeElement);
        advance();
        if (restoreFocus) {
          strip.querySelector<HTMLAnchorElement>('figure:not([hidden]) .shot:not([hidden])')!.focus({ preventScroll: true });
        }
        const after = strip.offsetHeight;
        outgoing.style.width = `${width}px`;
        outgoing.replaceChildren(...frames);
        const timing = { duration: 420, easing: 'ease-out' };
        const fade = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], timing);
        fade.onfinish = () => outgoing.replaceChildren();
        transition = [
          fade,
          strip.querySelector('figure:not([hidden])')!.animate([{ opacity: 0 }, { opacity: 1 }], timing),
          strip.animate([{ height: `${before}px`, overflow: 'clip' }, { height: `${after}px`, overflow: 'clip' }], timing),
        ];
      };
    }
  }

  function refresh() {
    updateHint(mostlyVisible && !paused);
    toggle.hidden = reduced.matches || !win.IntersectionObserver || typeof strip.animate !== 'function';
    transition.forEach(animation => animation.cancel());
    transition = [];
    outgoing.replaceChildren();
    if (clock) {
      clock.onfinish = null;
      clock.cancel();
      clock = undefined;
    }
    animations.forEach((animation) => animation.cancel());
    animations = [];
    start();
  }

  function still(link: HTMLAnchorElement) {
    // During a sweep enlarge the nearer hold, never a partially painted image.
    const phase = Number(animations[0]?.currentTime ?? 0) / duration;
    // A group sweeps linearly. Switch each phone when the edge crosses its centre.
    const count = animations.length;
    const index = count > 1 ? Array.from(link.parentElement!.children).indexOf(link) : 0;
    const crossing = count > 1 ? ((index + 0.5) / count + tilt / 2) / (1 + tilt) : easedMidpoint;
    const returning = count > 1 ? 1 - crossing : easedMidpoint;
    return phase >= outward + 0.13 * crossing && phase < 0.75 + 0.14 * returning
      ? link.querySelector<HTMLImageElement>('img[aria-hidden]')!
      : link.querySelector('img')!;
  }

  if (win.IntersectionObserver && typeof strip.animate === 'function') {
    new win.IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      mostlyVisible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      if (visible === entry.isIntersecting) {
        updateHint(mostlyVisible && !paused);
        return;
      }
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
    updateHint(mostlyVisible && !paused);
    if (!clock || clock.playState === 'finished') return refresh();
    // Do not restart a completed sweep during the final 2.4 seconds of rest.
    for (const animation of [...animations, clock]) {
      if (animation.playState === 'finished') continue;
      if (paused) animation.pause();
      else animation.play();
    }
  });
  return { refresh, still, selectingText: demos.selectingText };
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
  const motion = appearance(strip, dialog, prepareNext, () => step(1));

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

  function prepareNext() {
    // Warm only the next base preview, never the hidden alternate themes.
    const { index, position } = destination(1);
    views[index].links.forEach((link, i) => {
      if (!link.closest('.comparison') && (!narrow.matches || i === position)) link.querySelector('img')!.loading = 'eager';
    });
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
      if (link.closest('.comparison')) return;
      const matchStill = () => { link.href = motion.still(link).src; };
      link.addEventListener('contextmenu', matchStill);
      link.addEventListener('auxclick', matchStill);
      link.addEventListener('click', (event) => {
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
