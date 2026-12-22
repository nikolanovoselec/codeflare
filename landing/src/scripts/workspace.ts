import { shuffleSuffix } from '../lib/shuffle';

const duration = 10_000;
const tilt = 0.55;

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
    { offset: 0.24, clipPath: coral, easing },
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

  function dismiss() {
    if (!active) return;
    clearTimeout(timer);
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
    const frames = 10;
    const shuffle = (blue: boolean, frame = 0) => {
      if (frame === 0) hint.toggleAttribute('data-blue', blue);
      if (frame < frames) {
        const fixed = Math.floor(frame * (word.length - 1) / frames);
        phone.textContent = shuffleSuffix(word, fixed);
        timer = setTimeout(() => shuffle(blue, frame + 1), 100);
        return;
      }
      phone.textContent = word;
      if (blue) {
        // Start the reading pause only after the last letter settles.
        timer = setTimeout(() => shuffle(false), 5000);
      } else {
        hint.setAttribute('data-fading', '');
        timer = setTimeout(dismiss, 300);
      }
    };
    timer = setTimeout(() => shuffle(true), 350);
  };
}

/** Only the appearance changes. Load the active group together and start it on one frame. */
function appearance(strip: HTMLElement, dialog: HTMLDialogElement) {
  const doc = strip.ownerDocument;
  const win = doc.defaultView!;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const portrait = win.matchMedia('(max-width: 750px) and (orientation: portrait) and (pointer: coarse)');
  const updateHint = rotationHint(strip, dialog, reduced, portrait);
  const ready = new WeakSet<HTMLImageElement>();
  let mostlyVisible = false;
  let visible = false;
  let animations: Animation[] = [];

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
    if (animations.length || !visible || doc.hidden || dialog.open || reduced.matches) return;
    const links = strip.querySelectorAll<HTMLAnchorElement>('figure:not([hidden]) .shot:not([hidden])');
    if (links[0]?.dataset.color) return;
    const layers = Array.from(links, layer);
    if (layers.every((image) => ready.has(image))) {
      animations = layers.map((image, index) =>
        image.animate(wipe(index, layers.length), { duration, iterations: Infinity }));
    }
  }

  function refresh() {
    updateHint(mostlyVisible);
    animations.forEach((animation) => animation.cancel());
    animations = [];
    start();
  }

  function still(link: HTMLAnchorElement) {
    // During a sweep enlarge the nearer hold, never a partially painted image.
    if (link.dataset.color === 'blue') return layer(link);
    const phase = Number(animations[0]?.currentTime ?? 0) % duration / duration;
    // A group sweeps linearly. Switch each phone when the edge crosses its centre.
    const count = animations.length;
    const index = count > 1 ? Array.from(link.parentElement!.children).indexOf(link) : 0;
    const crossing = count > 1 ? ((index + 0.5) / count + tilt / 2) / (1 + tilt) : 0.5;
    return phase >= 0.24 + 0.13 * crossing && phase < 0.89 - 0.14 * crossing
      ? link.querySelector<HTMLImageElement>('img[aria-hidden]')!
      : link.querySelector('img')!;
  }

  if (win.IntersectionObserver && typeof win.HTMLImageElement.prototype.animate === 'function') {
    new win.IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      mostlyVisible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      if (visible === entry.isIntersecting) {
        updateHint(mostlyVisible);
        return;
      }
      visible = entry.isIntersecting;
      refresh();
    }, { threshold: [0, 0.5] }).observe(strip);
    portrait.addEventListener('change', () => updateHint(mostlyVisible));
    reduced.addEventListener('change', refresh);
    doc.addEventListener('visibilitychange', refresh);
  }
  const tools = strip.querySelector<HTMLElement>('.anatomy-tools')!;
  const diagram = tools.closest('figure')!.querySelector<HTMLAnchorElement>('.shot')!;
  const colors = tools.querySelectorAll<HTMLButtonElement>('[data-color]');
  for (const button of colors) {
    button.addEventListener('click', () => {
      const color = button.dataset.color;
      if (color === 'auto') delete diagram.dataset.color;
      else diagram.dataset.color = color;
      colors.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
      refresh();
      diagram.href = still(diagram).src;
    });
  }
  tools.querySelector('button[data-enlarge]')!.addEventListener('click', () => diagram.click());
  tools.hidden = false;
  return { refresh, still };
}

/** Native links remain usable without scripting, including full-resolution zoom. */
export function enhanceWorkspace(root: HTMLElement): void {
  const nav = root.querySelector('nav')!;
  const buttons = Array.from(nav.querySelectorAll('button'));
  const strip = root.querySelector<HTMLElement>('.views')!;
  const views = Array.from(strip.querySelectorAll('figure'), (figure) => ({
    figure, links: Array.from(figure.querySelectorAll<HTMLAnchorElement>('.shot')),
  }));
  const phoneViews = root.querySelector<HTMLElement>('.phone-choices')!;
  const choices = Array.from(phoneViews.querySelectorAll('button'));
  const dialog = root.querySelector('dialog')!;
  const narrow = root.ownerDocument.defaultView!.matchMedia('(max-width: 750px)');
  const motion = appearance(strip, dialog);
  let current = 0;
  let shot = 0;

  function select(index: number, position = 0) {
    current = (index + views.length) % views.length;
    shot = position;
    views.forEach(({ figure, links }, i) => {
      figure.hidden = i !== current;
      const button = buttons[i];
      button.setAttribute('aria-pressed', String(i === current));
      links.forEach((link, j) => { link.hidden = narrow.matches && i === current && j !== shot; });
    });
    phoneViews.hidden = !narrow.matches || views[current].links.length < 2;
    choices.forEach((choice, i) => choice.setAttribute('aria-pressed', String(i === shot)));
    motion.refresh();
  }

  function step(direction: number) {
    const next = shot + direction;
    if (narrow.matches && next >= 0 && next < views[current].links.length) {
      select(current, next);
    } else {
      const index = (current + direction + views.length) % views.length;
      select(index, narrow.matches && direction < 0 ? Math.max(0, views[index].links.length - 1) : 0);
    }
  }

  narrow.addEventListener('change', () => select(current, shot));
  buttons.forEach((button, i) => button.addEventListener('click', () => {
    if (i !== current) select(i);
  }));
  choices.forEach((button, i) => button.addEventListener('click', () => select(current, i)));
  nav.addEventListener('keydown', (event) => {
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: views.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    select(target[event.key as keyof typeof target]);
    buttons[current].focus();
  });
  strip.addEventListener('keydown', (event) => {
    if (!narrow.matches || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    if ((event.target as Element).closest('.anatomy-tools')) return;
    if (phoneViews.contains(event.target as Node)) {
      event.preventDefault();
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      select(current, (shot + direction + choices.length) % choices.length);
      choices[shot].focus();
      return;
    }
    event.preventDefault();
    step(event.key === 'ArrowRight' ? 1 : -1);
    (views[current].links[shot] ?? buttons[current]).focus();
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
    if (Math.abs(dx) > Math.max(50, Math.abs(dy))) step(dx < 0 ? 1 : -1);
  });

  let opener: HTMLAnchorElement | undefined;
  for (const { links } of views) {
    links.forEach((link, index) => {
      link.addEventListener('focus', () => { shot = index; });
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
        dialog.querySelector('a')!.href = photo.src;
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
    }
    motion.refresh();
  });
  const selectEditor = () => {
    const index = views.findIndex(({ figure }) => figure.id && `#${figure.id}` === root.ownerDocument.location.hash);
    if (index >= 0) select(index);
  };
  select(0);
  selectEditor();
  root.ownerDocument.defaultView!.addEventListener('hashchange', selectEditor);
  nav.hidden = false;
}
