import { Show, createEffect, createSignal, type Component } from 'solid-js';
import { z } from 'zod';
import { ApiError, baseFetch } from '../api/fetch-helper';
import '../styles/operator-notifications.css';

const count = z.number().int().nonnegative().safe();
const schema = z.strictObject({ runs: count, updates: count, changes: count, submissions: count.optional() });
type Counts = z.infer<typeof schema>;

/** Only this small projection follows external changes. Never refresh a user's list, editor or
 * selected run in the background. Each mounted owner has a separate, abortable lifetime. */
export function createOperatorNotifications(enabled: () => boolean) {
  const [counts, setCounts] = createSignal<Counts>();
  let refresh = () => {};
  createEffect(enabled, visible => {
    setCounts(undefined);
    if (!visible) return;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => { clearTimeout(timer); pending?.abort(); pending = undefined; };
    const load = async () => {
      stop();
      if (document.hidden) return;
      const request = new AbortController();
      pending = request;
      try {
        const url = new URL('/api/operator-activities/notifications/counts', location.origin);
        const result = await baseFetch<Counts>(url.href, { method: 'GET', cache: 'no-store', signal: request.signal },
          { credentials: 'same-origin', schema });
        if (pending === request) setCounts(result);
      } catch (error) {
        if (pending === request) {
          // A denied read must not fall back to a previously authorized activity snapshot.
          const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
          setCounts(previous => denied || previous ? { runs: 0, updates: 0, changes: 0 } : undefined);
        }
      } finally {
        if (pending === request) {
          pending = undefined;
          timer = setTimeout(load, 60_000);
        }
      }
    };
    refresh = () => { void load(); };
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      stop();
      document.removeEventListener('visibilitychange', refresh);
      refresh = () => {};
    };
  });
  return { counts, refresh: () => refresh() };
}

export const notificationDescription = (value: number) => value ? `${value} notification${value === 1 ? '' : 's'}` : undefined;
export const OperatorBadge: Component<{ count: number }> = props => <Show when={props.count > 0}>
  <span class="operator-notification-count" aria-hidden="true">{props.count}</span>
</Show>;
