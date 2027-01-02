import { Show, createEffect, createSignal, onCleanup, type Component } from 'solid-js';
import { mdiCheckAll } from '@mdi/js';
import Icon from './Icon';
import { z } from 'zod';
import { ApiError, baseFetch } from '../api/fetch-helper';
import '../styles/operator-notifications.css';

const count = z.number().int().nonnegative().safe();
const schema = z.strictObject({ runs: count, updates: count, changes: count, submissions: count.optional(),
  runReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional() });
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
        const result = await baseFetch<Counts>(url.href, { method: 'GET', cache: 'no-store', signal: request.signal,
          headers: { 'X-Operator-Run-Receipt': '1' } },
          { credentials: 'same-origin', schema });
        if (pending === request) setCounts(result);
      } catch (error) {
        if (pending === request) {
          // A denied read must not fall back to a previously authorized activity snapshot.
          const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
          if (denied) setCounts({ runs: 0, updates: 0, changes: 0 });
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
  const markRead = async (receipt: string) => {
    try {
      await baseFetch('/api/operator-activities/notifications/read', { method: 'POST', body: JSON.stringify({ receipt }) },
        { credentials: 'same-origin', schema: z.strictObject({ marked: z.literal(true) }) });
      setCounts(previous => previous?.runReceipt === receipt ? { ...previous, runs: 0, runReceipt: undefined } : previous);
    } finally { refresh(); }
  };
  return { counts, refresh: () => refresh(), markRead };
}

export const MarkRunsRead: Component<{ notifications: ReturnType<typeof createOperatorNotifications>;
  returnFocus: () => void; disabled?: boolean }> = props => {
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal('');
  const [done, setDone] = createSignal(false);
  let mounted = true;
  onCleanup(() => { mounted = false; });
  const receipt = () => props.notifications.counts()?.runReceipt;
  const mark = async (button: HTMLButtonElement) => {
    const current = receipt();
    if (!current || saving() || props.disabled) return;
    setSaving(true); setError(''); setDone(false);
    const focused = document.activeElement === button;
    try {
      await props.notifications.markRead(current);
      if (!mounted) return;
      setDone(true);
      if (focused && (document.activeElement === document.body || document.activeElement === button)) props.returnFocus();
    } catch (cause) {
      if (mounted) setError(cause instanceof ApiError && cause.status === 409
        ? 'Run notifications changed. Check the latest count and try again.'
        : 'Could not confirm read status. Refresh and try again.');
    } finally { if (mounted) setSaving(false); }
  };
  return <>
    <Show when={receipt()}>
      <button type="button" class="admin-secondary-button operator-mark-read" aria-disabled={saving() ? 'true' : undefined}
        disabled={props.disabled} aria-description="Marks all run notifications across all pages as read. Runs and history stay unchanged."
        onClick={event => void mark(event.currentTarget)}><Icon path={mdiCheckAll} size={17} aria-hidden="true" />
        {saving() ? 'Marking as read…' : 'Mark all as read'}</button>
    </Show>
    <Show when={error()}><small class="operator-read-error" role="alert">{error()}</small></Show>
    <Show when={done() && !receipt()}><small class="operator-read-status" role="status">Run notifications marked as read.</small></Show>
  </>;
};

export const notificationDescription = (value: number) => value ? `${value} notification${value === 1 ? '' : 's'}` : undefined;
export const OperatorBadge: Component<{ count: number }> = props => <Show when={props.count > 0}>
  <span class="operator-notification-count" aria-hidden="true">{props.count}</span>
</Show>;
