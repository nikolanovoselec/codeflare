import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsDetail, getAnalyticsReport } from '../../api/analytics';

const userKey = 'a'.repeat(64);
const historyUpdatedAt = '2026-12-05T00:09:00.000Z';
const dataSince = '2026-09-02T01:39:17.004Z';
const custom = { period: 'custom', start: '2026-11-28', end: '2026-12-04' } as const;
const metadata = {
  ...custom, periodStart: custom.start, periodEnd: custom.end, timezone: 'UTC', source: 'day',
  generatedAt: '2026-12-15T12:00:00.000Z', inProgress: false, historyUpdatedAt, dataSince,
};
const series = [
  { start: custom.start, periodStart: custom.start, periodEnd: custom.start, runtimeSeconds: 0,
    sessionCount: 0, historyUpdatedAt: '2026-11-28T17:00:00.000Z' },
  { start: custom.end, periodStart: custom.end, periodEnd: custom.end, runtimeSeconds: 42, sessionCount: 1, historyUpdatedAt },
];
const owner = {
  userKey, email: 'owner@example.com', accountStatus: 'deleted', deletedAt: '2026-12-07T08:30:00.000Z',
  historyUpdatedAt, dataSince, runtimeSeconds: 42, sessionCount: null, daysUsed: 1, sharePercent: 100, cells: [0, 42],
};
const missing = {
  userKey: 'b'.repeat(64), email: 'current@example.com', accountStatus: 'active', deletedAt: null,
  historyUpdatedAt: null, dataSince: null, runtimeSeconds: null, sessionCount: null, daysUsed: null,
  sharePercent: null, cells: [null, null],
};
const breakdown = {
  ...metadata, series, sort: 'email', direction: 'asc', rosterComplete: true, totalUsers: 102,
  summary: { runtimeSeconds: 42, activeUsers: 1, sessionCount: null, daysUsed: 1 },
  users: [owner, missing], nextCursor: null,
};
const month = {
  period: 'month', start: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31', timezone: 'UTC',
  inProgress: true, source: 'month', generatedAt: metadata.generatedAt, historyUpdatedAt, dataSince,
};
const native = {
  ...month, sort: 'runtimeSeconds', direction: 'desc', rosterComplete: false, totalUsers: 1,
  summary: { runtimeSeconds: 42, activeUsers: 1, sessionCount: 1, daysUsed: null },
  series: [{ start: month.start, periodStart: month.periodStart, periodEnd: month.periodEnd,
    runtimeSeconds: 42, sessionCount: 1, historyUpdatedAt }],
  users: [{ ...owner, sessionCount: 1, daysUsed: null, cells: [] }], nextCursor: null,
};

// Observe the HTTP contract, not the order of URL parameters or the client's helpers.
function respond(body: unknown, status = 200) {
  let request: Request;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    request = new Request(input instanceof Request ? input : new URL(String(input), location.href), init);
    return Response.json(body, { status });
  });
  return (path: string, params: Record<string, string>) => {
    expect(request.method).toBe('GET');
    expect(request.credentials).toBe('same-origin');
    expect(request.redirect).toBe('manual');
    const url = new URL(request.url);
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe(path);
    expect([...url.searchParams].sort()).toEqual(Object.entries(params).sort());
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Analytics report and detail contracts (REQ-SUB-026, REQ-SUB-029)', () => {
  it('requests a native report explicitly and preserves progress, inclusive dates and incomplete coverage', async () => {
    const check = respond(native);
    const query = { view: 'report', period: 'month', start: month.start } as const;
    await expect(getAnalyticsReport(query)).resolves.toEqual(native);
    check('/api/admin/usage', query);
  });

  it('requests comparison columns without a custom end and keeps absent cells distinct from recorded zero', async () => {
    const comparison = {
      ...native, rosterComplete: true, totalUsers: 3, nextCursor: 'next-page',
      series: [{ ...native.series[0], start: '2026-11', periodStart: '2026-11-01', periodEnd: '2026-11-30',
        runtimeSeconds: 0, sessionCount: 0, partialHistory: true }, ...native.series],
      users: [{ ...native.users[0], cells: [0, 42] }, missing],
    };
    const check = respond(comparison);
    const query = { view: 'compare', period: 'month', start: month.start, limit: 2 } as const;
    await expect(getAnalyticsReport(query)).resolves.toEqual(comparison);
    check('/api/admin/usage', { ...query, limit: '2' });
  });

  it('round-trips both custom bounds, opaque cursor, sorting, null counts and sparse daily cells', async () => {
    const check = respond(breakdown);
    const query = { view: 'breakdown', ...custom, sort: 'email', direction: 'asc', cursor: 'o+pa/que=&', limit: 50 } as const;
    await expect(getAnalyticsReport(query)).resolves.toEqual(breakdown);
    check('/api/admin/usage', { ...query, limit: '50' });
  });

  it('parses a custom report resolved to a native month with its distinct count', async () => {
    const query = { view: 'report', period: 'custom', start: '2026-11-01', end: '2026-11-30' } as const;
    const exact = {
      ...native, period: query.period, start: query.start, end: query.end, periodStart: query.start,
      periodEnd: query.end, inProgress: false, rosterComplete: true, series: [],
    };
    const check = respond(exact);
    await expect(getAnalyticsReport(query)).resolves.toEqual(exact);
    check('/api/admin/usage', query);
  });

  it('reads flattened custom user detail with its own dated series, without organization pagination', async () => {
    const detail = { ...metadata, ...owner, cells: [], series };
    const check = respond(detail);
    const query = { view: 'report', ...custom } as const;
    await expect(getAnalyticsDetail(userKey, query)).resolves.toEqual(detail);
    check(`/api/admin/usage/users/${userKey}`, query);
  });

  it('reads native user detail without an end parameter or a required roster', async () => {
    const detail = { ...month, ...native.users[0], series: [series[1]] };
    const check = respond(detail);
    const query = { view: 'report', period: 'month', start: month.start } as const;
    await expect(getAnalyticsDetail(userKey, query)).resolves.toEqual(detail);
    check(`/api/admin/usage/users/${userKey}`, query);
  });

  it.each([
    ['missing inclusive end', { periodEnd: undefined }],
    ['invalid calendar date', { periodStart: '2026-02-29' }],
    ['missing generation time', { generatedAt: undefined }],
    ['missing selection progress', { inProgress: undefined }],
    ['non-UTC timezone', { timezone: 'local' }],
    ['unknown source', { source: 'hour' }],
    ['missing roster status', { rosterComplete: undefined }],
    ['negative runtime', { summary: { ...breakdown.summary, runtimeSeconds: -1 } }],
    ['fractional days', { users: [{ ...owner, daysUsed: 1.5 }] }],
    ['invalid identity', { users: [{ ...owner, userKey: owner.email }] }],
    ['invalid cell', { users: [{ ...owner, cells: ['0', 42] }] }],
    ['misaligned daily cells', { users: [{ ...owner, cells: [42] }] }],
    ['missing subperiod start', { series: [{ ...series[0], periodStart: undefined }] }],
  ] as const)('rejects malformed Analytics JSON: %s', async (_label, fields) => {
    respond({ ...breakdown, ...fields });
    await expect(getAnalyticsReport({ view: 'breakdown', ...custom })).rejects.toThrow();
  });

  it('rejects detail without dated breakdown metadata', async () => {
    respond({ ...metadata, ...owner, cells: [], series: [{ ...series[0], periodEnd: null }] });
    await expect(getAnalyticsDetail(userKey, { view: 'report', ...custom })).rejects.toThrow();
  });

  it('does not turn a missing detail or failed report into an empty success', async () => {
    respond({ error: 'Usage user not found', code: 'not_found' }, 404);
    await expect(getAnalyticsDetail(userKey, { view: 'report', ...custom })).rejects.toMatchObject({ status: 404, code: 'not_found' });
    respond({ error: 'Invalid usage query', code: 'validation_error' }, 400);
    await expect(getAnalyticsReport({ view: 'breakdown', ...custom })).rejects.toMatchObject({ status: 400, code: 'validation_error' });
  });
});
