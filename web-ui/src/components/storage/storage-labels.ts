// One observer per list: a cached panel or a row below the fold must not
// spend its two-second reading delay while the user cannot see it.
export function createStorageLabelObserver() {
  const timers = new Map<Element, number | undefined>();
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      if (!timers.has(target)) continue;
      window.clearTimeout(timers.get(target));
      timers.set(target, undefined);
      if (!isIntersecting || intersectionRatio < 0.5) continue;

      target.scrollLeft = 0;
      timers.set(target, window.setTimeout(() => {
        const end = target.scrollWidth - target.clientWidth;
        if (end <= 0) return;
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        target.scrollTo({ left: end, behavior: reduced ? 'auto' : 'smooth' });
      }, 2_000));
    }
  }, { threshold: 0.5 });

  return (label: HTMLElement) => {
    timers.set(label, undefined);
    observer.observe(label);
    return () => {
      observer.unobserve(label);
      window.clearTimeout(timers.get(label));
      timers.delete(label);
    };
  };
}
