import { flush, getOwner, type StoreSetter } from 'solid-js';

// Imperative store callers read nested proxies, persist tabs and decide socket
// ownership in the same turn. Solid 2's latest() still serves the committed
// frame before a flush. Publish once, after all nested draft writes finish.
// Owned callbacks (notably onSettled) run in Solid's own non-reentrant drain.
let publishing = false;
export function publishStore(write: () => void): void {
  if (publishing || getOwner()) {
    write();
    return;
  }
  publishing = true;
  try {
    write();
    flush();
  } finally {
    publishing = false;
  }
}

export function synchronousSetter<T>(set: StoreSetter<T>): StoreSetter<T> {
  return update => publishStore(() => set(update));
}
