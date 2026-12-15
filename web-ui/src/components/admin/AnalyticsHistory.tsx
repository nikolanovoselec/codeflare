import { A } from '@solidjs/router';
import { For, Show, createSignal } from 'solid-js';
import { analyticsParams, type AnalyticsQuery, type AnalyticsReport } from '../../api/analytics';
import { dateLabel, duration, span } from './analytics-period';

export default function AnalyticsHistory(props: {
  report: AnalyticsReport; query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void;
}) {
  const [collapsed, setCollapsed] = createSignal(false);
  const report = () => props.report;
  const compare = () => props.query.view === 'compare';
  const monthly = () => report().period === 'custom' && Date.parse(report().periodEnd) - Date.parse(report().periodStart) >= 31 * 86_400_000;
  const title = () => compare() ? 'Compare usage by user' : `${monthly() ? 'Monthly' : 'Daily'} runtime by user`;
  const select = (start: string) => props.apply({ ...props.query, view: 'report', start, cursor: undefined });
  const through = () => report().generatedAt.slice(0, 10);
  return <Show when={props.query.view !== 'report'} fallback={
    <section class="admin-panel analytics-history">
      <div class="admin-panel-heading"><h2>Period history</h2>
        <button type="button" class="admin-secondary-button" onClick={() => props.apply({ ...props.query, view: 'compare', cursor: undefined })}>Compare periods</button>
      </div>
      <div class="analytics-periods"><For each={report().series}>{point =>
        <button type="button" aria-pressed={point.start === report().start} onClick={() => select(point.start)}>
          <span>{span(point)}</span><strong class="admin-mono">{duration(point.runtimeSeconds)}</strong>
          <span class="admin-visually-hidden">UTC · {point.runtimeSeconds} seconds · {point.sessionCount} sessions</span>
        </button>}
      </For></div>
    </section>
  }>
    <section class="admin-panel analytics-matrix">
      <div class="admin-panel-heading"><h2>{title()}</h2>
        <Show when={compare()} fallback={<button type="button" class="admin-secondary-button analytics-collapse"
          aria-expanded={!collapsed()} onClick={() => setCollapsed(!collapsed())}>{collapsed() ? 'Show dates' : 'Hide dates'}</button>}>
          <button type="button" class="admin-secondary-button" onClick={() => select(report().start)}>Back to selected period</button>
        </Show>
      </div>
      <Show when={report().series.length} fallback={<p>No recorded breakdown for this period.</p>}>
        <div class="admin-table-scroll" classList={{ 'is-collapsed': collapsed() && !compare() }} tabindex="0" role="region" aria-label="Dated usage columns">
          <table class="admin-data-table"><caption class="admin-visually-hidden">{title()} · UTC</caption>
            <thead><tr><th scope="col">User</th><For each={report().series}>{point => <th scope="col">
              <Show when={compare()} fallback={span(point)}><button type="button" onClick={() => select(point.start)}>{span(point)}</button></Show>
              <Show when={point.outsideRetention}><small>Outside retention</small></Show>
              <Show when={point.periodStart <= through() && through() <= point.periodEnd}><small>Through {dateLabel(through())}</small></Show>
              <Show when={point.partialHistory}>
                <small>Partial history</small>
              </Show>
            </th>}</For><Show when={!compare()}><th scope="col">Total</th></Show></tr></thead>
            <tbody><For each={report().users}>{user => <tr>
              <th scope="row"><Show when={compare() && user.runtimeSeconds !== null} fallback={user.email}>
                <A href={`/admin/analytics/users/${user.userKey}?${analyticsParams(props.query)}`}>{user.email}</A>
              </Show>
                <Show when={compare() && user.accountStatus === 'deleted'}><small>Deleted</small></Show>
              </th>
              <For each={user.cells}>{seconds => <td class="admin-mono" aria-label={seconds === null ? undefined : `${duration(seconds)} (${seconds} seconds)`}>{duration(seconds)}</td>}</For>
              <Show when={!compare()}><td class="admin-mono">{duration(user.runtimeSeconds)}</td></Show>
            </tr>}</For></tbody>
            <tfoot><tr><th scope="row">All users</th><For each={report().series}>{point => <td class="admin-mono">{duration(point.runtimeSeconds)}</td>}</For>
              <Show when={!compare()}><td class="admin-mono">{duration(report().summary.runtimeSeconds)}</td></Show>
            </tr></tfoot>
          </table>
        </div>
      </Show>
      <p>{compare() ? 'Choose a date to open its report. No record does not mean zero usage.'
        : 'Daily records update separately and may differ from calendar totals. Only recorded dates are shown.'}</p>
    </section>
  </Show>;
}
