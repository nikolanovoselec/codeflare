import { Buffer } from 'node:buffer';
import { readUsageCells, readUsagePage, readUsageSeries, selectUsage } from '../../lib/analytics-query';
import { retentionCutoffs } from '../../lib/usage-report-scheduler';
import type { StoredReportSettings } from '../../lib/usage-reports';
import { isUsageRate, spendColumns, spendFields, type UsageRate } from '../../lib/usage-rate';
import { ADMIN_CONFIGURATION_KEYS, emailFromKvKey, listAllKvKeys } from '../../lib/kv-keys';
import { Hono } from 'hono';
import { z } from 'zod';
import { calendarBounds, resolvePeriod, usageCsvLine } from '../../lib/usage-periods';
import type { Env } from '../../types';
import { authMiddleware, requireAdmin, type AuthVariables } from '../../middleware/auth';
import {
  queryAdminUsageRows,
  queryAdminUsageSeries,
  queryAdminUsageSummary,
  queryAdminUsageUser,
  userKeyForEmail,
  type AdminUsageRow,
  type UsagePeriod,
  type UsageSort,
} from '../../lib/admin-usage';

const periods = ['day', 'week', 'month', 'year'] as const;
const sorts = ['runtimeSeconds', 'sessionCount', 'email'] as const;
const directions = ['asc', 'desc'] as const;
const seriesLimits: Record<UsagePeriod, number> = { day: 14, week: 12, month: 12, year: 5 };

const querySchema = z.object({
  period: z.enum([...periods, 'custom'] as const),
  start: z.string(),
  end: z.string().optional(),
  view: z.enum(['report', 'compare', 'breakdown']).optional(),
  sort: z.enum(sorts).default('runtimeSeconds'),
  direction: z.enum(directions).default('desc'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  format: z.enum(['json', 'csv', 'spend']).default('json'),
  revision: z.string().min(1).max(128).optional(),
  roster: z.enum(['recorded', 'all']).optional(),
}).strict();

const cursorSchema = z.object({
  v: z.literal(1),
  period: z.enum(periods),
  start: z.string(),
  sort: z.enum(sorts),
  direction: z.enum(directions),
  lastValue: z.union([z.string(), z.number()]),
  userKey: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

const reportCursor = cursorSchema.extend({
  v: z.literal(2), roster: querySchema.shape.roster, period: querySchema.shape.period, end: z.string().optional(),
  view: z.enum(['report', 'compare', 'breakdown']), source: z.enum(periods), rosterComplete: z.boolean(), missing: z.boolean(),
  lastValue: z.union([z.string(), z.number().int().nonnegative(), z.null()]),
});
type UsageCursor = z.infer<typeof cursorSchema> | z.infer<typeof reportCursor>;

function decodeCursor(raw: string): UsageCursor | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const cursor = z.union([cursorSchema, reportCursor]).parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (cursor.sort === 'email') return typeof cursor.lastValue === 'string' ? cursor : null;
    if (cursor.v === 2 && cursor.missing) return cursor.lastValue === null ? cursor : null;
    return typeof cursor.lastValue === 'number' ? cursor : null;
  } catch {
    return null;
  }
}

function encodeCursor(cursor: UsageCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function cursorValue(row: AdminUsageRow, sort: UsageSort): string | number {
  if (sort === 'email') return row.email;
  return sort === 'sessionCount' ? row.sessionCount : row.runtimeSeconds;
}

type ExportRow = AdminUsageRow | Awaited<ReturnType<typeof readUsagePage>>['users'][number];
type History = Awaited<ReturnType<typeof datedHistory>>;

async function usageCsv(db: D1Database, query: Query, users: ExportRow[], history?: History, rate?: UsageRate) {
  const { period, metadata } = query;
  const { periodStart, periodEnd, generatedAt } = metadata;
  const header = 'userKey,email,accountStatus,dataSince,deletedAt,runtimeSeconds,sessionCount,historyUpdatedAt,'
    + 'periodType,periodStart,periodEnd,timezone,runtimeDuration,runtimeHours,daysUsed,sharePercent,sessionCountStatus,coverage,inProgress,generatedAt';
  // Encode incrementally so a long export never needs a second full-size CSV
  // string. Finish all reads before returning success, including the last column.
  const chunks: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let pending = header + (history ? ',rangeStart,rangeEnd' : '') + (rate ? `,${spendColumns}` : '') + '\r\n';
  function append(line: string) {
    pending += line;
    if (pending.length >= 65536) {
      chunks.push(encoder.encode(pending));
      pending = '';
    }
  }
  if (!history) {
    const total = users.reduce((sum, user) => sum + (user.runtimeSeconds ?? 0), 0);
    for (const user of users) {
      if (rate && user.runtimeSeconds === null) continue;
      const pricing = rate ? spendFields(rate, user.runtimeSeconds!, total) : undefined;
      append(usageCsvLine(user, user, total, { period, ...metadata }, pricing));
    }
  } else {
    const { series, window } = history;
    const range: [string, string] = [period === 'custom' ? periodStart : series[0]?.periodStart ?? periodStart, periodEnd];
    const keys = users.map(user => user.userKey);
    for (const point of series) {
      const column = { source: window.source, from: point.start, to: window.monthly ? point.periodEnd : point.start, monthly: window.monthly };
      const cells = await readUsageCells(db, column, keys);
      const values = new Map(cells.map(cell => [cell.userKey, cell]));
      const bounds = { ...point, period: window.monthly ? 'month' as const : window.source, generatedAt };
      for (const user of users) append(usageCsvLine(user, values.get(user.userKey), point.runtimeSeconds, bounds, range));
    }
  }
  chunks.push(encoder.encode(pending));
  const filename = `codeflare-${rate ? 'spend' : 'usage'}-${history ? 'breakdown-' : ''}${period}-${periodStart}-to-${periodEnd}-UTC.csv`;
  return new Response(new Blob(chunks), { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`,
  } });
}

function parseQuery(url: string, detail = false) {
  const params = new URL(url).searchParams;
  const raw = Object.fromEntries(params.entries());
  if (Object.keys(raw).length !== [...params].length) return null;
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) return null;
  const query = parsed.data;
  const custom = query.period === 'custom';
  const view = query.view ?? (custom ? 'report' : undefined);
  if (query.roster && (detail || !view || query.format !== 'json')) return null;
  if (query.format === 'spend' ? (detail || view !== 'report' || !query.revision) : query.revision !== undefined) return null;
  if ((custom && (view === 'compare' || query.sort === 'sessionCount')) || (!custom && view === 'breakdown')) return null;
  if (detail && view && (query.format !== 'json' || view !== 'report' || query.cursor !== undefined)) return null;
  const now = new Date();
  const range = resolvePeriod(query, now);
  if (!range || (view && range.periodStart > now.toISOString().slice(0, 10))) return null;
  const { periodStart, periodEnd, generatedAt, timezone, inProgress, dailySince } = range;
  const cutoffs = retentionCutoffs(now);
  const outsideRetention = query.period !== 'custom' && query.start < cutoffs[query.period];
  const metadata = { periodStart, periodEnd, generatedAt, timezone, inProgress, dailySince, outsideRetention };
  return { ...query, view, range, metadata, cutoffs };
}

type Query = NonNullable<ReturnType<typeof parseQuery>>;

function historyWindow({ period, start, range }: Query, detail: boolean) {
  const { periodStart, periodEnd, monthly } = range;
  if (period === 'custom') return { source: 'day' as const, from: periodStart, to: periodEnd, monthly };
  if (!detail || period === 'day') return { source: period, to: start, limit: seriesLimits[period] };
  if (period === 'year') return { source: 'month' as const, from: `${start}-01`, to: `${start}-12` };
  return { source: 'day' as const, from: periodStart, to: periodEnd };
}

async function datedHistory(db: D1Database, query: Query, userKey?: string) {
  const window = historyWindow(query, !!userKey);
  const rows = await readUsageSeries(db, window, userKey);
  const series = rows.map(({ latestCaptureStart, ...row }) => {
    const bounds = window.monthly
      ? { periodStart: row.start, periodEnd: calendarBounds('month', row.start.slice(0, 7)).periodEnd }
      : calendarBounds(window.source, row.start);
    // Match the CSV's late-capture rule for any contributor, including owners on other pages.
    return { ...row, periodStart: bounds.periodStart,
      periodEnd: window.monthly && bounds.periodEnd > window.to ? window.to : bounds.periodEnd,
      outsideRetention: row.start < query.cutoffs[window.source],
      partialHistory: latestCaptureStart.slice(0, 10) > bounds.periodStart };
  });
  return { series, window };
}

// The user key already contains the only directory field needed. Avoid a KV
// profile read per account, and discard the whole projection on list failure.
async function usageDirectory(kv: KVNamespace) {
  const keys = await listAllKvKeys(kv, 'user:');
  const emails = new Set(keys.map(key => emailFromKvKey(key.name).trim().toLowerCase()));
  return Object.fromEntries(await Promise.all([...emails].map(async email => [await userKeyForEmail(email), email] as const)));
}

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
app.use('*', authMiddleware);

app.get('/', requireAdmin, async (c) => {
  const query = parseQuery(c.req.url);
  if (!query) return c.json({ error: 'Invalid usage query', code: 'validation_error' }, 400);
  let cursor: UsageCursor | undefined;
  if (query.cursor !== undefined && query.format === 'json') {
    cursor = decodeCursor(query.cursor) ?? undefined;
    if (!cursor
      || (cursor.v === 1 ? !!query.view : cursor.view !== query.view || cursor.end !== query.end || cursor.roster !== query.roster)
      || cursor.period !== query.period
      || cursor.start !== query.start
      || cursor.sort !== query.sort
      || cursor.direction !== query.direction) {
      return c.json({ error: 'Usage cursor does not match this query', code: 'usage_cursor_mismatch' }, 400);
    }
  }

  if (query.view) {
    const { period, start, end, view, sort, direction } = query;
    let rate: UsageRate | undefined;
    if (query.format === 'spend') {
      const settings = await c.env.KV.get<StoredReportSettings>(ADMIN_CONFIGURATION_KEYS.USAGE_REPORT_SETTINGS, 'json');
      if (!settings || settings.exportRevision !== query.revision || !isUsageRate(settings.rate)) {
        return c.json({ error: 'Reload Analytics to use the current company rate.', code: 'usage_rate_changed' }, 409);
      }
      rate = settings.rate;
    }
    const db = c.env.USAGE_DB;
    const selection = await selectUsage(db, query.range, period === 'custom');
    const source = selection.source;
    const directory = await usageDirectory(c.env.KV).catch(() => null);
    const rosterComplete = directory !== null;
    if (!rosterComplete && query.format !== 'json') {
      return c.json({ error: 'User directory unavailable. Retry the export.', code: 'usage_directory_unavailable' }, 503);
    }
    if (cursor && (cursor.v !== 2 || cursor.source !== source || cursor.rosterComplete !== rosterComplete)) {
      return c.json({ error: 'Usage source changed. Restart pagination.', code: 'usage_cursor_mismatch' }, 400);
    }
    const { series, window } = await datedHistory(db, query);
    // Native comparisons include retained owners from earlier columns. Custom
    // breakdowns include daily owners even if an exact native snapshot lags.
    const comparison = (view === 'compare' || (period === 'custom' && source !== 'day')) && series.length
      ? { source: window.source, from: window.from ?? series[0].start, to: window.to } : undefined;
    const { next, ...page } = await readUsagePage(db, selection, {
      sort, direction, comparison, limit: query.format === 'json' ? query.limit : undefined, after: cursor,
    }, query.roster === 'recorded' || rate ? {} : directory ?? {});
    const filters = { period, start, end, view, sort, direction, source, rosterComplete };
    if (query.format !== 'json') return usageCsv(db, query, page.users, view === 'report' ? undefined : { series, window }, rate);
    if (view !== 'report' && series.length) {
      const cells = await readUsageCells(db, { source: window.source, from: window.from ?? series[0].start, to: window.to,
        monthly: window.monthly }, page.users.map(user => user.userKey));
      const values = new Map(cells.map(cell => [`${cell.userKey}:${cell.start}`, cell.runtimeSeconds]));
      for (const user of page.users) user.cells = series.map(point => values.get(`${user.userKey}:${point.start}`) ?? null);
    }
    return c.json({ ...filters, ...query.metadata, ...page, series,
      nextCursor: next ? encodeCursor({ v: 2, roster: query.roster, ...filters, ...next }) : null });
  }
  if (query.period === 'custom' || cursor?.v === 2) return c.json({ error: 'Invalid usage query', code: 'validation_error' }, 400);

  const rowsPromise = queryAdminUsageRows(c.env.USAGE_DB, {
    period: query.period,
    start: query.start,
    sort: query.sort,
    direction: query.direction,
    ...(query.format === 'json' && { limit: query.limit + 1 }),
    ...(cursor && { continuation: { lastValue: cursor.lastValue, userKey: cursor.userKey } }),
  });
  if (query.format === 'csv') return usageCsv(c.env.USAGE_DB, query, await rowsPromise);

  const [rows, summary, series] = await Promise.all([
    rowsPromise,
    queryAdminUsageSummary(c.env.USAGE_DB, query.period, query.start),
    queryAdminUsageSeries(c.env.USAGE_DB, query.period, query.start, seriesLimits[query.period]),
  ]);
  const hasMore = rows.length > query.limit;
  const users = rows.slice(0, query.limit);
  const last = users.at(-1);
  return c.json({
    period: query.period,
    start: query.start,
    ...query.metadata,
    source: query.period,
    sort: query.sort,
    direction: query.direction,
    summary: {
      runtimeSeconds: summary.runtime_seconds,
      sessionCount: summary.session_count,
      activeUsers: summary.active_users,
    },
    dataSince: summary.data_since,
    historyUpdatedAt: summary.history_updated_at,
    series,
    users,
    nextCursor: hasMore && last ? encodeCursor({
      v: 1,
      period: query.period,
      start: query.start,
      sort: query.sort,
      direction: query.direction,
      lastValue: cursorValue(last, query.sort),
      userKey: last.userKey,
    }) : null,
  });
});

app.get('/users/:userKey', requireAdmin, async (c) => {
  const query = parseQuery(c.req.url, true);
  const userKey = c.req.param('userKey');
  if (!query || !userKey || !/^[0-9a-f]{64}$/.test(userKey)) {
    return c.json({ error: 'Invalid usage detail query', code: 'validation_error' }, 400);
  }
  if (query.view) {
    const { period, start, end } = query;
    const selection = await selectUsage(c.env.USAGE_DB, query.range, period === 'custom');
    const { users: [owner] } = await readUsagePage(c.env.USAGE_DB, selection, { ...query, userKey });
    if (!owner) return c.json({ error: 'Usage user not found', code: 'not_found' }, 404);
    const { series } = await datedHistory(c.env.USAGE_DB, query, userKey);
    return c.json({ period, start, end, ...query.metadata, source: selection.source, ...owner, series });
  }
  if (query.period === 'custom') return c.json({ error: 'Invalid usage query', code: 'validation_error' }, 400);
  const user = await queryAdminUsageUser(c.env.USAGE_DB, userKey, query.period, query.start);
  if (!user) return c.json({ error: 'Usage user not found', code: 'not_found' }, 404);
  return c.json({ period: query.period, start: query.start, ...query.metadata, source: query.period, ...user });
});

export default app;
