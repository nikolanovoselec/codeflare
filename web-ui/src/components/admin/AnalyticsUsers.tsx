import { A } from '@solidjs/router';
import { For, Show } from 'solid-js';
import { analyticsParams, type AnalyticsQuery, type AnalyticsReport } from '../../api/analytics';
import { dateLabel, duration, percentage, span } from './analytics-period';

export default function AnalyticsUsers(props: {
  report: AnalyticsReport; query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void;
}) {
  const report = () => props.report;
  const totals = () => report().summary;
  const sessions = () => totals().sessionCount !== null;
  const countName = () => sessions() ? 'Sessions' : 'Days used';
  const order = (field: AnalyticsReport['sort']) => report().sort !== field ? undefined
    : report().direction === 'asc' ? 'ascending' as const : 'descending' as const;
  const sort = (field: AnalyticsReport['sort']) => props.apply({ ...props.query, sort: field,
    direction: order(field) ? (order(field) === 'descending' ? 'asc' : 'desc') : field === 'email' ? 'asc' : 'desc', cursor: undefined });
  const SortHeading = (column: { field: AnalyticsReport['sort']; label: string }) =>
    <th scope="col" aria-sort={order(column.field)}><button type="button" onClick={() => sort(column.field)}>{column.label}
      <span aria-hidden="true">{order(column.field) === 'ascending' ? ' ↑' : order(column.field) ? ' ↓' : ''}</span>
    </button></th>;
  const recorded = () => report().historyUpdatedAt !== null;
  return <>
    <div class="analytics-heading">
      <h2>{span(report())} <small>UTC</small></h2>
      <Show when={report().inProgress}><span class="analytics-progress">In progress · Through {dateLabel(report().generatedAt)}</span></Show>
      <Show when={report().historyUpdatedAt}>{stamp => <small>Latest record: {dateLabel(stamp())}, {stamp().slice(11, 16)} UTC</small>}</Show>
    </div>
    <Show when={!recorded()}><p role="status">{report().series.length ? 'No recorded usage for this period.' : 'No historical usage yet for this selection.'}</p></Show>
    <Show when={!sessions()}><p>Both dates are included. Sessions spanning several days cannot be counted uniquely for this range.</p></Show>
    <section class="admin-metrics" aria-label="Usage summary">
      <article class="admin-metric"><span>Accounted runtime</span><strong class="admin-mono" aria-label={recorded() ? `${totals().runtimeSeconds} seconds` : undefined}>{duration(recorded() ? totals().runtimeSeconds : null)}</strong></article>
      <article class="admin-metric"><span>Users with runtime</span><strong class="admin-mono">{recorded() ? totals().activeUsers : 'N/A'}</strong></article>
      <article class="admin-metric"><span>{sessions() ? 'Distinct sessions' : 'Days with runtime'}</span><strong class="admin-mono">{recorded() ? totals().sessionCount ?? totals().daysUsed : 'N/A'}</strong></article>
    </section>
    <section class="admin-panel">
      <div class="admin-panel-heading"><h2>Usage by user</h2><p class="admin-analytics-range">{span(report())} · UTC</p></div>
      <div class="admin-table-scroll"><table class="admin-data-table admin-analytics-users">
        <caption class="admin-visually-hidden">Usage by user · {span(report())} UTC</caption>
        <thead><tr><SortHeading field="email" label="User" /><th scope="col">Account</th>
          <SortHeading field="runtimeSeconds" label="Runtime" /><th scope="col">Share of runtime</th>
          <Show when={sessions() && report().period !== 'custom'} fallback={<th scope="col">{countName()}</th>}>
            <SortHeading field="sessionCount" label="Sessions" />
          </Show>
        </tr></thead>
        <tbody><For each={report().users}>{user => <tr>
          <td><Show when={user.runtimeSeconds !== null} fallback={user.email}>
            <A href={`/admin/analytics/users/${user.userKey}?${analyticsParams(props.query)}`}>{user.email}</A>
          </Show>
            <Show when={user.runtimeSeconds !== null && user.dataSince && user.dataSince.slice(0, 10) > report().periodStart}>
              <small>Partial · since {dateLabel(user.dataSince!)}</small>
            </Show>
          </td>
          <td><span class={`admin-status admin-status-${user.accountStatus === 'active' ? 'enabled' : 'disabled'}`}>{user.accountStatus === 'active' ? 'Active' : 'Deleted'}</span></td>
          <td class="admin-mono" aria-label={user.runtimeSeconds === null ? undefined : `${duration(user.runtimeSeconds)} (${user.runtimeSeconds} seconds)`}>{duration(user.runtimeSeconds)}</td>
          <td class="admin-mono" data-label="Share">{percentage(user.sharePercent)}</td>
          <td class="admin-mono" data-label={countName()}>{user.sessionCount ?? user.daysUsed ?? 'N/A'}</td>
        </tr>}</For></tbody>
        <tfoot><tr><th scope="row">All users</th><td /><td class="admin-mono">{duration(recorded() ? totals().runtimeSeconds : null)}</td>
          <td class="admin-mono" data-label="Share">{totals().runtimeSeconds ? '100%' : 'N/A'}</td>
          <td class="admin-mono" data-label={countName()}>{recorded() ? totals().sessionCount ?? totals().daysUsed : 'N/A'}</td></tr></tfoot>
      </table></div>
    </section>
  </>;
}
