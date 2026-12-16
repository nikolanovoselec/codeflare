import { A } from '@solidjs/router';
import { For, Show, createMemo, createSignal } from 'solid-js';
import { analyticsParams, type AnalyticsQuery, type AnalyticsReport } from '../../api/analytics';
import { dateLabel, duration, span } from './analytics-period';
import { useUsageRate } from './UsageRate';
import './AnalyticsHistory.css';

type Point = AnalyticsReport['series'][number];
const monthLabel = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'short', year: 'numeric' });

export function breakdownInterval(range: Pick<AnalyticsReport, 'period' | 'periodStart' | 'periodEnd'>) {
  const longCustom = range.period === 'custom' && Date.parse(range.periodEnd) - Date.parse(range.periodStart) >= 31 * 86_400_000;
  return range.period === 'year' || longCustom ? 'Monthly' : 'Daily';
}

export function PeriodCoverage(props: { point: Point; through: string }) {
  return <>
    <Show when={props.point.outsideRetention}><small>Outside retention</small></Show>
    <Show when={props.point.periodStart <= props.through && props.through <= props.point.periodEnd}>
      <small>Through {dateLabel(props.through)}</small>
    </Show>
    <Show when={props.point.partialHistory}><small>Partial history</small></Show>
  </>;
}

export default function AnalyticsHistory(props: {
  report: AnalyticsReport; query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void;
}) {
  const pricing = useUsageRate();
  const [collapsed, setCollapsed] = createSignal(false);
  const report = () => props.report;
  const compare = () => props.query.view === 'compare';
  const title = () => compare() ? 'Compare usage by user' : `${breakdownInterval(report())} runtime by user`;
  const select = (start: string) => props.apply({ ...props.query, view: 'report', start, cursor: undefined });
  const through = () => report().generatedAt.slice(0, 10);
  const peak = createMemo(() => Math.max(1, ...report().series.map(point => point.runtimeSeconds)));
  const UsageCell = (cell: { seconds: number | null }) => {
    const cost = createMemo(() => pricing.rate() && cell.seconds !== null ? pricing.cost(cell.seconds) : '');
    return <td class="admin-mono" aria-label={cell.seconds === null ? undefined
      : `${duration(cell.seconds)} (${cell.seconds} seconds)${cost() ? ` · ${cost()}` : ''}`}>
      {duration(cell.seconds)}<Show when={cost()}>{amount => <span class="analytics-cell-spend">{amount()}</span>}</Show>
    </td>;
  };
  return <Show when={props.query.view !== 'report'} fallback={
    <section class="admin-panel analytics-history">
      <div class="admin-panel-heading"><h2>Period history</h2>
        <button type="button" class="admin-secondary-button" onClick={() => props.apply({ ...props.query, view: 'compare', cursor: undefined })}>Compare periods</button>
      </div>
      <div class="analytics-periods" classList={{ 'has-spend': !!pricing.rate() }}>
        <For each={[...report().series].reverse()}>{point =>
          <button type="button" aria-pressed={point.start === report().start} onClick={() => select(point.start)}>
            <span class="analytics-period-label">
              <Show when={report().period === 'month' || report().period === 'year'} fallback={span(point)}>
                <span aria-hidden="true">{report().period === 'year' ? point.start : monthLabel.format(new Date(point.periodStart))}</span>
                <span class="admin-visually-hidden">{span(point)}</span>
              </Show>
              <span class="admin-visually-hidden">UTC</span>
              <PeriodCoverage point={point} through={through()} />
            </span>
            <span class="analytics-period-bar" aria-hidden="true" style={{ width: `${point.runtimeSeconds / peak() * 100}%` }} />
            <span class="admin-mono">{duration(point.runtimeSeconds)}
              <span class="admin-visually-hidden"> ({point.runtimeSeconds} seconds)
                {point.sessionCount !== null && ` · ${point.sessionCount} ${point.sessionCount === 1 ? 'session' : 'sessions'}`}
              </span>
            </span>
            <Show when={pricing.rate()}><span class="admin-mono">{pricing.cost(point.runtimeSeconds)}</span></Show>
          </button>}
        </For>
      </div>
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
              <PeriodCoverage point={point} through={through()} />
            </th>}</For><Show when={!compare()}><th scope="col">Total</th></Show></tr></thead>
            <tbody><For each={report().users}>{user => <tr>
              <th scope="row"><Show when={compare() && user.runtimeSeconds !== null} fallback={user.email}>
                <A href={`/admin/analytics/users/${user.userKey}?${analyticsParams(props.query)}`}>{user.email}</A>
              </Show>
                <Show when={user.accountStatus === 'deleted'}><small>Deleted</small></Show>
              </th>
              <For each={user.cells}>{seconds => <UsageCell seconds={seconds} />}</For>
              <Show when={!compare()}><UsageCell seconds={user.runtimeSeconds} /></Show>
            </tr>}</For></tbody>
            <tfoot><tr><th scope="row">All users</th><For each={report().series}>{point => <UsageCell seconds={point.runtimeSeconds} />}</For>
              <Show when={!compare()}><UsageCell seconds={report().historyUpdatedAt === null ? null : report().summary.runtimeSeconds} /></Show>
            </tr></tfoot>
          </table>
        </div>
      </Show>
      <p>{compare() ? 'Choose a date to open its report. No record does not mean zero usage.'
        : 'Daily records update separately and may differ from calendar totals. Only recorded dates are shown.'}</p>
    </section>
  </Show>;
}
