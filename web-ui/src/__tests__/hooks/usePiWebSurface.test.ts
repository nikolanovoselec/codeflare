import { createRoot } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createPiWebSurface } from '../../hooks/usePiWebSurface';
import type { PiWebStatus } from '../../api/pi-web';

const sessionId = 'abcdef1234567890';
const generation = 7;
const base = `/api/pi-web/${sessionId}/`;

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture(send: (action: string, body: Record<string, unknown>) => Response | Promise<Response>) {
  let next: PiWebStatus = { phase: 'active', surface: 'terminal' };
  const reads = vi.fn();
  const mutations: Array<{ action: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === `${base}_switch?generation=${generation}` && !init.method) { reads(); return Response.json(next); }
    expect(url.startsWith(base)).toBe(true);
    expect(init.credentials).toBe('same-origin');
    const action = url.slice(base.length);
    const body = JSON.parse(String(init.body));
    mutations.push({ action, body });
    return send(action, body);
  });
  return createRoot(dispose => ({ observer: createPiWebSurface(sessionId, generation), dispose, mutations, reads,
    status(value: PiWebStatus) { next = value; return Response.json(value); },
  }));
}

it('observes passively and sends only one switch with the exact pending request identity', async () => {
  const f = fixture((_, body): Response => f.status({ surface: 'terminal', target: 'chat',
    phase: 'waiting', requestId: body.requestId as string }));
  const { observer, mutations } = f;
  try {
    await vi.waitFor(() => expect(observer.status()?.phase).toBe('active'));
    observer.select('terminal');
    expect(mutations).toEqual([]);
    observer.select('chat');
    observer.select('chat');
    await vi.waitFor(() => expect(observer.status()?.phase).toBe('waiting'));
    const id = observer.status()?.requestId;
    expect(mutations).toEqual([{ action: '_switch', body: { generation, requestId: id, target: 'chat' } }]);
    f.status({ phase: 'complete', requestId: id, surface: 'chat', target: 'chat' });
    await observer.refresh();
    expect(observer.status()?.surface).toBe('chat');
    expect(observer.canRetry()).toBe(false);
    expect(mutations).toHaveLength(1);
  } finally { f.dispose(); }
});

it('REQ-AGENT-311 AC6: a refused Code switch unblocks the current Chat without a second request', async () => {
  const chatUrl = `${base}g/7/a/00000000-0000-4000-8000-000000000001/?view=chat`;
  const f = fixture((_, body): Response => f.status({ phase: 'failed', surface: 'chat', target: 'terminal',
    requestId: body.requestId as string, chatUrl }));
  const { observer, mutations } = f;
  try {
    f.status({ phase: 'active', surface: 'chat', chatUrl });
    await observer.refresh();
    await vi.waitFor(() => expect(observer.status()?.surface).toBe('chat'));
    observer.select('terminal');
    await vi.waitFor(() => expect(observer.status()?.phase).toBe('failed'));
    expect(observer.switchingTarget()).toBeUndefined();
    expect(observer.status()?.chatUrl).toBe(chatUrl);
    expect(observer.status()?.surface).toBe('chat');
    await observer.refresh();
    expect(mutations).toHaveLength(1);
  } finally { f.dispose(); }
});

it('retries a failed opening of Chat with the original target and request, then observes the confirmed writer', async () => {
  const f = fixture((_, body): Response => f.status({ surface: f.mutations.length === 1 ? null : 'chat', target: 'chat',
    phase: f.mutations.length === 1 ? 'failed' : 'complete', requestId: body.requestId as string }));
  const { observer, mutations } = f;
  try {
    await vi.waitFor(() => expect(observer.status()?.phase).toBe('active'));
    observer.select('chat');
    await vi.waitFor(() => expect(observer.canRetry()).toBe(true));
    observer.select('terminal');
    expect(mutations).toHaveLength(1);
    observer.retry();
    await vi.waitFor(() => expect(observer.status()?.surface).toBe('chat'));
    expect(mutations).toEqual([mutations[0], mutations[0]]);
    expect(observer.canRetry()).toBe(false);
  } finally { f.dispose(); }
});

it.each([[409, 'The Pi switch was not accepted.', false], [503, 'Could not confirm the switch.', true]] as const)(
  'distinguishes rejected and unconfirmed switch outcomes (HTTP %s)', async (status, message, retryable) => {
    const f = fixture(() => Response.json({ error: 'fixture failure' }, { status }));
    const { observer, mutations } = f;
    try {
      await vi.waitFor(() => expect(observer.status()?.surface).toBe('terminal'));
      observer.select('chat');
      await vi.waitFor(() => expect(observer.mutationError()).toBe(message));
      expect(observer.canRetry()).toBe(retryable);
      observer.retry();
      expect(mutations).toHaveLength(retryable ? 2 : 1);
      if (retryable) expect(mutations[1]).toEqual(mutations[0]);
    } finally { f.dispose(); }
  },
);


it('REQ-AGENT-273: slows settled status reads, pauses while hidden, and observes handoff promptly', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const f = fixture(() => Response.json({ phase: 'active', surface: 'terminal' }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(f.reads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.reads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.reads).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.reads).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue('visible');
    f.status({ phase: 'opening', surface: null, target: 'chat' });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.observer.status()?.phase).toBe('opening');
    f.status({ phase: 'complete', surface: 'chat' });
    await vi.advanceTimersByTimeAsync(999);
    expect(f.observer.status()?.phase).toBe('opening');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.observer.status()?.surface).toBe('chat');
    expect(f.reads).toHaveBeenCalledTimes(4);
    expect(f.mutations).toEqual([]);
  } finally { f.dispose(); visibility.mockRestore(); }
});


it('REQ-AGENT-273: observes a visible Code handoff one second after a read conflict', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ phase: 'opening', surface: null, target: 'terminal' }))
    .mockResolvedValueOnce(Response.json({ error: 'Conflict' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ phase: 'complete', surface: 'terminal', target: 'terminal' })));
  const { observer, dispose } = createRoot(dispose => ({ observer: createPiWebSurface(sessionId, generation), dispose }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(observer.status()?.phase).toBe('opening');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(observer.unavailable()).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(observer.status()?.phase).toBe('opening');
    await vi.advanceTimersByTimeAsync(1);
    expect(observer.status()?.surface).toBe('terminal');
    expect(observer.unavailable()).toBe(false);
  } finally { dispose(); visibility.mockRestore(); }
});

it('REQ-AGENT-273: reconciles a locally pending switch in a continuously visible tab', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const f = fixture(() => Response.json({ phase: 'active', surface: 'terminal' }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    f.observer.select('chat');
    await vi.advanceTimersByTimeAsync(0);
    expect(f.observer.mutation()).toBe(false);
    expect(f.observer.switchingTarget()).toBe('chat');
    expect(f.observer.status()?.surface).toBe('terminal');

    f.status({ phase: 'complete', surface: 'chat', target: 'chat', requestId: String(f.mutations[0].body.requestId) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.observer.status()?.surface).toBe('chat');
    expect(f.observer.switchingTarget()).toBeUndefined();
    expect(f.mutations).toHaveLength(1);
  } finally { f.dispose(); visibility.mockRestore(); }
});
