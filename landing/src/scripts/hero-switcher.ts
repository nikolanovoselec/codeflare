const PRODUCT_MS = 10_000;

/** Enhance the two static, independently readable product headers in place. */
export function enhanceHeroSwitcher(root: HTMLElement): void {
  if (typeof IntersectionObserver === 'undefined') return;
  const doc = root.ownerDocument;
  const controls = root.querySelector<HTMLElement>('.hero-switch')!;
  const buttons = Array.from(controls.querySelectorAll('button'));
  const panels = buttons.map(button => doc.getElementById(button.getAttribute('aria-controls')!)!);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let current = Math.max(0, panels.findIndex(panel => `#${panel.id}` === doc.location.hash));
  let paused = false;
  let visible = false;
  let hovered: Element | null = null;
  let elapsed = 0;
  let started = 0;
  let frame: number | undefined;

  function paint(ms: number) {
    buttons[current].style.setProperty('--hero-progress', `${Math.min(ms / PRODUCT_MS, 1) * 100}%`);
  }

  function tick() {
    const ms = elapsed + (performance.now() - started);
    if (ms >= PRODUCT_MS) {
      select((current + 1) % buttons.length);
      return;
    }
    paint(ms);
    frame = requestAnimationFrame(tick);
  }

  // Sample the clock at the event, not the last painted frame. Visibility and
  // CTA interaction are temporary holds, independent of the visitor's pause.
  function stop() {
    if (frame === undefined) return;
    elapsed += performance.now() - started;
    cancelAnimationFrame(frame);
    frame = undefined;
  }

  function syncClock() {
    stop();
    paint(elapsed);
    const panel = panels[current];
    if (paused || motion.matches || doc.hidden || !visible ||
        panel.contains(hovered) || panel.contains(doc.activeElement)) return;
    started = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function render() {
    buttons.forEach((button, index) => {
      const active = index === current;
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-disabled', String(active && motion.matches));
      button.toggleAttribute('data-paused', active && paused);
      panels[index].toggleAttribute('inert', !active);
      panels[index].setAttribute('aria-hidden', String(!active));
      if (active && !motion.matches) {
        button.title = paused ? 'Paused. Resume automatic switching' : 'Pause automatic switching';
        button.setAttribute('aria-description', button.title);
      } else {
        button.removeAttribute('title');
        button.removeAttribute('aria-description');
      }
    });
    syncClock();
  }

  function select(index: number) {
    if (index === current) return;
    if (panels[current].contains(doc.activeElement)) buttons[index].focus();
    stop();
    current = index;
    elapsed = 0;
    // Do not fade the second, previously stacked header over the first on load.
    root.classList.add('has-switched');
    render();
  }

  buttons.forEach((button, index) => {
    button.addEventListener('click', () => {
      if (index !== current) return select(index);
      if (motion.matches) return;
      stop();
      paused = !paused;
      render();
    });
    button.addEventListener('keydown', event => {
      const target = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 };
      if (!Object.hasOwn(target, event.key)) return;
      event.preventDefault();
      const next = (target[event.key as keyof typeof target] + buttons.length) % buttons.length;
      buttons[next].focus();
      select(next);
    });
  });

  for (const link of root.querySelectorAll('a')) {
    link.addEventListener('focus', syncClock);
    link.addEventListener('blur', syncClock);
    link.addEventListener('pointerenter', () => {
      hovered = link;
      syncClock();
    });
    link.addEventListener('pointerleave', () => {
      hovered = null;
      syncClock();
    });
  }

  doc.addEventListener('visibilitychange', syncClock);
  motion.addEventListener('change', render);
  const observer = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    syncClock();
  });
  observer.observe(root);
  render();
  controls.hidden = false;
}
