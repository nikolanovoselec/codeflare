import { describe, expect, it, vi } from 'vitest';
import { Timekeeper } from '../../timekeeper/index';
import type { AccountingStateV2 } from '../../timekeeper/accounting';

function createHarness(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  const puts: Array<[string, unknown]> = [];
  const deletes: string[] = [];
  const storage = {
    get: vi.fn(async (key: string | string[]) => Array.isArray(key) ? new Map(key.filter(k => values.has(k)).map(k => [k, values.get(k)])) : values.get(key)),
    put: vi.fn(async (key: string, value: unknown) => {
      puts.push([key, value]);
      values.set(key, value);
    }),
    delete: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        deletes.push(key);
        values.delete(key);
      }
    }),
    transaction: vi.fn(async <T>(callback: (txn: typeof storage) => Promise<T>) => {
      const before = new Map(values);
      try { return await callback(storage); } catch (error) {
        values.clear(); for (const [key, value] of before) values.set(key, value);
        throw error;
      }
    }),
    getAlarm: vi.fn(async () => null),
    setAlarm: vi.fn(async () => undefined),
  };
  const kv = { get: vi.fn(async () => null), put: vi.fn(async () => undefined) };
  const ctx = {
    storage,
    waitUntil: vi.fn(),
    blockConcurrencyWhile: vi.fn(async (callback: () => Promise<void>) => callback()),
  } as any;
  const timekeeper = new Timekeeper(ctx, { KV: kv } as any);
  return { timekeeper, storage, values, puts, deletes, kv };
}

function ping(sessionId: string, totalSeconds: number): Request {
  return new Request('http://timekeeper/ping', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      bucketName: 'codeflare-alice',
      sessionId,
      totalSeconds,
      email: 'alice@example.com',
    }),
  });
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function expectUsage(harness: ReturnType<typeof createHarness>, seconds: number, sessions: number) {
  const usage = await harness.timekeeper.fetch(new Request('http://timekeeper/usage'));
  expect(await usage.json()).toMatchObject({ dailySeconds: seconds, monthlySeconds: seconds });
  const state = harness.values.get('accountingState:v2') as AccountingStateV2;
  for (const kind of ['day', 'week', 'month', 'year'] as const) {
    expect(state.periods[kind]).toMatchObject({ runtimeSeconds: seconds, sessionCount: sessions });
  }
}

describe('Timekeeper AccountingStateV2 integration (REQ-SUB-025)', () => {
  it('migrates legacy accounting keys atomically and removes them only after the v2 write', async () => {
    const harness = createHarness({
      pendingSeconds: 45,
      sessionTotals: JSON.stringify({ 'legacy-session': 90 }),
      lastFlushedMonthlyTotal: 120,
    });
    await settle();

    expect(harness.storage.transaction).toHaveBeenCalledOnce();
    const state = harness.values.get('accountingState:v2') as AccountingStateV2;
    expect(state).toMatchObject({ version: 2, pendingSeconds: 45, lastFlushedMonthlyTotal: 120 });
    expect(Object.keys(state.sessionTotals)[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(harness.deletes).toEqual(expect.arrayContaining([
      'pendingSeconds', 'sessionTotals', 'lastFlushedMonthlyTotal',
    ]));
  });

  it('REQ-SUB-025 AC1/2: failed commit leaves retry totals and distinct-session counts unchanged', async () => {
    const harness = createHarness();
    await settle();
    await harness.timekeeper.fetch(ping('first', 60));
    const before = structuredClone(harness.values.get('accountingState:v2'));
    const put = harness.storage.put.getMockImplementation()!;
    let fail = true;
    harness.storage.put.mockImplementation(async (key, value) => {
      if (key === 'accountingState:v2' && fail) { fail = false; throw new Error('commit failed'); }
      return put(key, value);
    });
    await expect(harness.timekeeper.fetch(ping('second', 30))).rejects.toThrow('commit failed');
    expect(harness.values.get('accountingState:v2')).toEqual(before);
    expect((await harness.timekeeper.fetch(ping('second', 30))).status).toBe(200);
    const state = harness.values.get('accountingState:v2') as AccountingStateV2;
    expect(state.pendingSeconds).toBe(90);
    expect(Object.values(state.periods).map(p => [p.runtimeSeconds, p.sessionCount])).toEqual([[90, 2], [90, 2], [90, 2], [90, 2]]);
  });

  it('REQ-SUB-025 AC3/5: evicted sessions add only new seconds on replay and after restart', async () => {
    const harness = createHarness();
    // Exceed both the 30 totals and the 128 distinct-period markers.
    for (let i = 0; i < 34; i++) await harness.timekeeper.fetch(ping(`session-${i}`, 1));
    const state = harness.values.get('accountingState:v2') as AccountingStateV2;
    expect(Object.keys(state.sessionTotals)).toHaveLength(30);
    expect(JSON.stringify([...harness.values])).not.toContain('session-0');
    await harness.timekeeper.fetch(ping('session-0', 1));
    await expectUsage(harness, 34, 34);
    await harness.timekeeper.fetch(ping('session-0', 2));
    await expectUsage(harness, 35, 34);

    const restarted = createHarness(Object.fromEntries(harness.values));
    await restarted.timekeeper.fetch(ping('session-1', 1));
    await expectUsage(restarted, 35, 34);
    await restarted.timekeeper.fetch(ping('session-1', 61));
    await expectUsage(restarted, 95, 34);
  });

  it('REQ-SUB-025 AC2/5: a failed eviction transaction leaves the returning session safe to retry', async () => {
    const harness = createHarness();
    // The first credit is capped, but the baseline is the full cumulative report.
    await harness.timekeeper.fetch(ping('returning', 600));
    for (let i = 0; i < 30; i++) await harness.timekeeper.fetch(ping(`other-${i}`, 1));
    const put = harness.storage.put.getMockImplementation()!;
    harness.storage.put.mockImplementation(async (key, value) => {
      if (key === 'accountingState:v2') throw new Error('commit failed');
      return put(key, value);
    });
    await expect(harness.timekeeper.fetch(ping('returning', 660))).rejects.toThrow('commit failed');
    await expectUsage(harness, 330, 31);
    harness.storage.put.mockImplementation(put);
    await harness.timekeeper.fetch(ping('returning', 660));
    await expectUsage(harness, 390, 31);
    const restarted = createHarness(Object.fromEntries(harness.values));
    await restarted.timekeeper.fetch(ping('returning', 660));
    await restarted.timekeeper.fetch(ping('other-0', 1));
    await expectUsage(restarted, 390, 31);
  });

  it('uses one accounting-state write and zero KV reads for repeated positive pings', async () => {
    const harness = createHarness();
    await settle();
    await harness.timekeeper.fetch(ping('private-session', 60));
    harness.puts.length = 0;
    harness.kv.get.mockClear();
    const get = harness.storage.get.getMockImplementation()!;
    harness.storage.get.mockImplementation(async (key) => {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.some(k => k.startsWith('historyMarker:') || k.startsWith('sessionTotal:'))) {
        throw new Error('Warm ping attempted to reload a cached marker or session total');
      }
      return get(key);
    });

    const response = await harness.timekeeper.fetch(ping('private-session', 120));
    expect(response.status).toBe(200);
    expect(harness.puts.filter(([key]) => key === 'accountingState:v2')).toHaveLength(1);
    expect(harness.puts.some(([key]) => key === 'pendingSeconds' || key === 'sessionTotals')).toBe(false);
    expect(harness.kv.get).not.toHaveBeenCalled();
    await expectUsage(harness, 120, 1);
    expect(JSON.stringify(harness.values.get('accountingState:v2'))).not.toContain('private-session');
  });
});
