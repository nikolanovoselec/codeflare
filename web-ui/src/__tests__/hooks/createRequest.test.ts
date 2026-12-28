import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, describe, expect, it } from 'vitest';
import { createRequest } from '../../hooks/createRequest';

function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let dispose: () => void;
afterEach(() => dispose());

function setup() {
  const pending: ReturnType<typeof deferred>[] = [];
  const committed: string[] = [];
  const result = createRoot(stop => {
    dispose = stop;
    const [key, setKey] = createSignal<string | null>('');
    const request = createRequest(key, () => {
      const next = deferred();
      pending.push(next);
      return next.promise;
    }, value => committed.push(value));
    return { request, setKey };
  });
  flush();
  return { ...result, pending, committed };
}

describe('explicit request state', () => {
  it('loads the empty first cursor, retains data during refresh and retries after failure', async () => {
    const { request, pending } = setup();
    expect(request.loading()).toBe(true);
    pending[0].resolve('first');
    await pending[0].promise;
    flush();
    const refresh = request.refetch();
    flush();
    expect(request.data()).toBe('first');
    expect(request.loading()).toBe(true);
    pending[1].reject(new Error('offline'));
    expect(await refresh).toBeUndefined();
    flush();
    expect(request.loading()).toBe(false);
    expect(request.failed()).toBe(true);
    expect(request.data()).toBeUndefined();
    const retry = request.refetch();
    pending[2].resolve('new');
    expect(await retry).toBe('new');
    flush();
    expect(request.failed()).toBe(false);
    expect(request.data()).toBe('new');
  });

  it('never commits or returns a superseded response, even for the same key', async () => {
    const { request, pending, committed } = setup();
    const older = request.refetch();
    const newer = request.refetch();
    pending[2].resolve('current');
    expect(await newer).toBe('current');
    pending[1].resolve('obsolete');
    expect(await older).toBeUndefined();
    pending[0].reject(new Error('late failure'));
    await pending[0].promise.catch(() => undefined);
    flush();
    expect(committed).toEqual(['current']);
    expect(request.data()).toBe('current');
    expect(request.failed()).toBe(false);
  });

  it('disables a cleared selection and ignores completion after disposal', async () => {
    const { request, pending, committed, setKey } = setup();
    flush(() => setKey(null));
    expect(request.loading()).toBe(false);
    expect(await request.refetch()).toBeUndefined();
    pending[0].resolve('cleared');
    await pending[0].promise;
    flush(() => setKey('next'));
    expect(request.loading()).toBe(true);
    dispose();
    pending[1].resolve('disposed');
    await pending[1].promise;
    expect(committed).toEqual([]);
  });
});
