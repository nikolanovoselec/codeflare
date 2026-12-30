import { readBoundedResponse } from '../lib/bounded-stream';
import type { ConfiguredDispatcherInference } from './dispatcher-owner-inference';
import { validateNativePiEgress } from './native-pi-profile';

/** Inspect a bounded copy of the exact request Pi built. The caller retains the
 * original bytes, including Codex SSE compression, for the one permitted send. */
export async function inspectNativeRequest(request: Request, selection: ConfiguredDispatcherInference,
  limit: number, signal: AbortSignal): Promise<boolean> {
  if (selection.source !== 'pi-native' || request.method !== 'POST' || request.headers.has('cookie')) return false;
  const encoding = request.headers.get('content-encoding');
  if (encoding === null) return validateNativePiEgress(request, selection, limit, signal, 'dispatcher');
  if (encoding !== 'zstd' || selection.api !== 'openai-codex-responses') return false;
  const bytes = await readBoundedResponse(new Response(request.clone().body), limit, 'Native request', signal);
  let inspection: Uint8Array;
  // Use the same public Node zstd implementation as Pi, with bounded streaming
  // inspection and destruction on cancellation; never rewrite the outgoing bytes.
  const { createZstdDecompress } = await import('node:zlib');
  const { Readable } = await import('node:stream');
  if (typeof createZstdDecompress !== 'function') return false;
  const decoder = createZstdDecompress();
  const abort = () => { decoder.destroy(new Error('Native request inspection cancelled')); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    // Node's web-stream type lacks Workerd's extra BYOB declarations;
    // Response consumes only the shared standard ReadableStream contract.
    const output = Readable.toWeb(decoder) as unknown as ReadableStream<Uint8Array>;
    decoder.end(bytes);
    inspection = await readBoundedResponse(new Response(output), limit, 'Native request inspection', signal);
  } finally { signal.removeEventListener('abort', abort); decoder.destroy(); }
  const headers = new Headers(request.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return validateNativePiEgress(new Request(request.url, { method: 'POST', headers, body: inspection, signal }),
    selection, limit, signal, 'dispatcher');
}
