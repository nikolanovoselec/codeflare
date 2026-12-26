const PRODUCT_MS = 10_000;
const LINE_FADE_MS = 180;

/** Enhance the two static, independently readable product headers in place. */
export function enhanceHeroSwitcher(root: HTMLElement): void {
  if (typeof IntersectionObserver === 'undefined') return;
  const doc = root.ownerDocument;
  const control = root.querySelector<HTMLButtonElement>('.hero-progress')!;
  const line = control.querySelector('span')!;
  const controls = root.querySelector<HTMLElement>('.hero-controls')!;
  const pause = controls.querySelector<HTMLButtonElement>('[data-hero-pause]')!;
  const panels = Array.from(root.querySelectorAll<HTMLElement>('.hero-panels > header'));
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const linkedPanel = () => panels.findIndex(panel => `#${panel.id}` === doc.location.hash);
  let current = Math.max(0, linkedPanel());
  let paused = false;
  let visible = false;
  let hovered: Element | null = null;
  let elapsed = 0;
  let started = 0;
  let frame: number | undefined;

  function paint(ms: number) {
    // Manual selection while paused resets the clock but must leave a visible target.
    const manual = motion.matches || (paused && ms === 0);
    const progress = manual ? 1 : Math.min(ms / (PRODUCT_MS - LINE_FADE_MS), 1);
    const opacity = motion.matches || paused ? 1 : Math.min((PRODUCT_MS - ms) / LINE_FADE_MS, 1);
    line.style.transform = `scaleX(${progress})`;
    line.style.opacity = String(opacity);
  }

  function tick() {
    const ms = elapsed + (performance.now() - started);
    if (ms >= PRODUCT_MS) {
      select((current + 1) % panels.length);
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
    panels.forEach((panel, index) => {
      panel.toggleAttribute('inert', index !== current);
      panel.setAttribute('aria-hidden', String(index !== current));
    });
    const nextLabel = current === 0 ? 'Show Inference Mesh' : 'Show Codeflare';
    const pauseLabel = paused ? 'Resume automatic switching' : 'Pause automatic switching';
    control.setAttribute('aria-label', motion.matches ? nextLabel : pauseLabel);
    if (motion.matches && doc.activeElement === pause) control.focus();
    pause.hidden = motion.matches;
    pause.toggleAttribute('data-paused', paused);
    pause.setAttribute('aria-label', pauseLabel);
    syncClock();
  }

  function select(index: number) {
    if (index === current) return;
    if (panels[current].contains(doc.activeElement)) control.focus();
    stop();
    current = index;
    elapsed = 0;
    // Do not fade the second, previously stacked header over the first on load.
    root.classList.add('has-switched');
    render();
  }

  const toggle = () => {
    if (motion.matches) return select((current + 1) % panels.length);
    paused = !paused;
    render();
  };
  control.addEventListener('click', toggle);
  pause.addEventListener('click', toggle);
  control.addEventListener('keydown', event => {
    const target = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: panels.length - 1 };
    if (!Object.hasOwn(target, event.key)) return;
    event.preventDefault();
    select((target[event.key as keyof typeof target] + panels.length) % panels.length);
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

  doc.defaultView!.addEventListener('hashchange', () => {
    const index = linkedPanel();
    if (index >= 0) select(index);
  });
  doc.addEventListener('visibilitychange', syncClock);
  motion.addEventListener('change', render);
  const observer = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    syncClock();
  });
  observer.observe(root);
  render();
  control.hidden = false;
  controls.hidden = false;
}
