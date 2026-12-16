import { A, useLocation, useParams } from '@solidjs/router';
import { For, Show, createMemo, createResource } from 'solid-js';
import { analyticsParams, getAnalyticsDetail } from '../../api/analytics';
import { appliedQuery, dateLabel, duration, percentage, span } from './analytics-period';

export default function AnalyticsUserDetail() {
  const params = useParams<{ userKey: string }>();
  const location = useLocation();
  const query = createMemo(() => appliedQuery(location.search));
  const [detail, { refetch }] = createResource(() => ({ key: params.userKey, query: query() }),
    ({ key, query }) => getAnalyticsDetail(key, query));
  return <div class="admin-page admin-analytics-page">
    <A href={`/admin/analytics?${analyticsParams(query())}`}>Back to Analytics</A>
    <Show when={!detail.loading} fallback={<p role="status">Loading user usage…</p>}>
      <Show when={detail.error ? undefined : detail()} fallback={<div class="admin-state-panel" role="alert">
        <h2>User usage unavailable</h2><p>The selected history could not be loaded.</p>
        <button type="button" class="admin-primary-button" onClick={() => void refetch()}>Retry</button>
      </div>}>
        {user => <>
          <header class="admin-page-header"><div><p class="admin-eyebrow">User detail</p><h1>{user().email}</h1>
            <p>{span(user())} · UTC {user().inProgress && `· In progress through ${dateLabel(user().generatedAt)}`}</p></div>
            <span class="admin-status">{user().accountStatus === 'active' ? 'Active' : user().deletedAt ? `Deleted ${dateLabel(user().deletedAt!)}` : 'Deleted'}</span>
          </header>
          <section class="admin-metrics" aria-label="User summary">
            <article class="admin-metric"><span>Accounted runtime</span><strong class="admin-mono">{duration(user().runtimeSeconds)}</strong><small>{user().runtimeSeconds} seconds</small></article>
            <article class="admin-metric"><span>Share of runtime</span><strong class="admin-mono">{percentage(user().sharePercent)}</strong></article>
            <article class="admin-metric"><span>{user().sessionCount === null ? 'Days used' : 'Distinct sessions'}</span><strong class="admin-mono">{user().sessionCount ?? user().daysUsed}</strong></article>
          </section>
          <section class="admin-panel">
            <div class="admin-panel-heading"><h2>{user().period === 'day' ? 'Recent daily runtime' : 'Runtime breakdown'}</h2></div>
            <Show when={user().series.length} fallback={<p>{user().period === 'year' ? 'Monthly' : 'Daily'} detail is unavailable or outside retention. The recorded total still applies.</p>}>
              <div class="admin-table-scroll"><table class="admin-data-table">
                <caption class="admin-visually-hidden">Runtime breakdown for {user().email}</caption>
                <thead><tr><th scope="col">Dates · UTC</th><th scope="col">Runtime</th><th scope="col">Seconds</th></tr></thead>
                <tbody><For each={user().series}>{point => <tr><th scope="row">{span(point)}</th><td class="admin-mono">{duration(point.runtimeSeconds)}</td>
                  <td class="admin-mono">{point.runtimeSeconds}</td></tr>}</For></tbody>
              </table></div>
              <p>Only recorded dates are shown. Daily records can lag the selected total or expire earlier.</p>
            </Show>
          </section>
          <p>First capture: {user().dataSince ?? 'Unavailable'} · Latest record: {user().historyUpdatedAt ?? 'Unavailable'}</p>
        </>}
      </Show>
    </Show>
  </div>;
}
