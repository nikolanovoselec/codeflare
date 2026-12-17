import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { AuthError } from '../../lib/error-types';
import { applyPositiveDelta, createAccountingState, hashSessionId } from '../../timekeeper/accounting';
import { reactivateUsageUser, tombstoneUsageUser, userKeyForEmail, writeUsageHistory, type UsagePeriod } from '../../lib/admin-usage';
import { createMockKV } from '../helpers/mock-kv';
import { createTestApp } from '../helpers/test-app';
// @ts-expect-error Vite raw SQL fixture in the Workers pool.
import migration from '../../../migrations/usage/0001_initial.sql?raw';

// Exercise the real authMiddleware and requireAdmin with only identity inputs replaced.
let role: 'admin' | 'user' | null;
vi.mock('../../lib/access', () => ({
  authenticateRequest: async () => {
    if (!role) throw new AuthError();
    return { user: { email: 'viewer@example.com', authenticated: true, role, subscriptionTier: 'standard' }, bucketName: 'test' };
  },
  resolveAdminAccessGroup: async () => [],
}));
import usage from '../../routes/admin/usage';

const db = (env as unknown as Env).USAGE_DB;
const path = '/api/admin/usage';
const now = '2026-12-15T12:34:56.000Z';
const alice = 'alice@example.com';
const bob = 'bob@example.com';
const cara = 'cara@example.com';
const december = 'period=month&start=2026-12';
const custom = 'period=custom&start=2026-11-28&end=2026-12-04';
let kv: ReturnType<typeof createMockKV>;
let app: ReturnType<typeof createTestApp>;

beforeAll(async () => {
  const schema = (migration as string).split(';').map(sql => sql.trim()).filter(sql => sql.startsWith('CREATE'));
  await db.batch(schema.map(sql => db.prepare(sql)));
});
beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM usage_periods'), db.prepare('DELETE FROM usage_users')]);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  role = 'admin';
  kv = createMockKV();
  app = mount();
});
afterEach(() => { vi.useRealTimers(); });

function mount(mode: Partial<Env> = {}) {
  return createTestApp({ routes: [{ path, handler: usage }], mockKV: kv, envOverrides: { USAGE_DB: db, ...mode } });
}

function directory(...emails: string[]) {
  for (const email of emails) kv._set(`user:${email}`, { role: 'user', addedAt: now, addedBy: 'operator@example.com' });
}
function snapshot(kind: UsagePeriod, start: string, runtimeSeconds: number, sessionCount = Number(runtimeSeconds > 0), snapshotAt = now) {
  return { kind, start, runtimeSeconds, sessionCount, sourceSequence: 1, snapshotAt };
}
async function record(email: string, ...rows: ReturnType<typeof snapshot>[]) {
  return (await writeUsageHistory(db, email, rows)).userKey;
}
function request(query: string, key?: string) {
  return app.request(`${path}${key ? `/users/${key}` : ''}?${query}`);
}
interface User {
  userKey: string; email: string; runtimeSeconds: number | null; sharePercent: number | null; cells: (number | null)[];
}
interface Report {
  series: { start: string; runtimeSeconds: number }[]; users: User[]; nextCursor: string | null;
}
async function report(query: string) {
  const response = await request(query);
  expect(response.status, query).toBe(200);
  return await response.json() as Report;
}
async function detail(key: string, query: string) {
  const response = await request(`view=report&${query}`, key);
  expect(response.status, query).toBe(200);
  return response.json();
}

const header = 'userKey,email,accountStatus,dataSince,deletedAt,runtimeSeconds,sessionCount,historyUpdatedAt,'
  + 'periodType,periodStart,periodEnd,timezone,runtimeDuration,runtimeHours,daysUsed,sharePercent,sessionCountStatus,coverage,inProgress,generatedAt';

// Parse records, not lines: quoted fields can contain commas, doubled quotes and CRLF.
async function download(query: string, filename: string) {
  const response = await request(`${query}&format=csv`);
  expect(response.status, query).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/text\/csv;\s*charset=utf-8/i);
  expect(response.headers.get('content-disposition')).toContain(`codeflare-usage-${filename}-UTC.csv`);
  const csv = await response.text();
  const columns = (header + (filename.startsWith('breakdown-') ? ',rangeStart,rangeEnd' : '')).split(',');
  const prefix = `${columns.join(',')}\r\n`;
  expect(csv.slice(0, prefix.length)).toBe(prefix);
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/y;
  field.lastIndex = prefix.length;
  const rows: Record<string, string>[] = [];
  while (field.lastIndex < csv.length) {
    const row: Record<string, string> = {};
    for (const column of columns) {
      const match = field.exec(csv);
      if (!match || match[3] !== (column === columns.at(-1) ? '\r\n' : ',')) throw new Error(`Invalid CSV row ${rows.length + 1}, ${column}`);
      row[column] = match[1]?.replaceAll('""', '"') ?? match[2];
    }
    rows.push(row);
  }
  return rows;
}

describe('Admin Analytics access and UTC ranges (REQ-SUB-026, REQ-SUB-031)', () => {
  const modes = [{}, { SAAS_MODE: 'active' }, { ONBOARDING_LANDING_PAGE: 'active' }, { ENTERPRISE_MODE: 'active' }];
  it.each(modes)('protects reports, matrices, detail and all downloads in %j', async mode => {
    app = mount(mode);
    const key = await record(alice, snapshot('month', '2026-12', 1));
    expect(await report(`view=report&${december}`)).toMatchObject({ users: [{ userKey: key }] });
    for (const [identity, status] of [[null, 401], ['user', 403]] as const) {
      role = identity;
      for (const query of [`view=report&${december}`, `view=compare&${december}`, custom, `view=breakdown&${custom}`]) {
        expect((await request(query)).status).toBe(status);
        expect((await request(`${query}&format=csv`)).status).toBe(status);
      }
      expect((await request(`view=report&${december}`, key)).status).toBe(status);
      expect((await request(`view=report&${custom}`, key)).status).toBe(status);
    }
  });

  it('rejects invalid dates, fields, view combinations, unavailable sorts and page sizes', async () => {
    for (const query of [
      'period=day&start=2026-02-29', 'period=week&start=2026-12-13', 'period=week&start=2026-12-15',
      'period=month&start=2026-2', 'period=month&start=2026-13', 'period=year&start=26',
      `${december}&end=2026-12-31`, `${december}&timezone=UTC`, `${december}&unknown=1`,
      'period=custom&start=2026-12-01', 'period=custom&end=2026-12-01',
      'period=custom&start=2026-02-29&end=2026-03-01', 'period=custom&start=2026-01-01&end=2026-02-29',
      'period=custom&start=2026-12-04&end=2026-12-03', 'period=custom&start=2026-12-04&end=2026-12-16',
      'period=custom&start=2026-12-1&end=2026-12-03', `${custom}&end=2026-12-05`,
      'period=custom&start=2026-12-01&end=2026-12-01&sort=sessionCount',
      `${custom}&sort=sessionCount`, `${custom}&sort=daysUsed`, `${custom}&direction=down`,
      `${custom}&limit=0`, `${custom}&limit=101`, `${custom}&limit=1.5`, `${custom}&format=pdf`,
    ]) expect((await request(`view=report&${query}`)).status, query).toBe(400);
    for (const query of [`view=unknown&${december}`, `view=breakdown&${december}`, `view=compare&${custom}`,
      `view=breakdown&${custom}&sort=sessionCount`, `${custom}&cursor=invalid`]) {
      expect((await request(query)).status, query).toBe(400);
    }
    for (const query of [`view=breakdown&${custom}`, `view=compare&${december}`, 'view=report&period=custom&start=2026-12-01']) {
      expect((await request(query, 'f'.repeat(64))).status).toBe(400);
    }
  });

  it('returns inclusive UTC calendar bounds and current progress at one generation time', async () => {
    for (const [period, start, periodStart, periodEnd, inProgress] of [
      ['day', '2026-12-15', '2026-12-15', '2026-12-15', true],
      ['week', '2025-12-29', '2025-12-29', '2026-01-04', false],
      ['week', '2026-12-14', '2026-12-14', '2026-12-20', true],
      ['month', '2024-02', '2024-02-01', '2024-02-29', false],
      ['month', '2026-12', '2026-12-01', '2026-12-31', true],
      ['year', '2026', '2026-01-01', '2026-12-31', true],
    ]) {
      expect(await report(`view=report&period=${period}&start=${start}`)).toMatchObject({
        period, start, periodStart, periodEnd, inProgress, timezone: 'UTC', generatedAt: now, source: period,
      });
    }
    vi.setSystemTime(new Date('2024-03-01T00:00:00.000Z'));
    expect(await report('view=report&period=day&start=2024-02-29')).toMatchObject({ periodEnd: '2024-02-29', inProgress: false });
  });

  it('allows exactly 400 UTC dates but not older surviving deleted-owner records', async () => {
    const key = await record(bob, snapshot('day', '2025-11-10', 99), snapshot('day', '2025-11-11', 1), snapshot('day', '2026-12-15', 2));
    await tombstoneUsageUser(db, bob, now);
    const range = 'period=custom&start=2025-11-11&end=2026-12-15';
    expect(await report(range)).toMatchObject({ periodStart: '2025-11-11', periodEnd: '2026-12-15', inProgress: true,
      summary: { runtimeSeconds: 3, daysUsed: 2, activeUsers: 1, sessionCount: null } });
    const expired = range.replace('11-11', '11-10');
    expect((await request(expired)).status).toBe(400);
    expect((await request(`view=breakdown&${expired}&format=csv`)).status).toBe(400);
    expect((await request(`view=report&${expired}`, key)).status).toBe(400);
  });
});

describe('Custom Analytics and daily downloads (REQ-SUB-026)', () => {
  it('reconciles 85h 30m across seven dates, 19 positive user-days and all 21 cells', async () => {
    const dates = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    const cells = [dates.map(() => 32400), [null, 8700, 8700, 8700, 8700, 8700, 8700], [4800, 4800, 4800, 4800, 4800, 4800, 0]];
    const emails = [alice, bob, cara];
    const totals = [226800, 52200, 28800];
    const dailyTotals = [37200, 45900, 45900, 45900, 45900, 45900, 41100];
    const updated = (day: string) => `${day}T23:59:59.000Z`;
    for (const [i, email] of emails.entries()) {
      await record(email, ...cells[i].flatMap((value, j) => value === null ? [] : [snapshot('day', dates[j], value, Number(value > 0), updated(dates[j]))]),
        snapshot('day', '2026-11-27', 999), snapshot('day', '2026-12-05', 999),
        snapshot('week', '2026-11-30', 999), snapshot('month', '2026-12', 999), snapshot('year', '2026', 999));
    }
    const result = await report(`view=breakdown&${custom}`);
    expect(result).toMatchObject({ period: 'custom', start: dates[0], end: dates[6], periodStart: dates[0], periodEnd: dates[6],
      source: 'day', inProgress: false, timezone: 'UTC', generatedAt: now, dataSince: updated(dates[0]), historyUpdatedAt: updated(dates[6]),
      sort: 'runtimeSeconds', direction: 'desc', totalUsers: 3, rosterComplete: true, nextCursor: null,
      summary: { runtimeSeconds: 307800, activeUsers: 3, daysUsed: 7, sessionCount: null },
      series: dates.map((day, j) => ({ start: day, periodStart: day, periodEnd: day, runtimeSeconds: dailyTotals[j], historyUpdatedAt: updated(day) })),
      users: emails.map((email, i) => ({ email, runtimeSeconds: totals[i], sessionCount: null, daysUsed: i ? 6 : 7, cells: cells[i] })),
    });
    for (const [i, user] of result.users.entries()) expect(user.sharePercent).toBeCloseTo(100 * totals[i] / 307800, 2);
    expect(await report(custom)).toMatchObject({ users: emails.map(email => ({ email, cells: [] })) });
    const selected = await download(`view=report&${custom}`, 'custom-2026-11-28-to-2026-12-04');
    expect(selected).toMatchObject(result.users.map((user, i) => ({ userKey: user.userKey, email: user.email, runtimeSeconds: String(totals[i]),
      periodType: 'custom', periodStart: dates[0], periodEnd: dates[6], timezone: 'UTC', sessionCount: '', daysUsed: i ? '6' : '7',
      runtimeHours: ['63.0000', '14.5000', '8.0000'][i], runtimeDuration: ['63h 00m 00s', '14h 30m 00s', '8h 00m 00s'][i],
      generatedAt: now, inProgress: 'false' })));
    expect(selected[0].sessionCountStatus).toBeTruthy();
    expect(Number(selected[0].sharePercent)).toBeCloseTo(226800 / 307800 * 100, 2);
    const long = await download(`view=breakdown&${custom}`, 'breakdown-custom-2026-11-28-to-2026-12-04');
    expect(long).toMatchObject(dates.flatMap((day, j) => emails.map((email, i) => ({ email, periodStart: day, periodEnd: day,
      rangeStart: dates[0], rangeEnd: dates[6], runtimeSeconds: String(cells[i][j] ?? '') }))));
    expect(long[1].coverage).toBeTruthy();
    expect(long[1].coverage).not.toBe(long[20].coverage);
    expect(long[1].sharePercent).toBe('');
    expect(Number(long[0].sharePercent)).toBeCloseTo(32400 / 37200 * 100, 2);
    expect(Number(long[20].sharePercent)).toBe(0);
  });

  it('counts parallel session seconds and never sums daily session counts across midnight', async () => {
    const before = new Date('2026-12-01T23:59:59Z');
    const after = new Date('2026-12-02T00:40:00Z');
    const empty = { pendingSeconds: 0, sessionTotals: {}, lastFlushedMonthlyTotal: 0 };
    const session = await hashSessionId('overnight');
    const first = applyPositiveDelta(await createAccountingState(before, empty), session, 1200, before, new Set());
    const second = applyPositiveDelta(first.state, session, 2400, after, new Set(first.markerKeys));
    const key = await record(alice, ...second.outbox, ...(['day', 'week'] as const).map(kind => ({
      kind, ...second.state.periods[kind], sourceSequence: second.state.historySequence, snapshotAt: after.toISOString(),
    })));
    const range = 'period=custom&start=2026-12-01&end=2026-12-02';
    expect(await report(range)).toMatchObject({ summary: { runtimeSeconds: 3600, sessionCount: null, daysUsed: 2 } });
    expect(await detail(key, range)).toMatchObject({ userKey: key, email: alice, cells: [], source: 'day', sessionCount: null, daysUsed: 2,
      periodStart: '2026-12-01', periodEnd: '2026-12-02', runtimeSeconds: 3600, sharePercent: 100,
      series: [{ start: '2026-12-01', runtimeSeconds: 1200 }, { start: '2026-12-02', runtimeSeconds: 2400 }] });
    expect(await report('view=report&period=week&start=2026-11-30')).toMatchObject({ summary: { runtimeSeconds: 3600, sessionCount: 1, daysUsed: null } });
    const at = new Date('2026-12-03T10:00:00Z');
    const one = applyPositiveDelta(await createAccountingState(at, empty), await hashSessionId('one'), 3600, at, new Set());
    const two = applyPositiveDelta(one.state, await hashSessionId('two'), 3600, at, new Set(one.markerKeys));
    await record(bob, { kind: 'day', ...two.state.periods.day, sourceSequence: 2, snapshotAt: at.toISOString() }, snapshot('day', '2026-12-04', 0));
    for (const [date, seconds, count] of [['2026-12-03', 7200, 2], ['2026-12-04', 0, 0]]) {
      expect(await report(`period=custom&start=${date}&end=${date}`)).toMatchObject({ source: 'day',
        summary: { runtimeSeconds: seconds, sessionCount: count, daysUsed: null }, users: [{ email: bob, sessionCount: count, sharePercent: seconds ? 100 : null }] });
    }
  });

  it('distinguishes an absent custom day from a stored zero session count', async () => {
    const query = 'view=breakdown&period=custom&start=2026-12-01&end=2026-12-01';
    directory(alice);
    expect(await report(query)).toMatchObject({ summary: { sessionCount: null, daysUsed: 0 },
      users: [{ runtimeSeconds: null, sessionCount: null }], series: [] });
    await record(alice, snapshot('day', '2026-12-01', 0));
    expect(await report(query)).toMatchObject({ summary: { sessionCount: 0, daysUsed: null },
      users: [{ runtimeSeconds: 0, sessionCount: 0 }], series: [{ sessionCount: 0 }] });
  });

  it('resolves exact calendars organization-wide before detail filtering, with daily fallback only when no native row exists', async () => {
    const week = 'period=custom&start=2026-11-30&end=2026-12-06';
    const key = await record(alice, snapshot('day', '2026-11-30', 60), snapshot('day', '2026-12-01', 30), snapshot('month', '2026-11', 900, 7), snapshot('month', '2026-12', 600, 4));
    directory(alice);
    expect(await report(week)).toMatchObject({ source: 'day', summary: { runtimeSeconds: 90, sessionCount: null, daysUsed: 2 } });
    const nativeKey = await record(bob, snapshot('week', '2026-11-30', 45, 1), snapshot('day', '2026-12-01', 20));
    expect(await report(week)).toMatchObject({ source: 'week', start: '2026-11-30', end: '2026-12-06',
      summary: { runtimeSeconds: 45, sessionCount: 1, activeUsers: 1, daysUsed: null },
      users: [{ email: bob, runtimeSeconds: 45 }, { email: alice, runtimeSeconds: null }] });
    expect((await request(`view=report&${week}`, key)).status).toBe(404);
    expect(await detail(nativeKey, week)).toMatchObject({ source: 'week', runtimeSeconds: 45, sessionCount: 1,
      series: [{ start: '2026-12-01', runtimeSeconds: 20 }] });
    expect(await report('period=custom&start=2026-11-01&end=2026-11-30')).toMatchObject({ source: 'month', summary: { runtimeSeconds: 900, sessionCount: 7 } });
    expect(await report('period=custom&start=2026-12-01&end=2026-12-15')).toMatchObject({ source: 'day', summary: { runtimeSeconds: 50, sessionCount: null } });
    vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    await record(alice, snapshot('year', '2026', 1800, 9));
    expect(await report('period=custom&start=2026-01-01&end=2026-12-31')).toMatchObject({ source: 'year', summary: { runtimeSeconds: 1800, sessionCount: 9 } });
  });

  it('keeps 31 dates daily and clips sparse monthly groups from 32 dates onward in JSON, detail and CSV', async () => {
    const key = await record(alice, snapshot('day', '2026-10-30', 999), snapshot('day', '2026-10-31', 1),
      snapshot('day', '2026-11-01', 2), snapshot('day', '2026-11-30', 3), snapshot('day', '2026-12-01', 4),
      snapshot('day', '2026-12-02', 999), snapshot('month', '2026-11', 999));
    const range = 'period=custom&start=2026-10-31&end=2026-12-01';
    expect((await report(`view=breakdown&${range.replace('12-01', '11-30')}`)).series.map(p => p.start))
      .toEqual(['2026-10-31', '2026-11-01', '2026-11-30']);
    const series = [
      { start: '2026-10-31', periodStart: '2026-10-31', periodEnd: '2026-10-31', runtimeSeconds: 1 },
      { start: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-30', runtimeSeconds: 5 },
      { start: '2026-12-01', periodStart: '2026-12-01', periodEnd: '2026-12-01', runtimeSeconds: 4 },
    ];
    expect(await report(`view=breakdown&${range}`)).toMatchObject({ summary: { runtimeSeconds: 10, daysUsed: 4 }, series, users: [{ cells: [1, 5, 4] }] });
    expect(await detail(key, range)).toMatchObject({ series, runtimeSeconds: 10, sessionCount: null, cells: [] });
    expect(await download(`view=breakdown&${range}`, 'breakdown-custom-2026-10-31-to-2026-12-01')).toMatchObject(
      series.map(p => ({ periodStart: p.periodStart, periodEnd: p.periodEnd, rangeStart: '2026-10-31', rangeEnd: '2026-12-01', runtimeSeconds: String(p.runtimeSeconds) })));
  });
});

describe('Native history, comparison and user detail (REQ-SUB-026, REQ-SUB-029)', () => {
  it('bounds each comparison to actual chronological aggregates ending at the selection', async () => {
    for (const [period, limit] of [['day', 14], ['week', 12], ['month', 12], ['year', 5]] as const) {
      const starts = Array.from({ length: limit + 2 }, (_, i) => {
        if (period === 'year') return String(2020 + i);
        if (period === 'month') return new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7);
        return new Date(Date.UTC(2026, 7, 3 + i * (period === 'week' ? 7 : 1))).toISOString().slice(0, 10);
      });
      await record(alice, ...starts.map((start, i) => snapshot(period, start, i + 1)));
      const result = await report(`view=compare&period=${period}&start=${starts[limit]}`);
      expect(result.series.map(p => p.start)).toEqual(starts.slice(1, -1));
      expect(result.users).toMatchObject([{ cells: Array.from({ length: limit }, (_, i) => i + 2) }]);
    }
  });

  it('retains sparse historical owners and dates, selected totals and per-column shares across pages', async () => {
    const earlier = '2026-10-29T13:00:00.000Z';
    const selected = '2026-12-10T18:00:00.000Z';
    await record(alice, snapshot('month', '2026-10', 30, 2, earlier), snapshot('month', '2026-12', 0, 0, selected));
    await record(bob, snapshot('month', '2026-12', 300, 3, selected));
    await record(cara, snapshot('month', '2026-10', 90, 1, earlier));
    await tombstoneUsageUser(db, cara, now);
    const series = [
      { start: '2026-10', periodStart: '2026-10-01', periodEnd: '2026-10-31', runtimeSeconds: 120, sessionCount: 3, historyUpdatedAt: earlier },
      { start: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31', runtimeSeconds: 300, sessionCount: 3, historyUpdatedAt: selected },
    ];
    const summary = { runtimeSeconds: 300, sessionCount: 3, activeUsers: 1, daysUsed: null };
    expect(await report(`view=report&${december}&sort=sessionCount&direction=asc`)).toMatchObject({
      summary, series, totalUsers: 2, historyUpdatedAt: selected, users: [{ email: alice, cells: [], sharePercent: 0 }, { email: bob, cells: [], sharePercent: 100 }],
    });
    const query = `view=compare&${december}&sort=email&direction=asc&limit=2`;
    const first = await report(query);
    expect(first).toMatchObject({ summary, series, totalUsers: 3, nextCursor: expect.any(String),
      users: [{ email: alice, cells: [30, 0] }, { email: bob, cells: [null, 300] }] });
    expect(await report(`${query}&cursor=${first.nextCursor}`)).toMatchObject({ summary, series, totalUsers: 3, nextCursor: null,
      users: [{ email: cara, accountStatus: 'deleted', deletedAt: now, cells: [90, null], runtimeSeconds: null, historyUpdatedAt: null, sharePercent: null }] });
    const rows = await download(query, 'breakdown-month-2026-12-01-to-2026-12-31');
    expect(rows.map(r => [r.email, r.periodStart, r.periodEnd, r.runtimeSeconds, r.sessionCount])).toEqual([
      [alice, '2026-10-01', '2026-10-31', '30', '2'], [bob, '2026-10-01', '2026-10-31', '', ''], [cara, '2026-10-01', '2026-10-31', '90', '1'],
      [alice, '2026-12-01', '2026-12-31', '0', '0'], [bob, '2026-12-01', '2026-12-31', '300', '3'], [cara, '2026-12-01', '2026-12-31', '', ''],
    ]);
    expect(rows.map(r => r.sharePercent === '' ? null : Number(r.sharePercent))).toEqual([25, null, 75, 0, 100, null]);
  });

  it('derives each column’s partial history from its contributors before paging', async () => {
    directory(alice);
    await record(bob, snapshot('month', '2026-10', 42, 1, '2026-10-29T12:00:00.000Z'));
    await record(cara, snapshot('month', '2026-09', 60, 1, '2026-09-01T10:00:00.000Z'),
      snapshot('month', '2026-10', 18, 1, '2026-10-01T10:00:00.000Z'));
    const query = `view=compare&${december}&limit=1&sort=email&direction=asc`;
    const columns = [{ start: '2026-09', partialHistory: false },
      { start: '2026-10', runtimeSeconds: 60, partialHistory: true }];
    expect(await report(query)).toMatchObject({ users: [{ email: alice }], dataSince: null,
      historyUpdatedAt: null, series: columns });
    const firstCapture = '2026-09-23T12:00:00.000Z';
    await record(alice, snapshot('day', '2026-09-23', 1, 1, firstCapture), snapshot('month', '2026-12', 30));
    expect(await report(query)).toMatchObject({ dataSince: firstCapture, series: [
      ...columns, { start: '2026-12', partialHistory: false },
    ] });
  });

  it('keeps earlier history without borrowing freshness or inventing an empty selected point', async () => {
    expect(await report(`view=report&${december}`)).toMatchObject({ dataSince: null, historyUpdatedAt: null, series: [], users: [], totalUsers: 0 });
    await record(alice, snapshot('month', '2026-10', 42));
    expect(await report(`view=report&${december}`)).toMatchObject({ summary: { runtimeSeconds: 0, sessionCount: 0, activeUsers: 0 },
      historyUpdatedAt: null, series: [{ start: '2026-10', runtimeSeconds: 42, historyUpdatedAt: now }], users: [] });
    expect(await report(`view=compare&${december}`)).toMatchObject({ historyUpdatedAt: null, users: [{ email: alice, runtimeSeconds: null, cells: [42] }] });
    expect(await report(`view=breakdown&${custom}`)).toMatchObject({ historyUpdatedAt: null, series: [], users: [],
      summary: { runtimeSeconds: 0, activeUsers: 0, sessionCount: null, daysUsed: 0 } });
    expect(await download(`view=report&${december}`, 'month-2026-12-01-to-2026-12-31')).toEqual([]);
    expect(await download(`view=breakdown&${custom}`, 'breakdown-custom-2026-11-28-to-2026-12-04')).toEqual([]);
  });

  it('returns only the requested owner’s dated breakdown and keeps unsynchronized native totals authoritative', async () => {
    const key = await record(alice, snapshot('day', '2026-11-29', 5), snapshot('day', '2026-11-30', 10),
      snapshot('day', '2026-12-02', 20), snapshot('day', '2026-12-07', 40), snapshot('week', '2026-11-30', 35, 2),
      snapshot('month', '2026-11', 15), snapshot('month', '2026-12', 80, 3), snapshot('year', '2026', 120, 4));
    await record(bob, snapshot('day', '2026-12-01', 999), snapshot('month', '2026-12', 240));
    await tombstoneUsageUser(db, alice, now);
    kv.list.mockRejectedValue(new Error('directory offline'));
    expect(await detail(key, december)).toMatchObject({ period: 'month', start: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31',
      timezone: 'UTC', inProgress: true, source: 'month', generatedAt: now, historyUpdatedAt: now, dataSince: now,
      userKey: key, email: alice, accountStatus: 'deleted', deletedAt: now, runtimeSeconds: 80, sessionCount: 3, daysUsed: null, sharePercent: 25, cells: [],
      series: [{ start: '2026-12-02', periodStart: '2026-12-02', periodEnd: '2026-12-02', runtimeSeconds: 20 }, { start: '2026-12-07', runtimeSeconds: 40 }] });
    expect(await detail(key, 'period=week&start=2026-11-30')).toMatchObject({ runtimeSeconds: 35,
      series: [{ start: '2026-11-30', runtimeSeconds: 10 }, { start: '2026-12-02', runtimeSeconds: 20 }] });
    expect(await detail(key, 'period=year&start=2026')).toMatchObject({ runtimeSeconds: 120,
      series: [{ start: '2026-11', periodEnd: '2026-11-30', runtimeSeconds: 15 }, { start: '2026-12', periodEnd: '2026-12-31', runtimeSeconds: 80 }] });
    expect(await detail(key, 'period=day&start=2026-12-02')).toMatchObject({ runtimeSeconds: 20,
      series: [{ start: '2026-11-29' }, { start: '2026-11-30' }, { start: '2026-12-02' }] });
    expect((await request(`view=report&${december}`, alice)).status).toBe(400);
    const unknown = await request(`view=report&${december}`, 'f'.repeat(64));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: 'not_found' });
  });

  it('identifies incomplete coverage when deleted records outlive the active period window', async () => {
    await record(alice, snapshot('day', '2025-11-10', 300));
    await tombstoneUsageUser(db, alice, now);
    const query = 'view=report&period=day&start=2025-11-10';
    expect(await report(query)).toMatchObject({ outsideRetention: true, users: [{ runtimeSeconds: 300 }] });
    const rows = await download(query, 'day-2025-11-10-to-2025-11-10');
    expect(rows[0].coverage).toBe('outside_retention');

    await record(bob, snapshot('day', '2026-12-15', 60));
    expect(await report('view=compare&period=day&start=2026-12-15')).toMatchObject({
      outsideRetention: false,
      series: [
        { start: '2025-11-10', outsideRetention: true, runtimeSeconds: 300 },
        { start: '2026-12-15', outsideRetention: false, runtimeSeconds: 60 },
      ],
    });
  });

  it('still reports an older retained native month when daily detail has expired', async () => {
    const key = await record(bob, snapshot('month', '2024-02', 7200, 2, '2024-02-29T23:59:59.000Z'));
    expect(await detail(key, 'period=month&start=2024-02')).toMatchObject({ periodEnd: '2024-02-29', runtimeSeconds: 7200,
      sessionCount: 2, daysUsed: null, series: [] });
  });
});

describe('Analytics roster, failures, pagination and CSV parity (REQ-SUB-026)', () => {
  it('merges normalized owners once, retains deletion and distinguishes partial, zero and no history', async () => {
    const since = '2026-12-02T13:00:00.000Z';
    const deletedAt = '2026-12-06T01:02:03.000Z';
    const key = await record(alice, snapshot('day', '2026-12-02', 42, 1, since), snapshot('day', '2026-12-04', 1));
    await record(bob, snapshot('day', '2026-12-01', 0, 0, '2026-12-01T10:00:00.000Z'));
    await tombstoneUsageUser(db, bob, deletedAt);
    await tombstoneUsageUser(db, alice, deletedAt);
    await reactivateUsageUser(db, ' Alice@Example.com ');
    directory('ALICE@example.com', cara);
    kv._set('preferences:other@example.com', {});
    const missing = await userKeyForEmail(cara);
    const result = await report(`view=breakdown&${custom}`);
    expect(result).toMatchObject({ rosterComplete: true, totalUsers: 3, summary: { runtimeSeconds: 43, activeUsers: 1, daysUsed: 2 }, users: [
      { userKey: key, email: alice, accountStatus: 'active', deletedAt: null, dataSince: since, historyUpdatedAt: now, runtimeSeconds: 43, cells: [null, 42, 1] },
      { email: bob, accountStatus: 'deleted', deletedAt, runtimeSeconds: 0, daysUsed: 0, sessionCount: null, sharePercent: 0, cells: [0, null, null] },
      { userKey: missing, email: cara, accountStatus: 'active', deletedAt: null, dataSince: null, historyUpdatedAt: null, runtimeSeconds: null,
        daysUsed: null, sessionCount: null, sharePercent: null, cells: [null, null, null] },
    ] });
    expect(result.users[2]).not.toHaveProperty('addedBy');
    expect((await request(`view=report&${custom}`, missing)).status).toBe(404);
    const rows = await download(custom, 'custom-2026-11-28-to-2026-12-04');
    expect(rows).toMatchObject([{ dataSince: since, runtimeSeconds: '43' }, { deletedAt, runtimeSeconds: '0', daysUsed: '0' },
      { email: cara, runtimeSeconds: '', runtimeDuration: '', runtimeHours: '', daysUsed: '', historyUpdatedAt: '', sharePercent: '' }]);
    expect(rows.every(r => r.coverage)).toBe(true);
    expect(rows[2].coverage).not.toBe(rows[1].coverage);
  });

  it('marks directory loss explicitly, preserves recorded results and refuses all incomplete downloads', async () => {
    const key = await record(alice, snapshot('month', '2026-12', 20), snapshot('day', '2026-12-04', 20));
    kv.list.mockRejectedValue(new Error('directory offline'));
    for (const query of [`view=report&${december}`, `view=compare&${december}`, `view=breakdown&${custom}`]) {
      expect(await report(query)).toMatchObject({ rosterComplete: false, totalUsers: 1, users: [{ userKey: key, runtimeSeconds: 20 }] });
      const response = await request(`${query}&format=csv`);
      expect(response.status).toBe(503);
      expect(response.headers.has('content-disposition')).toBe(false);
    }
    expect(await detail(key, custom)).toMatchObject({ runtimeSeconds: 20 });
  });

  it('does not turn a failed D1 read into an empty report, missing detail or successful CSV', async () => {
    await db.exec('ALTER TABLE usage_periods RENAME TO offline_periods');
    try {
      const key = await userKeyForEmail(alice);
      for (const query of [`view=report&${december}`, `view=breakdown&${custom}&format=csv`]) {
        expect((await request(query)).status).toBeGreaterThanOrEqual(500);
      }
      expect((await request(`view=report&${custom}`, key)).status).toBeGreaterThanOrEqual(500);
      const invalid = 'view=report&period=custom&start=2026-12-15&end=2026-12-14';
      expect((await request(invalid)).status).toBe(400);
      expect((await request(invalid, key)).status).toBe(400);
    } finally {
      await db.exec('ALTER TABLE offline_periods RENAME TO usage_periods');
    }
  });

  it('binds a cursor to both dates, view, ordering and roster policy', async () => {
    for (const email of [alice, bob]) await record(email, snapshot('day', '2026-12-01', 10), snapshot('month', '2026-12', 10));
    const { nextCursor } = await report(`view=report&${custom}&limit=1`);
    expect(nextCursor).toBeTruthy();
    for (const changed of [custom.replace('11-28', '11-29'), custom.replace('12-04', '12-05'), `view=breakdown&${custom}`,
      `${custom}&sort=email`, `${custom}&direction=asc`, `view=report&${december}`]) {
      expect((await request(`${changed}&cursor=${nextCursor}`)).status, changed).toBe(400);
    }
    const native = await report(`view=report&${december}&limit=1`);
    expect(native.nextCursor).toBeTruthy();
    expect((await request(`${december}&cursor=${native.nextCursor}`)).status).toBe(400);
    expect((await request(`view=compare&${december}&cursor=${native.nextCursor}`)).status).toBe(400);
  });

  it('rolls up before keyset paging and reconciles every JSON page with both unpaginated downloads', async () => {
    const owners = await Promise.all(Array.from({ length: 103 }, async (_, i) => {
      const email = `owner-${i}@example.com`;
      return { userKey: await userKeyForEmail(email), email };
    }));
    // One bound JSON fixture avoids hundreds of Worker/D1 round trips.
    await db.batch([
      db.prepare(`INSERT INTO usage_users SELECT value->>'userKey', value->>'email', 'active', ?1, NULL FROM json_each(?2)`)
        .bind('2026-10-01T00:00:00.000Z', JSON.stringify(owners)),
      db.prepare(`INSERT INTO usage_periods SELECT user_key, 'day', '2026-11-28', 20, 1, 1, ?1 FROM usage_users
        UNION ALL SELECT user_key, 'day', '2026-12-04', 40, 1, 1, ?1 FROM usage_users`).bind(now),
    ]);
    directory(alice, bob, owners[0].email);
    const expected = owners.map(o => o.userKey).sort().concat((await Promise.all([alice, bob].map(userKeyForEmail))).sort());
    const users: User[] = [];
    let cursor = '';
    for (const size of [50, 50, 5]) {
      const page = await report(`view=report&${custom}${cursor}`);
      expect(page.users).toHaveLength(size);
      expect(page).toMatchObject({ totalUsers: 105, summary: { runtimeSeconds: 6180, activeUsers: 103, sessionCount: null, daysUsed: 2 } });
      users.push(...page.users);
      if (users.length < 105) expect(page.nextCursor).toBeTruthy();
      else expect(page.nextCursor).toBeNull();
      cursor = `&cursor=${page.nextCursor}`;
    }
    expect(users.map(u => u.userKey)).toEqual(expected);
    expect(users.map(u => u.runtimeSeconds)).toEqual(expected.map((_, i) => i < 103 ? 60 : null));
    expect(users[100].sharePercent).toBeCloseTo(100 / 103, 2);
    const rows = await download(`view=report&${custom}&limit=1&cursor=ignored`, 'custom-2026-11-28-to-2026-12-04');
    expect(rows.map(r => [r.userKey, r.runtimeSeconds])).toEqual(users.map(u => [u.userKey, String(u.runtimeSeconds ?? '')]));
    const matrix = await report(`view=breakdown&${custom}&limit=100`);
    expect(matrix.series.map(p => p.runtimeSeconds)).toEqual([2060, 4120]);
    expect(matrix.users.map(u => u.cells)).toEqual(Array.from({ length: 100 }, () => [20, 40]));
    const remainder = await report(`view=breakdown&${custom}&limit=100&cursor=${matrix.nextCursor}`);
    expect(remainder.series).toEqual(matrix.series);
    expect(remainder.users.map(u => u.cells)).toEqual([[20, 40], [20, 40], [20, 40], [null, null], [null, null]]);
    const long = await download(`view=breakdown&${custom}&limit=100&cursor=ignored`, 'breakdown-custom-2026-11-28-to-2026-12-04');
    expect(long.map(r => [r.userKey, r.periodStart, r.runtimeSeconds])).toEqual(['2026-11-28', '2026-12-04'].flatMap((date, day) =>
      expected.map((id, i) => [id, date, i < 103 ? (day ? '40' : '20') : ''])));
  });

  it('escapes spreadsheet prefixes, quotes, delimiters and embedded newlines without losing seconds or UTF-8', async () => {
    const emails = ['=formula@example.com', '+plus@example.com', '-minus@example.com', '@prefix@example.com', 'é,"quoted"\r\nline@example.com'];
    for (const email of emails) await record(email, snapshot('day', '2026-12-15', 1, 1));
    const rows = await download('view=report&period=day&start=2026-12-15', 'day-2026-12-15-to-2026-12-15');
    expect(rows.map(r => r.email).sort()).toEqual(emails.map((email, i) => i < 4 ? `'${email}` : email).sort());
    expect(rows[0]).toMatchObject({ runtimeSeconds: '1', runtimeDuration: '0h 00m 01s', runtimeHours: '0.0003', sessionCount: '1', daysUsed: '',
      periodType: 'day', periodStart: '2026-12-15', periodEnd: '2026-12-15', inProgress: 'true', generatedAt: now });
    expect(rows[0].sessionCountStatus).toBeTruthy();
  });
});

describe('Customer spend downloads', () => {
  const query = `view=report&${december}&format=spend&revision=save-a`;
  const rate = { amount: '0.45', unit: 'hour', currency: 'CHF' };
  it('exports stored owners across pages at the saved rate without rounding intermediate charges', async () => {
    directory(alice, bob, cara);
    await record(alice, snapshot('month', '2026-12', 1800));
    await record(bob, snapshot('month', '2026-12', 1800));
    kv._set('admin:usage-reports:settings', { enabled: false, settingsRevision: 3, exportRevision: 'save-a', rate });
    const response = await request(`${query}&limit=1`);
    expect(response.status).toBe(200);
    const lines = (await response.text()).trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/,rate,rate_unit,currency,spend,company_spend$/);
    for (const line of lines.slice(1)) expect(line).toMatch(/,0\.45,hour,CHF,0\.23,0\.45$/);
    const recorded = `view=report&${december}&roster=recorded&limit=1`;
    const first = await report(recorded);
    const second = await report(`${recorded}&cursor=${first.nextCursor}`);
    expect(lines.slice(1).map(line => [line.split(',')[0], Number(line.split(',')[5])]))
      .toEqual([...first.users, ...second.users].map(user => [user.userKey, user.runtimeSeconds]));
    const all = await report(`view=report&${december}&roster=all`);
    const usage = await download(`view=report&${december}`, 'month-2026-12-01-to-2026-12-31');
    expect(usage.map(row => [row.userKey, row.runtimeSeconds])).toEqual(all.users.map(user => [user.userKey, String(user.runtimeSeconds ?? '')]));
    expect(usage.map(row => row.email)).toContain(cara);
    expect(lines.join()).not.toContain(cara);
  });
  it('rejects stale pricing, unpriced downloads, detail, and non-administrators', async () => {
    expect((await request(query)).status).toBe(409);
    kv._set('admin:usage-reports:settings', { enabled: true, settingsRevision: 3, exportRevision: 'save-b', rate });
    expect((await request(query)).status).toBe(409);
    expect((await request(query, await userKeyForEmail(alice))).status).toBe(400);
    role = 'user';
    expect((await request(query)).status).toBe(403);
  });
  it('exports a custom daily sum with recorded zero and no invented distinct counts', async () => {
    await record(alice, snapshot('day', '2026-11-28', 60), snapshot('day', '2026-12-01', 30));
    await record(bob, snapshot('day', '2026-11-28', 0));
    kv._set('admin:usage-reports:settings', { enabled: false, settingsRevision: 3, exportRevision: 'save-a', rate: { ...rate, amount: '36' } });
    const response = await request(`view=report&${custom}&format=spend&revision=save-a`);
    expect(response.status).toBe(200);
    const csv = await response.text();
    expect(csv).toContain('not_derivable');
    expect(csv).toContain(',36,hour,CHF,0.90,0.90');
    expect(csv).toContain(',36,hour,CHF,0.00,0.90');
  });
});

it('filters owners before pagination and binds cursors to the requested roster', async () => {
  directory(alice, bob, cara);
  await record(alice, snapshot('month', '2026-12', 120));
  await record(bob, snapshot('month', '2026-12', 0));
  const query = `view=report&${december}&limit=1`;
  const first = await report(`${query}&roster=recorded`);
  expect(first).toMatchObject({ totalUsers: 2, users: [{ email: alice }] });
  const next = `${query}&cursor=${first.nextCursor}`;
  expect((await request(next)).status).toBe(400);
  expect(await report(`${next}&roster=recorded`)).toMatchObject({ nextCursor: null, users: [{ email: bob, runtimeSeconds: 0 }] });
});
