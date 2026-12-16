import type { UsageDirection, UsagePeriod, UsageSort } from './admin-usage';
import type { resolvePeriod } from './usage-periods';

interface Selection {
  source: UsagePeriod;
  from: string;
  to: string;
  distinct: boolean;
}

// Resolve the source once for the organization, including on user detail. A missing
// owner in an otherwise populated native period must not borrow a daily total.
export async function selectUsage(db: D1Database, range: NonNullable<ReturnType<typeof resolvePeriod>>, custom: boolean): Promise<Selection> {
  const { native, periodStart, periodEnd } = range;
  if (native) {
    const key = periodStart.slice(0, native === 'month' ? 7 : native === 'year' ? 4 : 10);
    if (!custom || await db.prepare(
      'SELECT 1 FROM usage_periods WHERE period_kind = ? AND period_start = ? LIMIT 1',
    ).bind(native, key).first()) return { source: native, from: key, to: key, distinct: true };
  }
  return { source: 'day', from: periodStart, to: periodEnd, distinct: false };
}

interface PageOptions {
  sort: UsageSort;
  direction: UsageDirection;
  limit?: number;
  after?: { missing: boolean; lastValue: number | string | null; userKey: string };
  userKey?: string;
  comparison?: { source: UsagePeriod; from: string; to: string };
}

interface PageRow {
  userKey: string;
  email: string;
  accountStatus: 'active' | 'deleted';
  deletedAt: string | null;
  dataSince: string | null;
  runtimeSeconds: number | null;
  sessionCount: number | null;
  daysUsed: number | null;
  historyUpdatedAt: string | null;
  totalUsers: number;
  totalSeconds: number;
  totalSessions: number | null;
  totalDays: number | null;
  activeUsers: number;
  earliest: string | null;
  latest: string | null;
}

function share(seconds: number | null, total: number) {
  return seconds === null || !total ? null : seconds * 100 / total;
}

// One statement keeps the totals, ordered page and shares on the same snapshot.
// Period keys are canonical ISO strings: BETWEEN includes both complete UTC dates.
export async function readUsagePage(db: D1Database, range: Selection, options: PageOptions, directory: Record<string, string> = {}) {
  const { distinct, source, from, to } = range;
  const { after, comparison, limit } = options;
  const sort = { email: 'email', runtimeSeconds: 'runtimeSeconds', sessionCount: 'sessionCount' }[options.sort];
  const asc = options.direction === 'asc';
  const args: (string | number)[] = [source, from, to, JSON.stringify(directory)];
  if (comparison) args.push(comparison.source, comparison.from, comparison.to);
  if (!distinct) args.push(source, from, to);
  let where = '';
  if (options.userKey) {
    where = 'WHERE userKey = ? AND missing = 0';
    args.push(options.userKey);
  } else if (after) {
    const missing = Number(after.missing);
    const seek = after.lastValue === null ? 'userKey > ?' : `(${sort} ${asc ? '>' : '<'} ? OR (${sort} = ? AND userKey > ?))`;
    where = `WHERE missing > ? OR (missing = ? AND ${seek})`;
    args.push(missing, missing);
    if (after.lastValue !== null) args.push(after.lastValue, after.lastValue);
    args.push(after.userKey);
  }
  if (limit) args.push(limit + 1);
  const result = await db.prepare(`WITH selected AS (
    SELECT user_key, SUM(runtime_seconds) AS runtimeSeconds, MAX(updated_at) AS historyUpdatedAt,
      ${distinct ? 'MAX(session_count)' : 'NULL'} AS sessionCount,
      ${distinct ? 'NULL' : 'SUM(runtime_seconds > 0)'} AS daysUsed
    FROM usage_periods WHERE period_kind = ? AND period_start BETWEEN ? AND ? GROUP BY user_key
  ), identities AS (
    SELECT key AS user_key, value AS email FROM json_each(?)
    UNION ALL SELECT user_key, NULL FROM selected
    ${comparison ? 'UNION ALL SELECT user_key, NULL FROM usage_periods WHERE period_kind = ? AND period_start BETWEEN ? AND ?' : ''}
  ), owners AS (
    SELECT user_key, MAX(email) AS email FROM identities GROUP BY user_key
  ), users AS (
    SELECT o.user_key AS userKey, COALESCE(u.email, o.email) AS email,
      COALESCE(u.account_status, 'active') AS accountStatus, u.deleted_at AS deletedAt, u.data_since AS dataSince,
      s.runtimeSeconds, s.sessionCount, s.daysUsed, s.historyUpdatedAt, s.user_key IS NULL AS missing
    FROM owners o LEFT JOIN usage_users u USING(user_key) LEFT JOIN selected s USING(user_key)
  ), totals AS (
    SELECT COUNT(*) AS totalUsers, COALESCE(SUM(runtimeSeconds), 0) AS totalSeconds,
      ${distinct ? 'COALESCE(SUM(sessionCount), 0)' : 'NULL'} AS totalSessions,
      ${distinct ? 'NULL' : `(SELECT COUNT(DISTINCT period_start) FROM usage_periods
        WHERE period_kind = ? AND period_start BETWEEN ? AND ? AND runtime_seconds > 0)`} AS totalDays,
      COUNT(CASE WHEN runtimeSeconds > 0 THEN 1 END) AS activeUsers,
      MIN(CASE WHEN missing = 0 THEN dataSince END) AS earliest, MAX(historyUpdatedAt) AS latest FROM users
  ) SELECT * FROM totals LEFT JOIN (SELECT * FROM users ${where}
      ORDER BY missing, ${sort} ${asc ? 'ASC' : 'DESC'}, userKey ASC ${limit ? 'LIMIT ?' : ''}) page ON TRUE
    ORDER BY missing, ${sort} ${asc ? 'ASC' : 'DESC'}, userKey ASC`).bind(...args).all<PageRow>();
  if (!result.success || !result.results.length) throw new Error('D1 usage page failed');
  const first = result.results[0];
  const users = result.results.slice(0, limit).filter(row => row.userKey).map(row => ({
    userKey: row.userKey, email: row.email, accountStatus: row.accountStatus, deletedAt: row.deletedAt,
    dataSince: row.dataSince, historyUpdatedAt: row.historyUpdatedAt, runtimeSeconds: row.runtimeSeconds,
    sessionCount: row.sessionCount, daysUsed: row.daysUsed, sharePercent: share(row.runtimeSeconds, first.totalSeconds),
    cells: [] as (number | null)[],
  }));
  const last = users.at(-1);
  return {
    summary: { runtimeSeconds: first.totalSeconds, sessionCount: first.totalSessions, daysUsed: first.totalDays, activeUsers: first.activeUsers },
    totalUsers: first.totalUsers, dataSince: first.earliest, historyUpdatedAt: first.latest, users,
    next: limit && result.results.length > limit && last
      ? { missing: last.runtimeSeconds === null, lastValue: last[options.sort], userKey: last.userKey } : null,
  };
}

interface HistoryWindow {
  source: UsagePeriod;
  from?: string;
  to: string;
  limit?: number;
  monthly?: boolean;
}

interface Aggregate {
  start: string;
  runtimeSeconds: number;
  sessionCount: number | null;
  daysUsed: number | null;
  historyUpdatedAt: string;
}

// Both axes use the same grouping. A clipped month is still made of daily
// records, so its session counts cannot be combined into a distinct count.
function historyStatement(db: D1Database, window: HistoryWindow, keys?: string[], owner?: string) {
  const { source, from, to, limit, monthly } = window;
  const args: (string | number)[] = [];
  const start = monthly ? "MAX(substr(period_start, 1, 7) || '-01', ?)" : 'period_start';
  if (monthly && from) args.push(from);
  args.push(source, to);
  if (from) args.push(from);
  if (keys) args.push(JSON.stringify(keys));
  if (owner) args.push(owner);
  if (limit) args.push(limit);
  return db.prepare(`SELECT ${keys ? 'user_key AS userKey,' : 'MAX(data_since) AS latestCaptureStart,'} ${start} AS start,
      SUM(runtime_seconds) AS runtimeSeconds, MAX(updated_at) AS historyUpdatedAt,
      ${monthly ? 'NULL' : 'SUM(session_count)'} AS sessionCount,
      ${monthly ? 'COUNT(DISTINCT CASE WHEN runtime_seconds > 0 THEN period_start END)' : 'NULL'} AS daysUsed
    FROM usage_periods ${keys ? '' : 'JOIN usage_users USING (user_key)'}
    WHERE period_kind = ? AND period_start <= ?
      ${from ? 'AND period_start >= ?' : ''}
      ${keys ? 'AND user_key IN (SELECT value FROM json_each(?))' : ''}
      ${owner ? 'AND user_key = ?' : ''}
    GROUP BY ${keys ? 'user_key,' : ''} start ORDER BY start DESC ${limit ? 'LIMIT ?' : ''}`).bind(...args);
}

export async function readUsageSeries(db: D1Database, window: HistoryWindow, owner?: string) {
  const result = await historyStatement(db, window, undefined, owner).all<Aggregate & { latestCaptureStart: string }>();
  if (!result.success) throw new Error('D1 usage series failed');
  return result.results.reverse();
}

export async function readUsageCells(db: D1Database, window: HistoryWindow, keys: string[]) {
  if (!keys.length) return [];
  const result = await historyStatement(db, window, keys).all<Aggregate & { userKey: string }>();
  if (!result.success) throw new Error('D1 usage cells failed');
  return result.results;
}
