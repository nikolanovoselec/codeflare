// Share both observers across the list. Only visible labels track width.
export function createStorageLabelObserver() {
  const labels = new Map<Element, { width: number; timer: number } | undefined>();

  function schedule(target: Element) {
    const width = target.clientWidth;
    const previous = labels.get(target);
    if (previous?.width === width) return;
    window.clearTimeout(previous?.timer);
    target.scrollLeft = 0;
    const timer = window.setTimeout(() => {
      const end = target.scrollWidth - target.clientWidth;
      if (end <= 0) return;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      target.scrollTo({ left: end, behavior: reduced ? 'auto' : 'smooth' });
    }, 2_000);
    labels.set(target, { width, timer });
  }

  // Selection checkboxes can narrow a label without changing its intersection.
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (labels.get(target)) schedule(target);
    }
  });

  function hide(target: Element) {
    resize.unobserve(target);
    window.clearTimeout(labels.get(target)?.timer);
    labels.set(target, undefined);
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      if (!labels.has(target)) continue;
      if (!isIntersecting || intersectionRatio < 0.5) {
        hide(target);
        continue;
      }
      schedule(target);
      resize.observe(target);
    }
  }, { threshold: 0.5 });

  return (label: HTMLElement) => {
    labels.set(label, undefined);
    observer.observe(label);
    return () => {
      observer.unobserve(label);
      hide(label);
      labels.delete(label);
    };
  };
}
