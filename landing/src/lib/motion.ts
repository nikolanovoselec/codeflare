/** Each animation owns one run and restores its resting state on cancellation. */
export function withMotion(start: () => () => void): void {
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let stop: (() => void) | undefined;
  const sync = () => {
    if (preference.matches) {
      stop?.();
      stop = undefined;
    } else {
      stop ??= start();
    }
  };
  preference.addEventListener('change', sync);
  sync();
}
