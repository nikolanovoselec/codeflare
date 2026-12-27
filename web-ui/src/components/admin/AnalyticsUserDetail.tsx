import { mdiChevronLeft } from '@mdi/js';
import { useLocation, useParams } from '@solidjs/router';
import { For, Show, createMemo } from 'solid-js';
import { createRequest } from '../../hooks/createRequest';
import { analyticsParams, getAnalyticsDetail } from '../../api/analytics';
import Icon from '../Icon';
import { breakdownInterval, PeriodCoverage } from './AnalyticsHistory';
import { appliedQuery, dateLabel, duration, percentage, span } from './analytics-period';
import { useUsageRate } from './UsageRate';
import './AnalyticsHistory.css';

function RecordTime(props: { stamp: string | null }) {
  return <Show when={props.stamp} fallback="Unavailable">
    {stamp => <time datetime={stamp()}>{dateLabel(stamp())}, {stamp().slice(11, -1)} UTC</time>}
  </Show>;
}

export default function AnalyticsUserDetail() {
  const pricing = useUsageRate();
  const params = useParams<{ userKey: string }>();
  const location = useLocation();
  const query = createMemo(() => appliedQuery(location.search));
  const { data: detail, loading, failed, refetch } = createRequest(() => ({ key: params.userKey, query: query() }),
    ({ key, query }) => getAnalyticsDetail(key, query));
  const UsageCells = (props: { seconds: number | null }) => <>
    <td class="admin-mono">{props.seconds?.toLocaleString('en-US') ?? 'No record'}</td>
    <td class="admin-mono">{duration(props.seconds)}</td>
    <Show when={pricing.rate()}><td class="admin-mono">{pricing.cost(props.seconds)}</td></Show>
  </>;
  return <div class="admin-page admin-analytics-page analytics-detail">
    <a href={`/admin/analytics?${analyticsParams(query())}`}><Icon path={mdiChevronLeft} size={18} aria-hidden="true" />Back to Analytics</a>
    <Show when={!loading()} fallback={<p role="status">Loading user usage…</p>}>
      <Show when={failed() ? undefined : detail()} keyed fallback={<div class="admin-state-panel" role="alert">
        <h2>User usage unavailable</h2><p>The selected history could not be loaded.</p>
        <button type="button" class="admin-primary-button" onClick={() => void refetch()}>Retry</button>
      </div>}>
        {user => <>
          <header class="admin-page-header">
            <p class="admin-visually-hidden">User detail</p><h1>{user.email}</h1>
            <span class="admin-status">{user.accountStatus === 'active' ? 'Active' : user.deletedAt ? `Deleted ${dateLabel(user.deletedAt)}` : 'Deleted'}</span>
            <div class="analytics-detail-line">
              <span>{span(user)} · UTC</span>
              <Show when={user.inProgress}><span class="analytics-detail-progress">In progress through {dateLabel(user.generatedAt)}</span></Show>
            </div>
          </header>
          <section class="admin-metrics" aria-label="User summary">
            <article class="admin-metric"><span>Calculated spend</span><strong class="admin-mono">{pricing.cost(user.runtimeSeconds)}</strong></article>
            <article class="admin-metric"><span>Accounted runtime</span><strong class="admin-mono">{duration(user.runtimeSeconds)}</strong></article>
            <article class="admin-metric"><span>{user.sessionCount === null ? 'Days used' : 'Distinct sessions'}</span>
              <strong class="admin-mono">{user.sessionCount ?? user.daysUsed ?? 'N/A'}</strong></article>
            <article class="admin-metric"><span>Share of runtime</span><strong class="admin-mono">{percentage(user.sharePercent)}</strong></article>
          </section>
          {user.runtimeSeconds !== null && <div class="analytics-detail-line">
            <span>{pricing.rate() ? pricing.basis(user.runtimeSeconds) : `${user.runtimeSeconds.toLocaleString('en-US')} seconds`}
              {pricing.rate() && pricing.dirty() && ' · Unsaved rate preview'}</span>
            <span class="admin-mono">{(user.runtimeSeconds / 3600).toFixed(4)} hours</span>
          </div>}
          {user.dataSince && user.dataSince.slice(0, 10) > user.periodStart && <aside class="analytics-detail-coverage">
            <strong>Partial history</strong>
            First capture was {dateLabel(user.dataSince)}. Earlier dates are not confirmed zero usage.
          </aside>}
          <Show when={user.outsideRetention}>
            <p class="analytics-detail-coverage">Outside the active account retention window. Retained records may be incomplete.</p>
          </Show>
          <section class="admin-panel analytics-detail-breakdown">
            <div class="admin-panel-heading">
              <h2>{user.period === 'day' ? 'Recent daily runtime' : `${breakdownInterval(user)} breakdown`}</h2>
              <Show when={user.series.length}><small>Recorded dates only</small></Show>
            </div>
            <Show when={user.series.length} fallback={<p>{breakdownInterval(user)} detail is unavailable or outside retention. The recorded total still applies.</p>}>
              <div class="admin-table-scroll"><table class="admin-data-table">
                <caption class="admin-visually-hidden">Runtime breakdown for {user.email} · {span(user)} UTC</caption>
                <thead><tr><th scope="col">Dates · UTC</th><th scope="col">Seconds</th><th scope="col">Runtime</th>
                  <Show when={pricing.rate()}><th scope="col">Spend</th></Show>
                </tr></thead>
                <tbody><For each={user.series}>{point => <tr>
                  <th scope="row">{span(point)}<PeriodCoverage point={point} through={user.generatedAt.slice(0, 10)} /></th>
                  <UsageCells seconds={point.runtimeSeconds} />
                </tr>}</For></tbody>
                <Show when={user.period !== 'day'}>
                  <tfoot><tr><th scope="row">Selected total</th><UsageCells seconds={user.runtimeSeconds} /></tr></tfoot>
                </Show>
              </table></div>
            </Show>
          </section>
          <footer class="analytics-detail-notes">
            <p>Latest record: <RecordTime stamp={user.historyUpdatedAt} /> · First capture: <RecordTime stamp={user.dataSince} /></p>
            <p>{user.period !== 'day' && `${breakdownInterval(user)} records can lag the selected total or expire earlier. `}Concurrent sessions count separately.</p>
          </footer>
        </>}
      </Show>
    </Show>
  </div>;
}
