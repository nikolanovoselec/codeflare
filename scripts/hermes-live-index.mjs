// Installed beside Hermes's stock lifecycle handler by the image preparer.
import { Worker } from 'node:worker_threads';

export function createLiveIndex(database, onError) {
  let worker, timer, pending, active, closed = false;

  function dispatch() {
    timer = undefined;
    if (!pending || active) return;
    const job = pending;
    pending = undefined;
    try {
      if (!worker) {
        worker = new Worker(new URL('./codeflare-live-index-worker.mjs', import.meta.url), { execArgv: [] });
        const owned = worker;
        worker.on('message', ({ error }) => {
          if (worker !== owned) return;
          finish(error);
        });
        worker.on('error', () => {
          if (worker !== owned) return;
          worker = undefined;
          finish('worker failed');
        });
        worker.on('exit', () => {
          if (worker !== owned) return;
          worker = undefined;
          finish('worker exited');
        });
      }
      active = Promise.withResolvers();
      worker.ref();
      worker.postMessage({ ...job, database });
    } catch {
      finish('worker could not start');
    }
  }

  function finish(error) {
    if (error) onError(error);
    active?.resolve();
    active = undefined;
    worker?.unref();
    if (pending && !closed) schedule();
  }

  function schedule() {
    if (!active && !timer) timer = setTimeout(dispatch, 50).unref();
  }

  return {
    enqueue(input, sessionId) {
      if (!closed && input && sessionId) {
        pending = { input, sessionId };
        schedule();
      }
    },
    async close(input, sessionId) {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      if (input && sessionId) pending = { input, sessionId };
      let deadline;
      async function drain() {
        if (active) await active.promise;
        if (pending) {
          dispatch();
          await active?.promise;
        }
      }
      try {
        await Promise.race([drain(), new Promise(resolve => { deadline = setTimeout(resolve, 5000); })]);
      } finally {
        clearTimeout(deadline);
        pending = undefined;
        const owned = worker;
        worker = undefined;
        active?.resolve();
        active = undefined;
        if (owned) await owned.terminate();
      }
    },
  };
}
