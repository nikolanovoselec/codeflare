// Installed beside Hermes's stock lifecycle handler by the image preparer.
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

export function createLiveIndex(database, onError) {
  let worker, timer, pending, active, stopped = false, closing;

  function dispatch() {
    timer = undefined;
    if (!pending || active) return;
    const job = pending;
    pending = undefined;
    active = { ...Promise.withResolvers(), job };
    try {
      if (!worker) {
        worker = new Worker(new URL('./codeflare-live-index-worker.mjs', import.meta.url), { execArgv: [] });
        const owned = worker;
        worker.on('message', response => {
          if (worker === owned) finish(response);
        });
        let failed = false;
        worker.on('error', () => { failed = true; });
        worker.on('exit', () => {
          if (worker !== owned) return;
          worker = undefined;
          // An error precedes exit. Settle only after the dead worker can
          // no longer receive a pending final job.
          if (active) finish({ error: failed ? 'worker failed' : 'worker exited', retry: true });
        });
      }
      worker.ref();
      worker.postMessage({ input: job.input, sessionId: job.sessionId, database });
    } catch {
      finish({ error: 'worker could not start' });
    }
  }

  function finish({ error, retry }) {
    const current = active;
    if (!current) return;
    const { job } = current;
    if (retry && job.attempt === 0) {
      pending ??= { ...job, attempt: 1 };
    } else if (error) {
      onError(error);
    }
    active = undefined;
    current.resolve();
    worker?.unref();
    if (!stopped) schedule();
  }

  function schedule() {
    if (!active && !timer && pending) timer = setTimeout(dispatch, pending.attempt ? 125 : 50).unref();
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = undefined;
  }

  async function close(input, sessionId) {
    stop();
    if (input && sessionId) pending = { input, sessionId, attempt: 0 };
    let deadline;
    const abort = new AbortController();
    async function drain() {
      while (!abort.signal.aborted && (active || pending)) {
        if (!active && pending?.attempt) {
          await sleep(125, undefined, { signal: abort.signal }).catch(() => {});
        }
        if (abort.signal.aborted) return;
        if (!active) dispatch();
        await active?.promise;
      }
    }
    try {
      const timedOut = await Promise.race([drain(), new Promise(resolve => { deadline = setTimeout(resolve, 5000, true); })]);
      if (timedOut) onError('worker drain timed out');
    } finally {
      abort.abort();
      clearTimeout(deadline);
      pending = undefined;
      const owned = worker;
      worker = undefined;
      active?.resolve();
      active = undefined;
      // The timeout bounds the drain, not ownership: never hand off before
      // the old SQLite writer has actually exited.
      if (owned) await owned.terminate();
    }
  }

  return {
    enqueue(input, sessionId) {
      if (!stopped && input && sessionId) {
        pending = { input, sessionId, attempt: 0 };
        schedule();
      }
    },
    stop,
    close: (input, sessionId) => closing ??= close(input, sessionId),
  };
}
