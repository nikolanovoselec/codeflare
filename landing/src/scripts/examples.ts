/** Narrative gates share one timeline: each row enters once per cycle, then
 * the complete example remains readable for four seconds. No DOM reordering. */
export function watchExample(gate: HTMLElement) {
  const rows = Array.from(gate.querySelectorAll<HTMLElement>('.gate-step'));
  const stagger = gate.classList.contains('memory-gate') ? 1600 : 1150;
  const duration = (rows.length - 1) * stagger + 500 + 4000;
  const animations: Animation[] = [];
  return (visible: boolean, reduced = false) => {
    if (reduced) {
      for (const animation of animations.splice(0)) animation.cancel();
      return;
    }
    if (!visible || animations.length) {
      for (const animation of animations) {
        if (visible) animation.play();
        else animation.pause();
      }
      return;
    }
    if (!rows[0]?.animate) return;
    rows.forEach((row, i) => {
      const start = i * stagger;
      const hidden = { opacity: 0, transform: 'translateY(7px)' };
      const shown = { opacity: 1, transform: 'translateY(0)' };
      animations.push(row.animate([
        { ...hidden, offset: 0 },
        { ...hidden, offset: start / duration, easing: 'ease-out' },
        { ...shown, offset: (start + 500) / duration },
        { ...shown, offset: 1 },
      ], { duration, iterations: Infinity }));
    });
  };
}

export function observeExample(gate: HTMLElement) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const update = watchExample(gate);
  let visible = false;
  const sync = () => update(visible && !document.hidden, motion.matches);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  observer.observe(gate);
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener('change', sync);
}
