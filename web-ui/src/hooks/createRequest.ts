import { createEffect, createMemo, createSignal, onCleanup } from 'solid-js';

// Unlike a silent memo refresh, these views need explicit pending state and an
// awaitable result. Only the current request may update shared state or callers.
export function createRequest<K, T>(source: () => K | null, fetchData: (key: K) => Promise<T>, commit?: (data: T) => void,
  retainOnRefreshError?: (error: unknown) => boolean) {
  const key = createMemo<K | null>(() => source());
  const [data, setData] = createSignal<T>();
  const [loading, setLoading] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  let generation = 0;
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function load(value: K | null): Promise<T | undefined> {
    if (disposed) return;
    const request = ++generation;
    setFailed(false);
    setLoading(value !== null);
    if (value === null) return;
    const current = () => !disposed && request === generation && key() === value;
    try {
      const result = await fetchData(value);
      if (!current()) return;
      commit?.(result);
      setData(() => result);
      return result;
    } catch (error) {
      if (!current()) return;
      if (!retainOnRefreshError?.(error)) setData(undefined);
      setFailed(true);
    } finally {
      if (current()) setLoading(false);
    }
  }

  createEffect<K | null>(key, value => {
    setData(undefined);
    void load(value);
  });
  function invalidate() {
    ++generation;
    setData(undefined); setFailed(true); setLoading(false);
  }
  return { data, loading, failed, invalidate, refetch: () => load(key()) };
}
