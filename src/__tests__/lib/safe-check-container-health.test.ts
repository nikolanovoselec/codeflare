import { describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { container as SessionContainer } from '../../container';

// The Workers pool disables native container processes; keep the actual
// session coordinator and RPC, replacing only the SDK base and private port.
vi.mock('@cloudflare/containers', async (original) => {
  const { DurableObject } = await import('cloudflare:workers');
  return { ...await original<typeof import('@cloudflare/containers')>(), Container: class extends DurableObject {} };
});

const passThroughCB = { execute: (fn: () => Promise<unknown>) => fn(), reset: vi.fn() };
vi.mock('../../lib/circuit-breakers', () => ({ getContainerHealthCB: () => passThroughCB }));

import { safeCheckContainerHealth } from '../../lib/container-helpers';

// SDK fetch can start a replacement. These fixtures throw if the health probe
// ever takes that path, rather than asserting a private mock call count.
function existingRuntime(status: string, forward: () => Promise<Response>) {
  return {
    getState: async () => ({ status }),
    fetch: async () => { throw new Error('SDK fetch would auto-start a container'); },
    forwardExisting: forward,
  };
}

describe('safeCheckContainerHealth / REQ-SESSION-012', () => {
  it.each(['running', 'stopped', 'stopped_with_code'])('accepts a responding survivor despite SDK %s', async (status) => {
    const healthData = { status: 'healthy', cpu: '10%', mem: '1.5/3.0G' };
    const runtime = existingRuntime(status, async () => new Response(JSON.stringify(healthData), { status: 200 }));
    const result = await safeCheckContainerHealth(runtime as any, 'test-container-id');
    expect(result).toMatchObject({ healthy: true, data: healthData });
  });

  it('does not depend on persisted SDK state being available', async () => {
    const runtime = {
      ...existingRuntime('stopped', async () => new Response(JSON.stringify({ status: 'healthy' }), { status: 200 })),
      getState: async () => { throw new Error('stale SDK state unavailable'); },
    };
    expect((await safeCheckContainerHealth(runtime as any, 'test-container-id')).healthy).toBe(true);
  });

  it('returns retryable unavailability without waking an absent runtime', async () => {
    const runtime = existingRuntime('stopped', async () => new Response('Not running', { status: 503 }));
    const result = await safeCheckContainerHealth(runtime as any, 'test-container-id');
    expect(result.healthy).toBe(false);
    expect(result.error).toContain('503');
  });

  it('does not infer stopped from a failed private-port probe', async () => {
    const runtime = existingRuntime('running', async () => { throw new Error('Connection refused'); });
    const result = await safeCheckContainerHealth(runtime as any, 'test-container-id');
    expect(result.healthy).toBe(false);
    expect(result.error).toContain('Connection refused');
  });
});


it('REQ-STOR-015 AC6: deferred health succeeds through native RPC and bounds a stalled private-port read', async () => {
  const namespace = (env as unknown as { CONTAINER: DurableObjectNamespace<SessionContainer> }).CONTAINER;
  const stub = namespace.get(namespace.newUniqueId());
  let stall = false;
  let reachedPort = false;
  let cancelled = false;
  await runInDurableObject(stub, async (_instance, ctx) => {
    await ctx.storage.put('containerAuthToken', 'health-fixture-token');
    Object.defineProperty(ctx, 'container', { configurable: true, value: {
      getTcpPort: () => ({ fetch: async (request: Request) => {
        if (new URL(request.url).search !== '?inventory=defer' || request.headers.get('Authorization') !== 'Bearer health-fixture-token') {
          return new Response(null, { status: 400 });
        }
        if (!stall) return Response.json({ status: 'healthy', syncStatus: 'syncing' });
        reachedPort = true;
        return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
      } }),
    } });
  });

  const read = () => safeCheckContainerHealth(stub as unknown as DurableObjectStub, stub.id.toString(), true);
  expect(await read()).toMatchObject({ healthy: true, data: { syncStatus: 'syncing' } });
  stall = true;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([read(), new Promise<never>((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('Deferred health did not settle')), 7000);
    })]);
    expect(result).toMatchObject({ healthy: false, error: 'Health check returned 503' });
    expect(reachedPort).toBe(true);
    expect(cancelled).toBe(true);
  } finally { clearTimeout(watchdog); }
});
