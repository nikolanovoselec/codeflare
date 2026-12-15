import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { resolvePeriod, durationFields, csvCell, usageCsvLine } from '../../src/lib/usage-periods.ts';

const now = new Date('2026-12-15T12:00:00Z');

test('REQ-SUB-031: inclusive dates use UTC weekdays, leap days and the retained 400 dates', () => {
  const select = (period, start, end) => resolvePeriod({ period, start, end }, now);
  assert.equal(select('week', '2025-12-29').periodEnd, '2026-01-04');
  assert.equal(select('week', '2025-12-30'), null);
  assert.equal(select('month', '2024-02').periodEnd, '2024-02-29');
  assert.equal(select('day', '2026-02-29'), null);
  assert.equal(select('month', '2026-12').inProgress, true);
  assert.equal(select('month', '2026-12').periodEnd, '2026-12-31');
  assert.equal(select('custom', '2025-11-11', '2026-12-15').periodStart, '2025-11-11');
  assert.equal(select('custom', '2025-11-10', '2026-12-15'), null);
  assert.equal(select('custom', '2026-12-14', '2026-12-16'), null);
  assert.equal(select('custom', '2026-12-15', '2026-12-14'), null);
  assert.equal(select('custom', '2026-12-15', '2026-12-15').native, 'day');
  assert.equal(select('custom', '2026-11-30', '2026-12-06').native, 'week');
  assert.equal(select('custom', '2026-11-01', '2026-11-30').native, 'month');
  assert.equal(select('custom', '2026-12-01', '2026-12-15').native, null);
  assert.equal(select('custom', '2026-11-28', '2026-12-04').native, null);
  assert.equal(select('year', '2025').periodEnd, '2025-12-31');
  assert.deepEqual(durationFields(226861), ['63h 01m 01s', '63.0169']);
});

test('REQ-SUB-026: CSV leaves missing metrics blank and protects spreadsheet and quoted identities', () => {
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('=2+2@example.com'), "'=2+2@example.com");
  assert.equal(csvCell(' +formula@example.com'), "' +formula@example.com");
  assert.equal(csvCell('name,"élève"\nteam'), '"name,""élève""\nteam"');
});

function database(sql) {
  return {
    prepare(query) {
      const stmt = sql.prepare(query);
      return { bind(...args) {
        return {
          async all() { return { success: true, results: stmt.all(...args) }; },
          async first() { return stmt.get(...args) ?? null; },
        };
      } };
    },
    batch: statements => Promise.all(statements.map(stmt => stmt.all())),
  };
}

test('REQ-SUB-026: pages, totals and cells reconcile over 400 days of SQLite history', async t => {
  const { readUsagePage, readUsageSeries, readUsageCells } = await import('../../src/lib/analytics-query.ts');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0001_initial.sql', import.meta.url), 'utf8'));
  sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<120)
    INSERT INTO usage_users SELECT printf('%064x', i), i||'@example.com', 'active', '2025-11-10T00:00:00Z', NULL FROM n;
    WITH RECURSIVE days(d) AS (SELECT '2025-11-11' UNION ALL SELECT date(d, '+1 day') FROM days WHERE d<'2026-12-15')
    INSERT INTO usage_periods SELECT user_key, 'day', d, 60, 1, 1, d||'T12:00:00Z' FROM days CROSS JOIN usage_users;`);
  const db = database(sql);
  const range = { source: 'day', from: '2025-11-11', to: '2026-12-15', distinct: false };
  const query = { sort: 'runtimeSeconds', direction: 'desc', limit: 100 };
  const roster = { ['f'.repeat(64)]: 'no-record@example.com' };
  const started = performance.now();
  const page = await readUsagePage(db, range, query, roster);
  assert.equal(page.summary.runtimeSeconds, 2880000);
  assert.equal(page.summary.daysUsed, 400);
  assert.equal(page.summary.sessionCount, null);
  assert.equal(page.summary.activeUsers, 120);
  assert.equal(page.totalUsers, 121);
  assert.equal(page.users.length, 100);
  assert.equal(page.users[0].runtimeSeconds, 24000);
  assert.equal(page.users[0].daysUsed, 400);
  const next = await readUsagePage(db, range, { ...query, after: page.next }, roster);
  assert.equal(next.users.length, 21);
  assert.equal(next.users.at(-1).runtimeSeconds, null);
  assert.equal(new Set([...page.users, ...next.users].map(user => user.userKey)).size, 121);
  const all = await readUsagePage(db, range, { ...query, limit: undefined }, roster);
  const metadata = { period: 'custom', periodStart: range.from, periodEnd: range.to, generatedAt: now.toISOString() };
  const exported = all.users.map(user => usageCsvLine(user, user, all.summary.runtimeSeconds, metadata).trimEnd().split(','));
  assert.deepEqual(exported.map(row => row[0]), [...page.users, ...next.users].map(user => user.userKey));
  assert.equal(exported.reduce((sum, row) => sum + Number(row[5]), 0), 2880000);
  assert.deepEqual(exported[0].slice(8, 15), ['custom', range.from, range.to, 'UTC', '6h 40m 00s', '6.6667', '400']);
  assert.equal(exported.at(-1)[17], 'no_record');
  const window = { source: 'day', from: range.from, to: range.to, monthly: true };
  const series = await readUsageSeries(db, window);
  assert.equal(series.length, 14);
  assert.equal(series[0].runtimeSeconds, 20 * 60 * 120);
  assert.equal(series.at(-1).runtimeSeconds, 15 * 60 * 120);
  const cells = await readUsageCells(db, window, page.users.map(user => user.userKey));
  t.diagnostic(`48,000 rows: two pages, 14 monthly totals and ${cells.length} cells in ${Math.round(performance.now() - started)} ms`);
  assert.equal(cells.length, 1400);
  assert.equal(cells.reduce((sum, cell) => sum + cell.runtimeSeconds, 0), 2400000);
  const last = await readUsagePage(db, range, { ...query, sort: 'email', direction: 'asc' }, roster);
  assert.equal(last.users[0].email, '100@example.com');
  const single = { source: 'day', from: '2026-12-15', to: '2026-12-15', distinct: true };
  const oneDay = await readUsagePage(db, single, query, roster);
  assert.equal(oneDay.summary.sessionCount, 120);
  assert.equal(oneDay.summary.daysUsed, null);
  const previous = await readUsageSeries(db, { source: 'day', to: '2026-12-14', limit: 14 });
  assert.equal(previous.length, 14);
  assert.equal(previous.at(-1).start, '2026-12-14');
});

test('REQ-SUB-026: roster pagination stays complete at 2,000 identities, including a recorded zero', async t => {
  const { readUsagePage } = await import('../../src/lib/analytics-query.ts');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0001_initial.sql', import.meta.url), 'utf8'));
  const db = database(sql);
  const directory = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [i.toString(16).padStart(64, '0'), `user${i}@example.test`]));
  const last = (1999).toString(16).padStart(64, '0');
  sql.prepare('INSERT INTO usage_users VALUES (?, ?, ?, ?, NULL)').run(last, directory[last], 'active', '2026-09-10T00:00:00Z');
  sql.prepare('INSERT INTO usage_periods VALUES (?, ?, ?, 0, 0, 1, ?)').run(last, 'month', '2026-12', now.toISOString());
  const selection = { source: 'month', from: '2026-12', to: '2026-12', distinct: true };
  const query = { sort: 'runtimeSeconds', direction: 'asc', limit: 50 };
  const first = await readUsagePage(db, selection, query, directory);
  assert.equal(first.totalUsers, 2000);
  assert.equal(first.summary.activeUsers, 0);
  assert.equal(first.users[0].userKey, last);
  assert.equal(first.users[0].runtimeSeconds, 0);
  assert.equal(first.users[1].runtimeSeconds, null);
  const seen = new Set(first.users.map(row => row.userKey));
  let after = first.next;
  for (let i = 1; i < 40; i++) {
    assert.ok(after);
    const page = await readUsagePage(db, selection, { ...query, after }, directory);
    for (const row of page.users) seen.add(row.userKey);
    after = page.next;
  }
  assert.equal(after, null);
  assert.equal(seen.size, 2000);
});

test('REQ-SUB-026: an absent custom day has no distinct count, while a stored zero does', async t => {
  const { readUsagePage, selectUsage } = await import('../../src/lib/analytics-query.ts');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0001_initial.sql', import.meta.url), 'utf8'));
  const db = database(sql);
  const date = '2026-12-01';
  const range = resolvePeriod({ period: 'custom', start: date, end: date }, now);
  const summary = async () => (await readUsagePage(db, await selectUsage(db, range, true),
    { sort: 'runtimeSeconds', direction: 'desc' })).summary;
  assert.deepEqual(await summary(), { activeUsers: 0, runtimeSeconds: 0, sessionCount: null, daysUsed: 0 });
  sql.prepare('INSERT INTO usage_users VALUES (?, ?, ?, ?, NULL)').run('a', 'a@example.com', 'active', now.toISOString());
  sql.prepare('INSERT INTO usage_periods VALUES (?, ?, ?, 0, 0, 1, ?)').run('a', 'day', date, now.toISOString());
  assert.deepEqual(await summary(), { activeUsers: 0, runtimeSeconds: 0, sessionCount: 0, daysUsed: null });
});

test('REQ-SUB-026: exact native source is chosen across owners, otherwise use daily seconds and union of dates', async t => {
  const { readUsagePage, selectUsage, readUsageSeries, readUsageCells } = await import('../../src/lib/analytics-query.ts');
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../../migrations/usage/0001_initial.sql', import.meta.url), 'utf8'));
  const db = database(sql);
  const range = resolvePeriod({ period: 'custom', start: '2026-11-28', end: '2026-12-04' }, now);
  const query = { sort: 'runtimeSeconds', direction: 'desc' };
  const add = sql.prepare('INSERT INTO usage_periods VALUES (?, ?, ?, ?, ?, 1, ?)');
  for (const [owner, seconds, days] of [['a', 32400, 7], ['b', 8700, 6], ['c', 4800, 6]]) {
    sql.prepare('INSERT INTO usage_users VALUES (?, ?, ?, ?, NULL)').run(owner, `${owner}@example.com`, 'active', now.toISOString());
    for (let i = 0; i < days; i++) add.run(owner, 'day', new Date(Date.UTC(2026, 10, 28 + i)).toISOString().slice(0, 10), seconds, 1, now.toISOString());
  }
  const selected = await selectUsage(db, range, true);
  const page = await readUsagePage(db, selected, query);
  assert.deepEqual(page.summary, { runtimeSeconds: 307800, daysUsed: 7, sessionCount: null, activeUsers: 3 });
  assert.deepEqual(page.users.map(u => u.runtimeSeconds), [226800, 52200, 28800]);
  const series = await readUsageSeries(db, selected);
  const lines = [];
  for (const point of series) {
    const column = await readUsageCells(db, { source: 'day', from: point.start, to: point.start }, ['a', 'b', 'c']);
    const meta = { period: 'day', periodStart: point.start, periodEnd: point.start, generatedAt: now.toISOString() };
    for (const owner of page.users) {
      lines.push(usageCsvLine(owner, column.find(cell => cell.userKey === owner.userKey), point.runtimeSeconds,
        meta, [selected.from, selected.to]).trimEnd().split(','));
    }
  }
  assert.equal(lines.length, 21);
  assert.equal(lines.reduce((sum, row) => sum + Number(row[5]), 0), 307800);
  assert.deepEqual(lines[20].slice(-2), ['2026-11-28', '2026-12-04']);
  assert.equal(lines[20][5], '');
  const week = resolvePeriod({ period: 'custom', start: '2026-11-30', end: '2026-12-06' }, now);
  assert.equal((await selectUsage(db, week, true)).source, 'day');
  add.run('a', 'week', '2026-11-30', 3600, 1, now.toISOString());
  const native = await selectUsage(db, week, true);
  assert.equal((await readUsagePage(db, native, { ...query, userKey: 'b' })).users.length, 0);
  const detail = await readUsagePage(db, native, { ...query, userKey: 'a' });
  assert.deepEqual(detail.summary, { runtimeSeconds: 3600, daysUsed: null, sessionCount: 1, activeUsers: 1 });
  assert.equal(detail.users[0].sharePercent, 100);
});
