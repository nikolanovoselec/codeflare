import { A } from '@solidjs/router';
import { For, Show } from 'solid-js';
import { analyticsParams, type AnalyticsQuery, type AnalyticsReport } from '../../api/analytics';
import { dateLabel, duration, percentage, span } from './analytics-period';
import { useUsageRate } from './UsageRate';

export default function AnalyticsUsers(props: {
  report: AnalyticsReport; query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void;
}) {
  const pricing = useUsageRate();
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
  const seconds = () => recorded() ? totals().runtimeSeconds : null;
  const Metrics = (row: { seconds: number | null; share: number | null; count: number | null }) => <>
    <td class="admin-mono analytics-runtime" aria-label={row.seconds === null ? undefined : `${duration(row.seconds)} (${row.seconds} seconds)`}>{duration(row.seconds)}</td>
    <td class="admin-mono analytics-share" data-label="Share">
      <Show when={row.share !== null}><span aria-hidden="true" style={{ width: `${row.share}%` }} /></Show>
      {row.share === null ? '—' : percentage(row.share)}
    </td>
    <td class="admin-mono analytics-count" data-label={countName()}>{row.count ?? '—'}</td>
    <td class="admin-mono analytics-hours">{row.seconds === null ? '—' : (row.seconds / 3600).toFixed(4)}</td>
    <Show when={pricing.rate()}>{rate => <td class="admin-mono analytics-cost" data-label={`Spend (${rate().currency})`}>{pricing.cost(row.seconds, false)}</td>}</Show>
  </>;
  return <>
    <div class="analytics-heading">
      <Show when={report().inProgress}><span class="analytics-progress">In progress · Through {dateLabel(report().generatedAt)}</span></Show>
      <span class="admin-analytics-range">{dateLabel(report().periodStart)}{report().periodEnd !== report().periodStart && ` – ${dateLabel(report().periodEnd)}`} · UTC</span>
      <Show when={report().historyUpdatedAt}>{stamp => <small>Latest record: {dateLabel(stamp())}, {stamp().slice(11, 16)} UTC</small>}</Show>
    </div>
    <Show when={!recorded()}><p role="status">{report().series.length ? 'No recorded usage for this period.' : 'No historical usage yet for this selection.'}</p></Show>
    <section class="admin-metrics" aria-label="Usage summary">
      <article class="admin-metric"><span>Calculated spend</span><strong class="admin-mono" aria-live="polite">{pricing.cost(seconds())}</strong></article>
      <article class="admin-metric"><span>Runtime</span><strong class="admin-mono">{duration(seconds())}</strong></article>
      <article class="admin-metric"><span>Users with runtime</span><strong class="admin-mono">{recorded() ? totals().activeUsers : '—'}</strong></article>
      <article class="admin-metric"><span>{sessions() ? 'Distinct sessions' : 'Days with runtime'}</span><strong class="admin-mono">{recorded() ? totals().sessionCount ?? totals().daysUsed : '—'}</strong></article>
    </section>
    <Show when={pricing.rate() && recorded()}><p class="analytics-basis">{pricing.basis(totals().runtimeSeconds)}</p></Show>
    <Show when={!sessions()}><p>Both dates are included. Sessions spanning several days cannot be counted uniquely for this range.</p></Show>
    <section class="admin-panel analytics-ranking">
      <div class="admin-panel-heading"><h2>Usage by user</h2>
        <label><input type="checkbox" checked={props.query.roster === 'all'} onChange={event => props.apply({ ...props.query,
          roster: event.currentTarget.checked ? 'all' : undefined, cursor: undefined })} />Show all accounts</label>
      </div>
      <div class="admin-table-scroll"><table class="admin-data-table admin-analytics-users" classList={{ 'is-priced': Boolean(pricing.rate()) }}>
        <caption class="admin-visually-hidden">Usage by user · {span(report())} UTC</caption>
        <thead><tr><SortHeading field="email" label="User" />
          <SortHeading field="runtimeSeconds" label="Runtime" /><th scope="col">Share</th>
          <Show when={sessions() && report().period !== 'custom'} fallback={<th scope="col">{countName()}</th>}>
            <SortHeading field="sessionCount" label="Sessions" />
          </Show>
          <th class="analytics-hours" scope="col">Hours</th>
          <Show when={pricing.rate()}>{rate => <th class="analytics-cost" scope="col">Spend ({rate().currency})</th>}</Show>
        </tr></thead>
        <tbody><For each={report().users}>{user => <tr>
          <td><Show when={user.runtimeSeconds !== null} fallback={user.email}>
            <A href={`/admin/analytics/users/${user.userKey}?${analyticsParams(props.query)}`}>{user.email}</A>
          </Show>
            <Show when={user.accountStatus === 'deleted'}><small>Deleted</small></Show>
            <Show when={user.runtimeSeconds !== null && user.dataSince && user.dataSince.slice(0, 10) > report().periodStart}>
              <small>Partial · since {dateLabel(user.dataSince!)}</small>
            </Show>
          </td>
          <Metrics seconds={user.runtimeSeconds} share={user.sharePercent} count={user.sessionCount ?? user.daysUsed} />
        </tr>}</For></tbody>
        <tfoot><tr><th scope="row">All users</th><Metrics seconds={seconds()} share={totals().runtimeSeconds ? 100 : null}
          count={recorded() ? totals().sessionCount ?? totals().daysUsed : null} /></tr></tfoot>
      </table></div>
    </section>
  </>;
}
