import type { AssistantMessage, AssistantMessageEvent, ToolCallArgumentsStream } from '@earendil-works/pi-ai';

// Pi's partial is a shared live message, not a snapshot. It can already contain
// later deltas when a queued start is read. Send block metadata only at its
// boundaries and keep the original terminal event as the sole replay receipt.
function modelFrame(event: Exclude<AssistantMessageEvent, { type: 'error' }>) {
  if (event.type === 'done') return event;
  if (event.type === 'start') return { type: 'start' as const, partial: { ...event.partial, content: [], stopReason: 'pending' as const } };
  const { partial, ...frame } = event;
  const block = partial.content[frame.contentIndex];
  switch (frame.type) {
    case 'toolcall_start':
      if (block?.type !== 'toolCall') throw Error('Missing tool call');
      return { ...frame, block: { type: 'toolCall' as const, id: block.id, name: block.name,
        namespace: block.namespace, thoughtSignature: block.thoughtSignature, arguments: {} } };
    case 'thinking_start':
      return { ...frame, block: block?.type === 'thinking' && block.redacted ? block : undefined };
    case 'thinking_end':
      return { ...frame, signature: block?.type === 'thinking' ? block.thinkingSignature : undefined };
    case 'text_end':
      return { ...frame, signature: block?.type === 'text' ? block.textSignature : undefined };
    default: return frame;
  }
}

// A credential (especially an Access JWT) can itself be longer than the
// answer. Match prefixes incrementally rather than rescanning a token-sized
// suffix on every delta. Each open block needs only one offset per secret.
function credentialPattern(secret: string) {
  const prefix = new Uint32Array(secret.length);
  const advance = (n: number, char: string) => {
    while (n && secret[n] !== char) n = prefix[n - 1];
    return secret[n] === char ? n + 1 : n;
  };
  for (let i = 1; i < secret.length; i++) prefix[i] = advance(prefix[i - 1], secret[i]);
  return (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      offset = advance(offset, text[i]);
      if (offset === secret.length) throw Error('Unsafe model response');
    }
    return offset;
  };
}

function frameWriter(secrets: readonly (string | undefined)[]) {
  const blocks = new Map<number, { raw: Uint32Array; decoded: Uint32Array; pending: string }>();
  let patterns: ReturnType<typeof credentialPattern>[] | undefined;
  return (event: Exclude<AssistantMessageEvent, { type: 'error' }>) => {
    const wire = JSON.stringify(modelFrame(event));
    if (secrets.some(secret => secret && wire.includes(secret))) throw Error('Unsafe model response');
    if ('delta' in event) {
      // Pi cannot emit until the transport has supplied its final credentials.
      patterns ??= secrets.flatMap(secret => secret ? [credentialPattern(secret)] : []);
      const state = blocks.get(event.contentIndex) ?? {
        raw: new Uint32Array(patterns.length), decoded: new Uint32Array(patterns.length), pending: '',
      };
      for (const [i, match] of patterns.entries()) state.raw[i] = match(state.raw[i], event.delta);
      if (event.type === 'toolcall_delta') {
        // Tool JSON can spell the same credential with escaped characters.
        // Carry only an incomplete escape across fragments, never the arguments.
        const piece = state.pending + event.delta;
        state.pending = '';
        const decoded = piece.replace(/\\(u[\da-fA-F]{4}|["\\/bfnrt])|\\(?:u[\da-fA-F]{0,3})?$/g, (escape, complete) => {
          if (complete) return JSON.parse(`"${escape}"`);
          state.pending = escape;
          return '';
        });
        for (const [i, match] of patterns.entries()) state.decoded[i] = match(state.decoded[i], decoded);
      }
      blocks.set(event.contentIndex, state);
    } else if ('contentIndex' in event) blocks.delete(event.contentIndex);
    return wire;
  };
}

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
  commit: (wire: string) => Promise<void>, fail: (cancelled: boolean) => Promise<void>,
  secrets: readonly (string | undefined)[]) {
  const encodeFrame = frameWriter(secrets);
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
        const wire = encodeFrame(next.value);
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
  let partial: AssistantMessage | undefined;
  const tools = new Map<number, ToolCallArgumentsStream>();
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
        const frame = JSON.parse(buffer.slice(0, end)) as ReturnType<typeof modelFrame>;
        buffer = buffer.slice(end + 1);
        signal?.throwIfAborted();
        if (frame.type === 'start') {
          partial = frame.partial;
          emit(frame);
          continue;
        }
        if (!partial) throw Error('Missing model start');
        if (frame.type === 'done') { emit(frame); return frame.message; }
        const { contentIndex } = frame;
        const next = partial.content.length;
        if (!Number.isInteger(contentIndex) || contentIndex < 0
          || (frame.type.endsWith('_start') ? contentIndex !== next : contentIndex >= next)) throw Error('Invalid model block');
        const block = partial.content[contentIndex];
        switch (frame.type) {
          case 'text_start': partial.content.push({ type: 'text', text: '' }); break;
          case 'thinking_start': partial.content.push(frame.block ?? { type: 'thinking', thinking: '' }); break;
          case 'toolcall_start': {
            const { ToolCallArgumentsStream } = await import('@earendil-works/pi-ai');
            signal?.throwIfAborted();
            tools.set(contentIndex, new ToolCallArgumentsStream());
            partial.content.push(frame.block);
            break;
          }
          case 'text_delta':
            if (block?.type !== 'text') throw Error('Missing text block');
            block.text += frame.delta;
            break;
          case 'thinking_delta':
            if (block?.type !== 'thinking') throw Error('Missing reasoning block');
            block.thinking += frame.delta;
            break;
          case 'toolcall_delta': {
            const args = tools.get(contentIndex);
            if (block?.type !== 'toolCall' || !args) throw Error('Missing tool block');
            block.arguments = args.append(frame.delta);
            break;
          }
          case 'text_end':
            if (block?.type !== 'text') throw Error('Missing text block');
            block.text = frame.content;
            if (frame.signature !== undefined) block.textSignature = frame.signature;
            break;
          case 'thinking_end':
            if (block?.type !== 'thinking') throw Error('Missing reasoning block');
            block.thinking = frame.content;
            if (frame.signature !== undefined) block.thinkingSignature = frame.signature;
            break;
          case 'toolcall_end':
            if (block?.type !== 'toolCall') throw Error('Missing tool block');
            partial.content[contentIndex] = frame.toolCall;
            tools.delete(contentIndex);
            break;
          default: throw Error('Invalid model event');
        }
        if ('delta' in frame || 'toolCall' in frame) emit({ ...frame, partial });
        else if ('content' in frame) emit({ type: frame.type, contentIndex, content: frame.content, partial });
        else emit({ type: frame.type, contentIndex, partial });
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
