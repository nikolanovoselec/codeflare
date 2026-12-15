import { useLocation, useNavigate } from '@solidjs/router';
import { Show, createMemo, createResource, createSignal } from 'solid-js';
import { analyticsParams, getAnalyticsReport, type AnalyticsQuery } from '../../api/analytics';
import { appliedQuery } from './analytics-period';
import AnalyticsHistory from './AnalyticsHistory';
import AnalyticsUsers from './AnalyticsUsers';
import AnalyticsFilters from './AnalyticsFilters';

export default function AnalyticsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const query = createMemo(() => appliedQuery(location.search));
  const [dirty, setDirty] = createSignal(false);
  const [usage, { refetch }] = createResource(query, getAnalyticsReport);
  const apply = (next: AnalyticsQuery) => navigate(`/admin/analytics?${analyticsParams(next)}`, { scroll: false });
  const FirstPage = () => <Show when={query().cursor}>
    <button type="button" class="admin-secondary-button" onClick={() => apply({ ...query(), cursor: undefined })}>First page</button>
  </Show>;
  const ready = () => usage.loading || usage.error ? undefined : usage();
  const canExport = () => !dirty() && ready() && usage()?.rosterComplete;

  return <div class="admin-page admin-analytics-page">
    <header class="admin-page-header">
      <div><p class="admin-eyebrow">Organization usage</p><h1>Analytics</h1></div>
      <div class="analytics-exports">
        <Show when={canExport()} fallback={<button type="button" class="admin-primary-button" disabled>Export CSV</button>}>
          <Show when={query().view !== 'compare'}>
            <a class="admin-primary-button" href={`/api/admin/usage?${analyticsParams({ ...query(), view: 'report', cursor: undefined })}&format=csv`}
              download={`codeflare-usage-${query().period}-${usage()!.periodStart}-to-${usage()!.periodEnd}-UTC.csv`}>Export CSV</a>
          </Show>
          <Show when={query().view !== 'report'}>
            <a class="admin-secondary-button" href={`/api/admin/usage?${analyticsParams({ ...query(), cursor: undefined })}&format=csv`}
              download={`codeflare-usage-breakdown-${query().period}-${usage()!.periodStart}-to-${usage()!.periodEnd}-UTC.csv`}>
              {query().view === 'compare' ? 'Export periods' : 'Export breakdown'}
            </a>
          </Show>
        </Show>
      </div>
    </header>
    <AnalyticsFilters query={query()} apply={apply} dirty={setDirty} />
    <Show when={!usage.loading} fallback={<p role="status" class="admin-state-panel">Loading organization usage…</p>}>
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
            <p>Concurrent sessions count separately. Durations show whole minutes after the first minute. CSV seconds are exact. Percentages are rounded.</p>
            <p>Records can lag live usage. History is not backfilled. Today’s directory does not establish membership on an earlier date. No record is not a recorded zero.</p>
            <p>First capture: {report().dataSince ?? 'No selected record'} · Latest contributing record: {report().historyUpdatedAt ?? 'Not available'}</p>
          </details>
        </>}
      </Show>
    </Show>
  </div>;
}
