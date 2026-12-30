import type { AssistantMessageEvent } from '@earendil-works/pi-ai';

/** A cancelled caller must not wait for RPC headers, or leave a late body open. */
export async function awaitModelResponse(pending: Promise<Response>, signal: AbortSignal) {
  const response = Promise.resolve(pending);
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    const value = await Promise.race([response, cancelled]);
    signal.throwIfAborted();
    return value;
  } catch (error) {
    if (signal.aborted) void response.then(value => value.body?.cancel()).catch(() => undefined);
    throw error;
  } finally { signal.removeEventListener('abort', abort); }
}

/** Workerd RPC carries byte streams. Only the Activity can commit the final Pi
 * event. Neither a partial nor an upstream close is a successful settlement. */
export function modelEventResponse(events: AsyncIterator<AssistantMessageEvent>, signal: AbortSignal,
  commit: (wire: string) => Promise<void>, fail: (cancelled: boolean) => Promise<void>) {
  const encoder = new TextEncoder();
  let finished = false;
  let abort: () => void;
  const finish = () => {
    finished = true;
    signal.removeEventListener('abort', abort);
  };
  const refuse = async (controller: ReadableByteStreamController) => {
    if (finished) return;
    finish();
    try { await fail(signal.aborted); }
    finally { controller.error(new Error('Protected generation failed')); }
  };
  return new Response(new ReadableStream({
    type: 'bytes',
    start(controller) {
      abort = () => { void refuse(controller).catch(() => undefined); };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        const next = await events.next();
        if (finished) return;
        if (next.done || next.value.type === 'error') throw new Error('Missing model outcome');
        const wire = JSON.stringify(next.value);
        if (next.value.type === 'done') {
          await commit(wire);
          if (finished) return;
          finish();
          controller.enqueue(encoder.encode(`${wire}\n`));
          controller.close();
        } else controller.enqueue(encoder.encode(`${wire}\n`));
      } catch { await refuse(controller); }
    },
    async cancel() {
      if (finished) return;
      finish();
      await fail(true);
    },
  }));
}

/** Private event framing only. Pi, not the bridge, parses provider SSE. */
export async function readModelEvents(pending: Response | Promise<Response>, emit: (event: AssistantMessageEvent) => void,
  signal?: AbortSignal) {
  const response = signal ? await awaitModelResponse(Promise.resolve(pending), signal) : await pending;
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('Model authority unavailable');
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) throw new Error('Missing model settlement');
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const event = JSON.parse(buffer.slice(0, end)) as AssistantMessageEvent;
        buffer = buffer.slice(end + 1);
        signal?.throwIfAborted();
        emit(event);
        if (event.type === 'done') return event.message;
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
