import { useLocation, useNavigate } from '@solidjs/router';
import { Show, createEffect, createMemo, createSignal } from 'solid-js';
import { createRequest } from '../../hooks/createRequest';
import { analyticsParams, getAnalyticsReport, type AnalyticsQuery } from '../../api/analytics';
import { appliedQuery } from './analytics-period';
import { UsageRateControls, useUsageRate } from './UsageRate';
import AnalyticsHistory from './AnalyticsHistory';
import AnalyticsUsers from './AnalyticsUsers';
import AnalyticsFilters from './AnalyticsFilters';

export default function AnalyticsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const query = createMemo(() => appliedQuery(location.search));
  const [dirty, setDirty] = createSignal(false);
  const pricing = useUsageRate();
  let page: HTMLDivElement | undefined;
  const { data: usage, loading, failed, refetch } = createRequest(query, q => {
    // Reserve the current scroll range before the loading message replaces the rows.
    if (page) page.style.minHeight = `${page.offsetHeight}px`;
    return getAnalyticsReport({ ...q, roster: q.roster ?? 'recorded' });
  });
  createEffect(loading, pending => {
    if (!pending && page) page.style.minHeight = '';
  });
  const apply = (next: AnalyticsQuery) => navigate(`/admin/analytics?${analyticsParams(next)}`, { scroll: false });
  const FirstPage = () => <Show when={query().cursor}>
    <button type="button" class="admin-secondary-button" onClick={() => apply({ ...query(), cursor: undefined })}>First page</button>
  </Show>;
  const ready = () => loading() || failed() ? undefined : usage();
  const canExport = () => !dirty() && ready() && usage()?.rosterComplete;

  const download = (breakdown = false) => analyticsParams({ ...query(), roster: undefined, cursor: undefined,
    view: breakdown ? query().view : 'report' });
  return <div ref={page} class="admin-page admin-analytics-page">
    <header class="admin-page-header">
      <h1>Analytics</h1>
      <div class="analytics-exports">
        <a class="analytics-email" href="/admin/environment/usageReports">Monthly email reports</a>
        <Show when={canExport()} fallback={<button type="button" class="admin-primary-button" disabled>Export CSV</button>}>
          <Show when={query().view !== 'compare'}>
            <Show when={pricing.rate() && !pricing.dirty() && pricing.revision()}>{revision =>
              <a class="admin-primary-button" href={`/api/admin/usage?${download()}&format=spend&revision=${encodeURIComponent(revision())}`}
                download={`codeflare-spend-${query().period}-${usage()!.periodStart}-to-${usage()!.periodEnd}-UTC.csv`}>Export spend CSV</a>}
            </Show>
            <a class={pricing.rate() ? 'analytics-plain-export' : 'admin-primary-button'} href={`/api/admin/usage?${download()}&format=csv`}
              download={`codeflare-usage-${query().period}-${usage()!.periodStart}-to-${usage()!.periodEnd}-UTC.csv`}>{pricing.rate() ? 'Usage only' : 'Export CSV'}</a>
          </Show>
          <Show when={query().view !== 'report'}>
            <a class="admin-secondary-button" href={`/api/admin/usage?${download(true)}&format=csv`}
              download={`codeflare-usage-breakdown-${query().period}-${usage()!.periodStart}-to-${usage()!.periodEnd}-UTC.csv`}>
              {query().view === 'compare' ? 'Export periods' : 'Export breakdown'}
            </a>
          </Show>
        </Show>
      </div>
    </header>
    <div class="analytics-toolbar">
      <AnalyticsFilters query={query()} apply={apply} dirty={setDirty} />
      <UsageRateControls />
    </div>
    <Show when={!loading()} fallback={<p role="status" class="admin-state-panel">Loading organization usage…</p>}>
      <Show when={ready()} fallback={<div class="admin-state-panel" role="alert">
        <h2>Analytics unavailable</h2><p>We couldn’t load historical usage for this period.</p>
        <div class="admin-table-actions">
          <button type="button" class="admin-primary-button" onClick={() => void refetch()}>Retry</button>
          <FirstPage />
        </div>
      </div>}>
        {report => <>
          <Show when={report().outsideRetention}><p role="status">Outside the active account retention window. Retained records may not cover all users.</p></Show>
          <Show when={!report().rosterComplete}><p role="status">User directory unavailable. This list is incomplete. Exports are disabled.</p></Show>
          <Show when={query().view !== 'compare'}><AnalyticsUsers report={report()} query={query()} apply={apply} /></Show>
          <Show when={report().series.length || query().view !== 'report'}><AnalyticsHistory report={report()} query={query()} apply={apply} /></Show>
          <Show when={query().cursor || report().nextCursor}>
            <nav class="admin-table-actions" aria-label="User pages">
              <span>{report().users.length} shown · {report().totalUsers} users</span>
              <FirstPage />
              <Show when={report().nextCursor}>{cursor => <button type="button" class="admin-secondary-button" onClick={() => apply({ ...query(), cursor: cursor() })}>Next page</button>}</Show>
            </nav>
          </Show>
          <details class="analytics-notes"><summary>About runtime and data coverage</summary>
            <p>Concurrent sessions count separately. CSV seconds are exact. Percentages are rounded. Spend uses total seconds before rounding, so displayed rows may not add up to the company total.</p>
            <p>Records can lag live usage. History is not backfilled. The usage-only CSV includes all accounts. Spend exports include only recorded users. Today’s directory does not establish membership on an earlier date. No record is not a recorded zero.</p>
            <p>First capture: {report().dataSince ?? 'No selected record'} · Latest contributing record: {report().historyUpdatedAt ?? 'Not available'}</p>
          </details>
        </>}
      </Show>
    </Show>
  </div>;
}
