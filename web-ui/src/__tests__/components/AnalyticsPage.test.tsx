import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { createRouter } from '@solidjs/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsDetail, getAnalyticsReport } from '../../api/analytics';
import AnalyticsPage from '../../components/admin/AnalyticsPage';
import AnalyticsUserDetail from '../../components/admin/AnalyticsUserDetail';

import { UsageRateProvider } from '../../components/admin/UsageRate';

let settings: Record<string, unknown>;
let acceptSave: boolean;
vi.mock('../../components/admin/AdministrationLayout', () => ({
  useAdministration: () => ({ revision: 3, sections: { usageReports: settings } }),
  useAdministrationRefresh: () => () => {},
}));
vi.mock('../../api/client', () => ({
  previewConfiguration: async () => ({ baseRevision: 3, changes: [{ field: 'rate' }], warnings: [] }),
  startConfigurationRun: async (section: string, revision: number, values: Record<string, unknown>) => {
    if (!acceptSave || revision !== 3 || section !== 'usageReports') throw new Error('conflicting edit');
    settings = { ...values, settingsRevision: 4, ...(values.rate !== undefined && { exportRevision: 'save:b' }) };
    return new Response(JSON.stringify({ type: 'snapshot', run: { section, runId: 'save:b', state: 'succeeded', resultingRevision: 4 } }) + '\n');
  },
}));
vi.mock('../../api/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/analytics')>(),
  getAnalyticsReport: vi.fn(),
  getAnalyticsDetail: vi.fn(),
}));

type Report = Awaited<ReturnType<typeof getAnalyticsReport>>;
type User = Report['users'][number];
const generatedAt = '2026-12-15T12:00:00.000Z';
const historyUpdatedAt = '2026-12-15T11:54:17.007Z';
const dataSince = '2026-09-02T01:39:17.004Z';
const alex: User = {
  userKey: 'a'.repeat(64), email: 'alex@example.com', accountStatus: 'active', deletedAt: null,
  dataSince, historyUpdatedAt, runtimeSeconds: 34380, sessionCount: 2, daysUsed: null, sharePercent: 100, cells: [],
};
const missing: User = {
  userKey: 'b'.repeat(64), email: 'roster@example.com', accountStatus: 'active', deletedAt: null,
  dataSince: null, historyUpdatedAt: null, runtimeSeconds: null, sessionCount: null,
  daysUsed: null, sharePercent: null, cells: [],
};
const deleted: User = {
  ...alex, userKey: 'c'.repeat(64), email: 'former@example.com', accountStatus: 'deleted',
  deletedAt: '2026-12-10T00:00:00.000Z', historyUpdatedAt: '2026-09-30T12:00:00.000Z',
  runtimeSeconds: 7200, sessionCount: 1,
};
const september = {
  start: '2026-09', periodStart: '2026-09-01', periodEnd: '2026-09-30',
  runtimeSeconds: 7200, sessionCount: 1, partialHistory: true, historyUpdatedAt: deleted.historyUpdatedAt!,
};
const december: Report = {
  period: 'month', start: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31',
  timezone: 'UTC', source: 'month', inProgress: true, generatedAt, historyUpdatedAt, dataSince,
  sort: 'runtimeSeconds', direction: 'desc', nextCursor: null, rosterComplete: true, totalUsers: 2,
  summary: { runtimeSeconds: 34380, activeUsers: 1, sessionCount: 2, daysUsed: null },
  series: [september, { start: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31',
    runtimeSeconds: 34380, sessionCount: 2, historyUpdatedAt }],
  users: [alex, missing],
};
const past: Report = {
  ...december, start: september.start, periodStart: september.periodStart, periodEnd: september.periodEnd,
  inProgress: false, historyUpdatedAt: september.historyUpdatedAt, series: [september], users: [deleted, missing],
  summary: { runtimeSeconds: 7200, activeUsers: 1, sessionCount: 1, daysUsed: null },
};
const week: Report = {
  ...december, period: 'week', start: '2026-12-14', periodStart: '2026-12-14', periodEnd: '2026-12-20', source: 'week',
  summary: { ...december.summary, runtimeSeconds: 5400 }, users: [{ ...alex, runtimeSeconds: 5400 }, missing],
  series: [{ start: '2026-12-14', periodStart: '2026-12-14', periodEnd: '2026-12-20',
    runtimeSeconds: 5400, sessionCount: 2, historyUpdatedAt }],
};
const days = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
const customUsers: User[] = [
  { ...alex, runtimeSeconds: 226800, sharePercent: 73.6842, daysUsed: 7, cells: [8, 10, 9, 12, 6, 10, 8] },
  { ...alex, email: 'sam@example.com', userKey: 'd'.repeat(64), runtimeSeconds: 52200, sharePercent: 16.9591,
    daysUsed: 7, cells: [2, 1.5, 2, 2.5, 1.5, 3, 2] },
  { ...deleted, runtimeSeconds: 28800, sharePercent: 9.3567, daysUsed: 5, cells: [0, 1, 0, 3, 1.5, 1.5, 1] },
].map(user => ({ ...user, sessionCount: null, historyUpdatedAt: '2026-12-05T00:09:00.000Z',
  cells: user.cells.map(hours => hours * 3600) }));
const custom: Report = {
  ...december, period: 'custom', start: days[0], end: days[6], periodStart: days[0], periodEnd: days[6],
  source: 'day', inProgress: false, historyUpdatedAt: customUsers[0].historyUpdatedAt,
  summary: { runtimeSeconds: 307800, activeUsers: 3, sessionCount: null, daysUsed: 7 },
  users: customUsers, totalUsers: 3,
  series: days.map((date, index) => ({ start: date, periodStart: date, periodEnd: date,
    runtimeSeconds: [36000, 45000, 39600, 63000, 32400, 52200, 39600][index], sessionCount: 3,
    historyUpdatedAt: index === 6 ? '2026-12-05T00:09:00.000Z' : `${date}T23:55:00.000Z` })),
};
const customQuery = 'period=custom&start=2026-11-28&end=2026-12-04';
const decemberDates = /\b1\b.*31 Dec\w* 2026/i;
const customDates = /28 Nov\w*.*\b4 Dec\w* 2026/i;
const ranking = /^usage by user/i;
const ordering = { sort: 'runtimeSeconds', direction: 'desc' };

// Resolve by the applied filter rather than by call order: a wrong date, view or
// cursor must not accidentally get a successful fixture for the right page.
function serve(...pages: { report: Report; view?: 'compare'; cursor?: string; pending?: Promise<void> }[]) {
  vi.mocked(getAnalyticsReport).mockImplementation(async query => {
    const page = pages.find(({ report, view, cursor }) =>
      query.view === (view ?? (report.period === 'custom' ? 'breakdown' : 'report')) &&
      query.period === report.period && query.start === report.start &&
      ('end' in query ? query.end : undefined) === ('end' in report ? report.end : undefined) &&
      (query.sort ?? 'runtimeSeconds') === report.sort && (query.direction ?? 'desc') === report.direction &&
      query.cursor === cursor);
    if (!page) throw new Error(`Unexpected Analytics query: ${JSON.stringify(query)}`);
    await page.pending;
    if (query.roster === 'all') return page.report;
    const recorded = (user: User) => user.runtimeSeconds !== null || user.cells.some(cell => cell !== null);
    const following = page.report.nextCursor && pages.find(candidate => candidate.cursor === page.report.nextCursor);
    return { ...page.report, users: page.report.users.filter(recorded),
      nextCursor: following && !following.report.users.some(recorded) ? null : page.report.nextCursor };
  });
}

const Router = createRouter({
  scrollRestoration: false,
  routes: [
    { path: '/admin/analytics', component: AnalyticsPage },
    { path: '/admin/analytics/users/:userKey', component: AnalyticsUserDetail },
  ],
});

function mount(search = '', path = '/admin/analytics') {
  history.replaceState({}, '', `${path}?${search}`);
  return render(() => <Router>{props => <UsageRateProvider>{props.children}</UsageRateProvider>}</Router>);
}

const users = () => screen.findByRole('table', { name: ranking });
const row = (table: HTMLElement, name: RegExp) => within(table).getByRole('row', { name });
const button = (name: RegExp) => screen.getByRole('button', { name });
const params = () => Object.fromEntries(new URLSearchParams(location.search));
const setDate = (name: RegExp, value: string) => {
  const field = screen.getByLabelText(name, { selector: 'input' });
  fireEvent.input(field, { target: { value } });
  fireEvent.change(field, { target: { value } });
};
function download(name: RegExp, filename: string, query: Record<string, string>) {
  const link = screen.getByRole('link', { name });
  const url = new URL(link.getAttribute('href')!, location.href);
  expect(url.origin).toBe(location.origin);
  expect(url.pathname).toBe('/api/admin/usage');
  expect(Object.fromEntries(url.searchParams)).toEqual({ ...query, format: 'csv' });
  expect(link).toHaveAttribute('download', `codeflare-usage-${filename}-UTC.csv`);
}
function noDownloads() {
  expect(document.querySelector('a[href*="format=csv"], a[download][href]')).toBeNull();
}

beforeEach(() => {
  settings = { enabled: false };
  acceptSave = false;
  vi.setSystemTime(new Date(generatedAt));
  vi.stubGlobal('scrollTo', vi.fn());
  serve({ report: december });
});
afterEach(() => {
  cleanup();
  history.replaceState({}, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Analytics historical usage presentation', () => {
  it('starts on the current UTC month with the full calendar span, elapsed date and users before history', async () => {
    mount();
    const table = await users();
    expect(table).toHaveAccessibleName(decemberDates);
    expect(table).toHaveAccessibleName(/UTC/);
    expect(button(/^month$/i)).toHaveAttribute('aria-pressed', 'true');
    expect(button(/next (month|period)/i)).toBeDisabled();
    expect(document.body).toHaveTextContent(/in progress/i);
    expect(document.body).toHaveTextContent(/through 15 Dec/i);
    expect(document.body).toHaveTextContent(/latest record.*11:54/i);
    expect(within(table).getByRole('columnheader', { name: /^runtime/i })).toHaveAttribute('aria-sort', 'descending');
    expect(row(table, /alex@/)).toHaveTextContent(/9h 33m.*100%/i);
    expect(table).not.toHaveTextContent(missing.email);
    expect(row(table, /all users/i)).toHaveTextContent(/9h 33m.*100%.*2/);
    const historyHeading = screen.getByRole('heading', { name: /period history|runtime history/i });
    expect(table.compareDocumentPosition(historyHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    download(/^export csv$/i, 'month-2026-12-01-to-2026-12-31',
      { view: 'report', period: 'month', start: '2026-12', ...ordering });
  });

  it('requests the selected period immediately rather than leaving day totals under a week selection', async () => {
    const day: Report = { ...december, period: 'day', source: 'day', start: '2026-12-15',
      periodStart: '2026-12-15', periodEnd: '2026-12-15', series: [] };
    serve({ report: day }, { report: week });
    mount('period=day&start=2026-12-15');
    expect(await users()).toHaveTextContent('9h 33m');
    fireEvent.click(button(/^week$/i));
    const table = await screen.findByRole('table', { name: /14.*20 Dec\w* 2026/i });
    expect(table).toHaveTextContent('1h 30m');
    expect(table).not.toHaveTextContent('9h 33m');
    expect(params()).toMatchObject({ period: 'week', start: '2026-12-14' });
    expect(screen.getByLabelText(/week|monday/i, { selector: 'input' })).toHaveValue('2026-12-14');
    expect(document.body).toHaveTextContent(/Monday/i);
    expect(button(/next (week|period)/i)).toBeDisabled();
  });

  it.each(['report', 'compare'] as const)('steps to the previous and next UTC day across a month boundary in %s', async view => {
    const page = (start: string) => {
      const point = { start, periodStart: start, periodEnd: start, runtimeSeconds: 34380, sessionCount: 2, historyUpdatedAt };
      const report: Report = { ...december, period: 'day', source: 'day', start, periodStart: start, periodEnd: start,
        inProgress: false, series: [point], users: december.users.map(user => ({ ...user, cells: view === 'compare' ? [user.runtimeSeconds] : [] })) };
      return { report, view: view === 'compare' ? 'compare' as const : undefined };
    };
    serve(page('2026-11-30'), page('2026-12-01'));
    mount(`period=day&start=2026-12-01&view=${view}`);
    const check = async (start: string, label: RegExp) => {
      if (view === 'compare') await screen.findByRole('columnheader', { name: label });
      else await screen.findByRole('table', { name: label });
      expect(params()).toMatchObject({ period: 'day', start, view });
    };
    await check('2026-12-01', /1 Dec 2026/);
    fireEvent.click(button(/^previous day$/i));
    await check('2026-11-30', /30 Nov 2026/);
    fireEvent.click(button(/^next day$/i));
    await check('2026-12-01', /1 Dec 2026/);
  });

  it('charts actual period aggregates, shows snapshot freshness, and exposes a download', async () => {
    const day = '2026-09-03';
    const updated = '2026-09-03T11:54:17.007Z';
    serve({ report: { ...december, period: 'day', source: 'day', start: day, periodStart: day, periodEnd: day,
      inProgress: false, historyUpdatedAt: updated, users: [{ ...alex, historyUpdatedAt: updated }, missing],
      series: [
        { start: '2026-09-02', periodStart: '2026-09-02', periodEnd: '2026-09-02', runtimeSeconds: 7200,
          sessionCount: 1, historyUpdatedAt: '2026-09-02T23:54:17.007Z' },
        { start: day, periodStart: day, periodEnd: day, runtimeSeconds: 34380, sessionCount: 2, historyUpdatedAt: updated },
      ] } });
    mount(`period=day&start=${day}`);
    expect(await users()).toHaveTextContent('9h 33m');
    expect(button(/2 Sep.*2h 00m/i)).toBeVisible();
    expect(button(/3 Sep.*9h 33m/i)).toBeVisible();
    fireEvent.click(screen.getByText(/about runtime|data coverage/i));
    expect(document.body).toHaveTextContent(/can lag|may lag/i);
    expect(document.body).toHaveTextContent(/excludes usage before collection began|not backfilled/i);
    expect(document.body).toHaveTextContent(updated);
    expect(document.body).toHaveTextContent(dataSince);
    download(/^export csv$/i, 'day-2026-09-03-to-2026-09-03', { view: 'report', period: 'day', start: day, ...ordering });
  });

  it('charts earlier history when the selected period has no aggregate row', async () => {
    serve({ report: { ...december, dataSince: null, historyUpdatedAt: null, users: [missing], totalUsers: 1,
      summary: { runtimeSeconds: 0, activeUsers: 0, sessionCount: 0, daysUsed: null }, series: [september] } });
    mount();
    expect(await screen.findByRole('button', { name: /Sep.*2h 00m/i })).toBeVisible();
    expect(document.body).not.toHaveTextContent(/no historical usage yet/i);
    expect(document.body).toHaveTextContent(/no (selected-period row|matching usage|usage recorded|recorded usage)/i);
    expect(document.body).not.toHaveTextContent(/latest record[^:]*:\s*(30 Sep|2026-09-30)/i);
    fireEvent.click(screen.getByRole('checkbox', { name: /show all accounts/i }));
    await screen.findByText(missing.email);
    expect(row(await users(), /roster@/)).toHaveTextContent(/no record/i);
  });

  it('shows no history without losing the roster or inventing a zero share or freshness', async () => {
    serve({ report: { ...december, dataSince: null, historyUpdatedAt: null, users: [missing], totalUsers: 1,
      summary: { runtimeSeconds: 0, activeUsers: 0, sessionCount: 0, daysUsed: null }, series: [] } });
    mount();
    expect(await users()).not.toHaveTextContent(missing.email);
    fireEvent.click(screen.getByRole('checkbox', { name: /show all accounts/i }));
    await screen.findByText(missing.email);
    const roster = row(await users(), /roster@/);
    expect(roster).toHaveTextContent(/no record/i);
    expect(roster).not.toHaveTextContent(/0m|0%/);
    expect(document.body).toHaveTextContent(/no historical usage yet|no history/i);
    expect(document.body).not.toHaveTextContent(/latest record:\s*15 Dec/i);
  });

  it('distinguishes recorded zero, sub-minute runtime, late collection and roster-only accounts', async () => {
    const zero = { ...alex, email: 'zero@example.com', userKey: 'e'.repeat(64), runtimeSeconds: 0, sessionCount: 0, sharePercent: 0 };
    const late = { ...alex, dataSince: '2026-12-10T00:00:00.000Z', runtimeSeconds: 42, sessionCount: 1 };
    serve({ report: { ...december, users: [late, zero, missing], totalUsers: 3,
      summary: { ...december.summary, runtimeSeconds: 42, sessionCount: 1 },
      series: [{ ...december.series[1], runtimeSeconds: 42, sessionCount: 1 }] } });
    mount();
    const table = await users();
    expect(row(table, /alex@/)).toHaveTextContent(/42s/);
    expect(row(table, /alex@/)).toHaveTextContent(/partial|since 10 Dec|since 2026-12-10/i);
    expect(row(table, /zero@/)).toHaveTextContent(/0[ms].*0%/);
    expect(row(table, /zero@/)).not.toHaveTextContent(/no record/i);
    expect(table).not.toHaveTextContent(missing.email);
    fireEvent.click(screen.getByRole('checkbox', { name: /show all accounts/i }));
    await screen.findByText(missing.email);
    const roster = row(await users(), /roster@/);
    expect(roster).toHaveTextContent(/no record/i);
    expect(within(roster).queryByRole('link')).toBeNull();
  });

  it('makes exact runtime accessible without hovering over rounded minutes', async () => {
    const runtimeSeconds = 34381;
    serve({ report: { ...december, summary: { ...december.summary, runtimeSeconds },
      users: [{ ...alex, runtimeSeconds }, missing], series: [{ ...december.series[1], runtimeSeconds }] } });
    mount();
    const owner = row(await users(), /alex@/);
    expect(owner).toHaveTextContent('9h 33m');
    expect(within(owner).getByRole('cell', { name: /34,?381\s*s|9h 33m 0?1s/i })).toBeVisible();
    expect(document.body).toHaveTextContent(/round|truncat|whole minutes/i);
  });

  it('warns when retained rows do not represent all current owners', async () => {
    serve({ report: { ...past, outsideRetention: true } });
    mount('period=month&start=2026-09');
    expect(await users()).toHaveTextContent(deleted.email);
    expect(document.body).toHaveTextContent(/outside.*retention/i);
  });

  it('marks incomplete directory results and blocks both all-user downloads', async () => {
    serve({ report: { ...custom, rosterComplete: false } });
    mount(customQuery);
    expect(await users()).toHaveTextContent(alex.email);
    expect(document.body).toHaveTextContent(/incomplete|directory unavailable/i);
    noDownloads();
  });
});

describe('Applied Analytics selection (REQ-SUB-029, REQ-SUB-031)', () => {
  it.each(['period=month&start=2026-13', 'period=week&start=2026-12-15',
    'period=custom&start=2026-11-28', 'period=day&start=2026-02-29'])('falls back to the UTC month for an invalid link: %s', async search => {
    mount(search);
    expect(await users()).toHaveAccessibleName(decemberDates);
    expect(button(/^month$/i)).toHaveAttribute('aria-pressed', 'true');
  });

  it('normalizes a picked week date to Monday and steps across the year boundary', async () => {
    const newYear: Report = { ...week, start: '2025-12-29', periodStart: '2025-12-29', periodEnd: '2026-01-04',
      inProgress: false, dataSince: null, historyUpdatedAt: null, users: [], totalUsers: 0, series: [],
      summary: { runtimeSeconds: 0, sessionCount: 0, activeUsers: 0, daysUsed: null } };
    const next = { ...newYear, start: '2026-01-05', periodStart: '2026-01-05', periodEnd: '2026-01-11' };
    serve({ report: week }, { report: newYear }, { report: next });
    mount('period=week&start=2026-12-14');
    await users();
    setDate(/week|monday/i, '2026-01-01');
    await waitFor(() => expect(document.body).toHaveTextContent(/29 Dec\w* 2025.*4 Jan\w* 2026/i));
    expect(params()).toMatchObject({ period: 'week', start: '2025-12-29' });
    fireEvent.click(button(/next (week|period)/i));
    await waitFor(() => expect(document.body).toHaveTextContent(/5.*11 Jan\w* 2026/i));
    expect(params().start).toBe('2026-01-05');
    fireEvent.click(button(/previous (week|period)/i));
    await waitFor(() => expect(params().start).toBe('2025-12-29'));
  });

  it('applies a year immediately with its UTC calendar end and no forward navigation', async () => {
    const year: Report = { ...december, period: 'year', source: 'year', start: '2026', periodStart: '2026-01-01',
      series: [{ ...december.series[1], start: '2026', periodStart: '2026-01-01' }] };
    serve({ report: december }, { report: year });
    mount();
    await users();
    fireEvent.click(button(/^year$/i));
    expect(await screen.findByRole('table', { name: /1 Jan\w*.*31 Dec\w* 2026/i })).toBeVisible();
    expect(params()).toMatchObject({ period: 'year', start: '2026' });
    expect(button(/next (year|period)/i)).toBeDisabled();
  });

  it('keeps the applied report and URL during custom editing, then round-trips the inclusive range', async () => {
    serve({ report: december }, { report: custom });
    const initial = mount('period=month&start=2026-12');
    await users();
    const applied = location.href;
    fireEvent.click(button(/^custom$/i));
    setDate(/^from/i, days[0]);
    setDate(/^to\b/i, days[6]);
    expect(document.body).toHaveTextContent(/inclusive.*UTC|UTC.*inclusive/i);
    expect(location.href).toBe(applied);
    const old = await users();
    expect(old).toHaveAccessibleName(decemberDates);
    expect(old).toHaveTextContent('9h 33m');
    const link = within(old).getByRole('link', { name: /alex@/ });
    expect(new URL(link.getAttribute('href')!, location.href).searchParams.get('start')).toBe('2026-12');
    noDownloads();
    fireEvent.click(button(/^apply/i));
    expect(await screen.findByRole('table', { name: /usage by user.*28 Nov/i })).toHaveTextContent('85h 30m');
    expect(params()).toMatchObject({ period: 'custom', start: days[0], end: days[6] });
    const saved = location.search.slice(1);
    initial.unmount();
    mount(saved);
    expect(await users()).toHaveAccessibleName(customDates);
    expect(screen.getByLabelText(/^from/i)).toHaveValue(days[0]);
    expect(screen.getByLabelText(/^to\b/i)).toHaveValue(days[6]);
    setDate(/^to\b/i, '2026-12-05');
    expect(await users()).toHaveTextContent('85h 30m');
    expect(params().end).toBe(days[6]);
    noDownloads();
  });

  it.each([
    ['2026-12-03', '2026-12-02', /before|after|order|reversed/i],
    ['2026-12-15', '2026-12-16', /future|today|15 Dec/i],
    ['2025-11-10', '2026-12-15', /11 Nov\w* 2025|2025-11-11/i],
  ] as const)('rejects invalid custom dates %s to %s without replacing the report', async (from, to, reason) => {
    mount();
    await users();
    const applied = location.href;
    fireEvent.click(button(/^custom$/i));
    setDate(/^from/i, from);
    setDate(/^to\b/i, to);
    fireEvent.click(button(/^apply/i));
    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent(reason);
    if (from === '2025-11-10') expect(error).toHaveTextContent(/week|month|year/i);
    expect(location.href).toBe(applied);
    expect(await users()).toHaveAccessibleName(decemberDates);
    noDownloads();
  });

  it('allows one day at the retention boundary and keeps a stored zero session count', async () => {
    const start = '2025-11-11';
    const updated = `${start}T12:00:00.000Z`;
    const single: Report = { ...custom, start, end: start, periodStart: start, periodEnd: start, dataSince: updated,
      historyUpdatedAt: updated, totalUsers: 1, summary: { runtimeSeconds: 0, sessionCount: 0, activeUsers: 0, daysUsed: null },
      users: [{ ...alex, runtimeSeconds: 0, sessionCount: 0, sharePercent: null, dataSince: updated, historyUpdatedAt: updated, cells: [0] }],
      series: [{ start, periodStart: start, periodEnd: start, runtimeSeconds: 0, sessionCount: 0, historyUpdatedAt: updated }] };
    serve({ report: december }, { report: single });
    mount();
    await users();
    fireEvent.click(button(/^custom$/i));
    setDate(/^from/i, start);
    setDate(/^to\b/i, start);
    fireEvent.click(button(/^apply/i));
    const table = await screen.findByRole('table', { name: /usage by user.*11 Nov/i });
    expect(within(table).getByRole('columnheader', { name: /sessions/i })).toBeVisible();
    expect(row(table, /alex@/)).not.toHaveTextContent(/%|no record/i);
    expect(row(table, /all users/i)).not.toHaveTextContent(/%/);
    download(/^export csv$/i, 'custom-2025-11-11-to-2025-11-11',
      { view: 'report', period: 'custom', start, end: start, ...ordering });
  });

  it('never applies an older response after a newer preset resolves', async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    serve({ report: december, pending }, { report: week });
    mount();
    expect(await screen.findByRole('status')).toHaveTextContent(/loading/i);
    noDownloads();
    fireEvent.click(button(/^week$/i));
    expect(await users()).toHaveTextContent('1h 30m');
    release();
    // Let the earlier resource finish, including the router's queued updates.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await users()).not.toHaveTextContent('9h 33m');
    expect(params()).toMatchObject({ period: 'week', start: '2026-12-14' });
    download(/^export csv$/i, 'week-2026-12-14-to-2026-12-20',
      { view: 'report', period: 'week', start: week.start, ...ordering });
  });

  it('restarts a rejected page without losing the applied range, view or ordering', async () => {
    serve({ report: { ...custom, sort: 'email', direction: 'asc' } });
    vi.mocked(getAnalyticsReport).mockRejectedValueOnce(new Error('Usage cursor does not match this query'));
    mount(`${customQuery}&sort=email&direction=asc&cursor=expired`);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: /retry/i })).toBeVisible();
    noDownloads();
    fireEvent.click(within(alert).getByRole('button', { name: /first page/i }));
    expect(await users()).toHaveTextContent('alex@example.com');
    expect(params()).toEqual({ view: 'breakdown', period: 'custom', start: days[0], end: days[6], sort: 'email', direction: 'asc' });
  });

  it('removes stale results and exports on failure, then retries the same applied selection', async () => {
    serve({ report: december }, { report: week });
    mount();
    await users();
    vi.mocked(getAnalyticsReport).mockRejectedValueOnce(new Error('Unavailable'));
    fireEvent.click(button(/^week$/i));
    expect(await screen.findByRole('button', { name: /retry/i })).toBeVisible();
    expect(document.body).not.toHaveTextContent(/9h 33m|no historical usage yet/i);
    noDownloads();
    fireEvent.click(button(/retry/i));
    expect(await users()).toHaveTextContent('1h 30m');
    expect(params()).toMatchObject({ period: 'week', start: week.start });
  });
});

describe('Dated Analytics history, comparison and exports (REQ-SUB-029)', () => {
  it('uses organization days and daily totals, not summed user days or invented distinct sessions', async () => {
    serve({ report: custom });
    mount(customQuery);
    const table = await users();
    expect(table).toHaveAccessibleName(customDates);
    expect(within(table).getByRole('columnheader', { name: /days used/i })).toBeVisible();
    expect(within(table).queryByRole('columnheader', { name: /sessions/i })).toBeNull();
    expect(row(table, /alex@/)).toHaveTextContent(/63h 00m.*73\.7%.*7/);
    expect(row(table, /former@/)).toHaveTextContent(/deleted.*8h 00m.*9\.4%.*5/i);
    expect(row(table, /all users/i)).toHaveTextContent(/85h 30m.*100%.*7/);
    const summary = screen.getByRole('region', { name: /usage summary/i });
    expect(summary).toHaveTextContent(/85h 30m.*3.*7/);
    expect(summary).not.toHaveTextContent(/19|distinct sessions/i);
    expect(document.body).toHaveTextContent(/sessions.*(cannot|unavailable|not available|not counted)/i);
    const matrix = screen.getByRole('table', { name: /daily runtime|daily breakdown/i });
    expect(matrix).toHaveTextContent(/28 Nov.*29 Nov.*30 Nov.*1 Dec.*2 Dec.*3 Dec.*4 Dec/i);
    expect(row(matrix, /alex@/)).toHaveTextContent(/8h 00m.*10h 00m.*9h 00m.*12h 00m.*6h 00m.*10h 00m.*8h 00m/);
    expect(row(matrix, /all users/i)).toHaveTextContent(/10h 00m.*12h 30m.*11h 00m.*17h 30m.*9h 00m.*14h 30m.*11h 00m/);
    const range = { period: 'custom', start: days[0], end: days[6], ...ordering };
    download(/^export csv$/i, 'custom-2026-11-28-to-2026-12-04', { ...range, view: 'report' });
    download(/export (breakdown|periods)/i, 'breakdown-custom-2026-11-28-to-2026-12-04', { ...range, view: 'breakdown' });
  });

  it('keeps an exact native week authoritative when the custom daily breakdown lags', async () => {
    const start = '2026-11-23';
    const end = '2026-11-29';
    const exact: Report = { ...custom, start, end, periodStart: start, periodEnd: end, source: 'week', totalUsers: 1,
      summary: { runtimeSeconds: 3600, activeUsers: 1, sessionCount: 1, daysUsed: null },
      users: [{ ...alex, runtimeSeconds: 3600, sessionCount: 1, cells: [1200, 1800] }],
      series: custom.series.slice(0, 2).map((point, index) => ({ ...point, runtimeSeconds: index ? 1800 : 1200, sessionCount: 1 })) };
    serve({ report: exact });
    mount(`period=custom&start=${start}&end=${end}`);
    const table = await users();
    expect(within(table).getByRole('columnheader', { name: /sessions/i })).toBeVisible();
    expect(row(table, /alex@/)).toHaveTextContent(/1h 00m.*100%.*1/);
    const matrix = screen.getByRole('table', { name: /daily runtime|daily breakdown/i });
    expect(row(matrix, /alex@/)).toHaveTextContent(/20m.*30m/);
    expect(matrix).not.toHaveTextContent(/difference|adjustment/i);
    expect(document.body).toHaveTextContent(/daily.*(separate|differ|lag|coverage)/i);
  });

  it('labels clipped monthly columns with their actual endpoints for a long custom range', async () => {
    const start = '2026-10-28';
    const long: Report = { ...custom, start, periodStart: start, users: [{ ...customUsers[0], sharePercent: 100,
      cells: [18000, 201600, 7200] }], totalUsers: 1,
      summary: { runtimeSeconds: 226800, activeUsers: 1, sessionCount: null, daysUsed: 7 },
      series: [
        { ...custom.series[0], start, periodStart: start, periodEnd: '2026-10-31', runtimeSeconds: 18000, sessionCount: null },
        { ...custom.series[1], start: '2026-11-01', periodStart: '2026-11-01', periodEnd: '2026-11-30', runtimeSeconds: 201600, sessionCount: null },
        { ...custom.series[6], start: '2026-12-01', periodStart: '2026-12-01', runtimeSeconds: 7200, sessionCount: null },
      ] };
    serve({ report: long });
    mount(`period=custom&start=${start}&end=2026-12-04`);
    const matrix = await screen.findByRole('table', { name: /monthly runtime|monthly breakdown/i });
    expect(matrix).toHaveTextContent(/28.*31 Oct.*1.*30 Nov.*1.*4 Dec/i);
    expect(row(matrix, /alex@/)).toHaveTextContent(/5h 00m.*56h 00m.*2h 00m/);
  });

  it('opens a sparse comparison and selects a dated column by keyboard without losing the order', async () => {
    const ordered: Report = { ...december, sort: 'email', direction: 'asc' };
    const retained: User = { ...deleted, userKey: 'd'.repeat(64), email: 'retained@example.com',
      runtimeSeconds: 0, sessionCount: 0, sharePercent: 0, historyUpdatedAt: deleted.deletedAt, cells: [null, 0] };
    const comparison: Report = { ...ordered, dataSince: '2026-08-01T00:00:00.000Z', totalUsers: 4, users: [
      { ...alex, cells: [null, 34380] },
      { ...missing, userKey: deleted.userKey, email: deleted.email, accountStatus: 'deleted',
        deletedAt: deleted.deletedAt, dataSince, cells: [7200, null] },
      retained,
      { ...missing, dataSince, cells: [0, null] },
    ] };
    serve({ report: ordered }, { report: comparison, view: 'compare' },
      { report: { ...past, sort: 'email', direction: 'asc' } });
    mount('period=month&start=2026-12&sort=email&direction=asc');
    await users();
    fireEvent.click(button(/compare periods/i));
    const matrix = await screen.findByRole('table', { name: /compar/i });
    const first = within(matrix).getByRole('columnheader', { name: /1.*30 Sep\w* 2026/i });
    expect(first).toHaveTextContent(/partial/i);
    expect(within(matrix).getByRole('columnheader', { name: decemberDates })).toHaveTextContent(/through 15 Dec|in progress/i);
    expect(matrix).not.toHaveTextContent(/Oct|Nov/);
    expect(row(matrix, /former@/)).toHaveTextContent(/deleted.*2h 00m.*no record/i);
    expect(within(row(matrix, /former@/)).queryByRole('link', { name: /former@/ })).toBeNull();
    const retainedRow = row(matrix, /retained@/);
    expect(retainedRow).toHaveTextContent(/deleted.*no record.*0s/i);
    const detail = within(retainedRow).getByRole('link', { name: retained.email }) as HTMLAnchorElement;
    expect(detail.pathname).toBe(`/admin/analytics/users/${retained.userKey}`);
    const roster = within(row(matrix, /roster@/));
    expect(roster.queryByRole('link')).toBeNull();
    const [recordedZero, absent] = roster.getAllByRole('cell');
    expect(recordedZero).toHaveTextContent(/^0s$/);
    expect(absent).toHaveTextContent(/^No record$/);
    expect(row(matrix, /alex@/)).toHaveTextContent(/no record.*9h 33m/i);
    expect(within(row(matrix, /alex@/)).getByRole('link', { name: alex.email })).toBeVisible();
    expect(row(matrix, /all users/i)).toHaveTextContent(/2h 00m.*9h 33m/);
    expect(params()).toMatchObject({ view: 'compare', start: '2026-12' });
    download(/export (periods|breakdown)/i, 'breakdown-month-2026-12-01-to-2026-12-31',
      { view: 'compare', period: 'month', start: '2026-12', sort: 'email', direction: 'asc' });
    const select = within(first).getByRole('button', { name: /Sep/i });
    select.focus();
    expect(select).toHaveFocus();
    // jsdom does not synthesize the native button's zero-detail click on Enter.
    if (fireEvent.keyDown(select, { key: 'Enter' })) fireEvent.click(select, { detail: 0 });
    expect(await screen.findByRole('table', { name: /usage by user.*30 Sep/i })).toHaveTextContent('2h 00m');
    expect(params()).toMatchObject({ period: 'month', start: '2026-09', sort: 'email', direction: 'asc' });
    expect(params().view).not.toBe('compare');
  });

  it('sorts native counts but never carries an unavailable session sort into an arbitrary range', async () => {
    serve({ report: { ...december, sort: 'sessionCount' } },
      { report: { ...december, sort: 'sessionCount', direction: 'asc' } }, { report: custom });
    mount('period=month&start=2026-12&sort=sessionCount&direction=desc');
    fireEvent.click(within(await users()).getByRole('button', { name: /sessions/i }));
    await waitFor(() => expect(params()).toMatchObject({ sort: 'sessionCount', direction: 'asc' }));
    expect(within(await users()).getByRole('columnheader', { name: /sessions/i })).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(button(/^custom$/i));
    setDate(/^from/i, days[0]);
    setDate(/^to\b/i, days[6]);
    fireEvent.click(button(/^apply/i));
    expect(await screen.findByRole('columnheader', { name: /days used/i })).toBeVisible();
    expect(params().sort).not.toBe('sessionCount');
    download(/^export csv$/i, 'custom-2026-11-28-to-2026-12-04',
      { view: 'report', period: 'custom', start: days[0], end: days[6], ...ordering });
  });

  it('resets the cursor on sort and history navigation and exports all pages in the applied order', async () => {
    const first = { ...december, users: [alex], nextCursor: 'second' };
    const second = { ...december, users: [{ ...missing, runtimeSeconds: 0, sessionCount: 0, historyUpdatedAt }] };
    const sorted: Report = { ...first, direction: 'asc', nextCursor: 'ascending' };
    serve({ report: first }, { report: second, cursor: 'second' }, { report: sorted },
      { report: { ...second, direction: 'asc' }, cursor: 'ascending' }, { report: { ...past, direction: 'asc' } });
    mount();
    await users();
    fireEvent.click(button(/next.*users|next page/i));
    expect(await screen.findByText(missing.email)).toBeVisible();
    expect(row(await users(), /all users/i)).toHaveTextContent('9h 33m');
    fireEvent.click(within(await users()).getByRole('button', { name: /runtime/i }));
    expect(await screen.findByText(alex.email)).toBeVisible();
    expect(within(await users()).getByRole('columnheader', { name: /^runtime/i })).toHaveAttribute('aria-sort', 'ascending');
    expect(params()).toMatchObject({ sort: 'runtimeSeconds', direction: 'asc' });
    expect(params().cursor).toBeUndefined();
    fireEvent.click(button(/next.*users|next page/i));
    await screen.findByText(missing.email);
    download(/^export csv$/i, 'month-2026-12-01-to-2026-12-31',
      { view: 'report', period: 'month', start: '2026-12', sort: 'runtimeSeconds', direction: 'asc' });
    fireEvent.click(button(/Sep.*2h 00m/i));
    expect(await screen.findByText(deleted.email)).toBeVisible();
    expect(params()).toMatchObject({ start: '2026-09', sort: 'runtimeSeconds', direction: 'asc' });
    expect(params().cursor).toBeUndefined();
  });
});

describe('Analytics user detail and return navigation (REQ-SUB-026, REQ-SUB-029)', () => {
  it('opens a deleted owner’s dated breakdown and returns to the same custom page and sorting', async () => {
    const owner = customUsers[2];
    const ordered: Report = { ...custom, sort: 'email', direction: 'desc' };
    serve({ report: { ...ordered, users: [customUsers[1]], nextCursor: 'later' } },
      { report: { ...ordered, users: [owner, customUsers[0]] }, cursor: 'later' });
    vi.mocked(getAnalyticsDetail).mockImplementation(async (key, query) => {
      if (key !== owner.userKey || query.period !== 'custom' || query.start !== days[0] || query.end !== days[6]) {
        throw new Error('No matching user history');
      }
      return { ...owner, cells: [], period: 'custom', start: days[0], end: days[6], periodStart: days[0], periodEnd: days[6],
        generatedAt, timezone: 'UTC', inProgress: false, source: 'day',
        series: custom.series.map((point, index) => ({ ...point, runtimeSeconds: owner.cells[index]!, sessionCount: null })) };
    });
    mount(`${customQuery}&sort=email&direction=desc`);
    await users();
    fireEvent.click(button(/next.*users|next page/i));
    await waitFor(() => expect(row(screen.getByRole('table', { name: ranking }), /former@/)).toBeVisible());
    const page = params();
    const open = within(await users()).getByRole('link', { name: /former@/ });
    fireEvent.click(open);
    expect(await screen.findByRole('heading', { name: owner.email })).toBeVisible();
    expect(location.pathname).toBe(`/admin/analytics/users/${owner.userKey}`);
    expect(params()).toMatchObject({ period: 'custom', start: days[0], end: days[6] });
    expect(document.body).toHaveTextContent(customDates);
    expect(document.body).toHaveTextContent(/deleted/i);
    expect(document.body).toHaveTextContent(/8h 00m/);
    expect(document.body).toHaveTextContent(/days used.*5|5 days used/i);
    const breakdown = screen.getByRole('table', { name: /breakdown|daily runtime/i });
    expect(row(breakdown, /1 Dec/i)).toHaveTextContent('3h 00m');
    expect(row(breakdown, /4 Dec/i)).toHaveTextContent('1h 00m');
    fireEvent.click(screen.getByRole('link', { name: /back to analytics/i }));
    expect(row(await users(), /former@/)).toHaveTextContent('8h 00m');
    expect(location.pathname).toBe('/admin/analytics');
    expect(params()).toEqual(page);
    expect(within(await users()).getByRole('columnheader', { name: /user|email/i })).toHaveAttribute('aria-sort', 'descending');
    download(/^export csv$/i, 'custom-2026-11-28-to-2026-12-04',
      { view: 'report', period: 'custom', start: days[0], end: days[6], sort: 'email', direction: 'desc' });
  });

  it('retries a deep-linked active owner and retains the native total when daily detail has expired', async () => {
    const updated = '2024-02-29T11:15:00.000Z';
    vi.mocked(getAnalyticsDetail).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue({
      ...alex, period: 'month', start: '2024-02', periodStart: '2024-02-01', periodEnd: '2024-02-29',
      generatedAt, dataSince: '2024-02-01T00:00:00.000Z', historyUpdatedAt: updated,
      timezone: 'UTC', source: 'month', inProgress: false, series: [],
    });
    mount('period=month&start=2024-02', `/admin/analytics/users/${alex.userKey}`);
    fireEvent.click(await screen.findByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('heading', { name: alex.email })).toBeVisible();
    expect(document.body).toHaveTextContent(/active|live account/i);
    expect(document.body).toHaveTextContent(/1.*29 Feb\w* 2024/i);
    expect(document.body).toHaveTextContent('9h 33m');
    expect(document.body).toHaveTextContent(/daily.*(retention|expired|unavailable|not retained)/i);
    expect(document.body).not.toHaveTextContent(/no historical usage yet/i);
  });
});

describe('Company spend and period controls', () => {
  const saved = { amount: '1.80', unit: 'hour', currency: 'CHF' };
  const rateField = () => screen.getByLabelText(/^usage rate$/i);
  const chooseUnit = (value: string) => fireEvent.change(screen.getByLabelText(/^rate unit$/i), { target: { value } });
  const summary = () => screen.getByRole('region', { name: /usage summary/i });
  it('chooses a named month in a specific year and restores focus on Escape', async () => {
    serve({ report: december }, { report: past });
    mount();
    await users();
    const trigger = button(/^December 2026$/);
    fireEvent.click(trigger);
    fireEvent.click(button(/^previous year$/i));
    expect(screen.getByRole('dialog')).toHaveTextContent('2025');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /September 2026/i }));
    expect(await screen.findByRole('table', { name: /usage by user.*30 Sep/i })).toHaveTextContent(deleted.email);
    expect(params().start).toBe('2026-09');
  });
  it('does not lead to an empty roster-only page after a full recorded page', async () => {
    serve({ report: { ...december, users: [alex], nextCursor: 'rest' } }, { cursor: 'rest', report: { ...december, users: [missing] } });
    mount();
    await users();
    expect(screen.queryByRole('button', { name: /next page/i })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /show all accounts/i }));
    fireEvent.click(await screen.findByRole('button', { name: /next page/i }));
    expect(await screen.findByText(missing.email)).toBeVisible();
  });
  it('shows one saved company price across periods and exports the selected spend without price in URLs', async () => {
    settings = { enabled: false, rate: saved, settingsRevision: 3, exportRevision: 'save:a' };
    serve({ report: december }, { report: week });
    mount();
    const table = await users();
    expect(summary()).toHaveTextContent(/CHF\s*17\.19/);
    expect(row(table, /alex@/)).toHaveTextContent('17.19');
    expect(button(/Sep.*2h 00m/i)).toHaveTextContent('3.60');
    expect(screen.getByRole('link', { name: /monthly email reports/i })).toHaveAttribute('href', '/admin/environment/usageReports');
    fireEvent.click(button(/^week$/i));
    await screen.findByRole('table', { name: /14.*20 Dec/i });
    expect(summary()).toHaveTextContent(/CHF\s*2\.70/);
    const link = screen.getByRole('link', { name: /export spend csv/i }) as HTMLAnchorElement;
    expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({ view: 'report', period: 'week', start: week.start,
      ...ordering, format: 'spend', revision: 'save:a' });
  });
  it('saves the original price without changing a configured delivery schedule', async () => {
    acceptSave = true;
    const schedule = { enabled: true, day: 3, hour: 5, timezone: 'UTC', recipients: ['person@example.test'] };
    settings = { ...schedule, settingsRevision: 1 };
    mount();
    await users();
    chooseUnit('hour');
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'CHF' } });
    fireEvent.input(rateField(), { target: { value: '1' } });
    chooseUnit('minute');
    fireEvent.click(button(/^save rate$/i));
    const download = await screen.findByRole('link', { name: /export spend csv/i });
    expect(new URL((download as HTMLAnchorElement).href).searchParams.get('revision')).toBe('save:b');
    expect(settings).toEqual({ ...schedule, settingsRevision: 4, exportRevision: 'save:b', rate: { ...saved, amount: '1' } });
  });
  it('resets a draft and clears only the rate while keeping monthly email enabled', async () => {
    acceptSave = true;
    const schedule = { enabled: true, day: 3, hour: 5, timezone: 'UTC', recipients: ['person@example.test'] };
    settings = { ...schedule, rate: saved, settingsRevision: 3, exportRevision: 'save:a' };
    mount();
    await users();
    fireEvent.input(rateField(), { target: { value: '2' } });
    expect(button(/Sep.*2h 00m/i)).toHaveTextContent(/CHF\s*4\.00/);
    fireEvent.click(button(/^reset$/i));
    expect(button(/Sep.*2h 00m/i)).toHaveTextContent(/CHF\s*3\.60/);
    expect(summary()).toHaveTextContent(/CHF\s*17\.19/);
    fireEvent.input(rateField(), { target: { value: '' } });
    fireEvent.click(button(/^clear rate$/i));
    await waitFor(() => expect(settings).toEqual({ ...schedule, settingsRevision: 4 }));
    expect(screen.queryByRole('link', { name: /export spend/i })).toBeNull();
    expect(screen.getByRole('link', { name: /^export csv$/i })).toBeVisible();
  });
  it('retains the exact price through repeating conversions, invalid edits and save failure', async () => {
    settings = { enabled: false, rate: saved, settingsRevision: 3, exportRevision: 'save:a' };
    mount();
    await users();
    fireEvent.input(rateField(), { target: { value: '1' } });
    for (const unit of ['minute', 'second', 'hour']) {
      chooseUnit(unit);
      fireEvent.blur(rateField());
      expect(summary()).toHaveTextContent(/CHF\s*9\.55/);
    }
    expect(rateField()).toHaveValue('1');
    expect(screen.queryByRole('link', { name: /export spend/i })).toBeNull();
    fireEvent.click(button(/^save rate$/i));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not saved|could not save|couldn.t save/i);
    fireEvent.input(rateField(), { target: { value: '-1' } });
    expect(rateField()).toHaveAttribute('aria-invalid', 'true');
    expect(summary()).not.toHaveTextContent('9.55');
    fireEvent.input(rateField(), { target: { value: '0' } });
    expect(summary()).toHaveTextContent(/CHF\s*0\.00/);
  });
  it('retains a preview in user detail and clears it on a fresh company context', async () => {
    vi.mocked(getAnalyticsDetail).mockResolvedValue({ ...december, ...alex });
    const view = mount();
    await users();
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'CHF' } });
    chooseUnit('hour');
    fireEvent.input(rateField(), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('link', { name: alex.email }));
    await screen.findByRole('heading', { name: alex.email });
    expect(document.body).toHaveTextContent(/CHF\s*19\.10/);
    fireEvent.click(screen.getByRole('link', { name: /back to analytics/i }));
    await users();
    expect(rateField()).toHaveValue('2');
    view.unmount();
    mount();
    await users();
    expect(rateField()).toHaveValue('');
    expect(summary()).not.toHaveTextContent('19.10');
  });
});
