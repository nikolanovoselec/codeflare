import { For, Show, createEffect, createSignal } from 'solid-js';
import type { AnalyticsQuery } from '../../api/analytics';
import { customError, oldestDay, periods, startFor, step, today, validPreset } from './analytics-period';

export default function AnalyticsFilters(props: {
  query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void; dirty: (value: boolean) => void;
}) {
  let fromField: HTMLInputElement | undefined;
  let toField: HTMLInputElement | undefined;
  const [custom, setCustom] = createSignal(false);
  const [from, setFrom] = createSignal('');
  const [to, setTo] = createSignal('');
  const [error, setError] = createSignal('');
  createEffect(() => {
    const q = props.query;
    setCustom(q.period === 'custom');
    setFrom(q.period === 'custom' ? q.start : startFor('month') + '-01');
    setTo(q.end ?? today());
    setError('');
  });
  createEffect(() => props.dirty(custom() && (props.query.period !== 'custom' || from() !== props.query.start || to() !== props.query.end)));
  const preset = (period: AnalyticsQuery['period'], start = startFor(period)) => {
    if (!validPreset(period, start)) return;
    setCustom(false);
    setError('');
    props.apply({ ...props.query, period, start, end: undefined, cursor: undefined, view: props.query.view === 'compare' ? 'compare' : 'report' });
  };
  function apply() {
    const message = customError(from(), to());
    setError(message);
    if (message) {
      const field = !from() || from() < oldestDay() || from() > to() ? fromField : toField;
      field?.focus();
      return;
    }
    const q = props.query;
    props.apply({ ...q, view: 'breakdown', period: 'custom', start: from(), end: to(), cursor: undefined,
      ...(q.sort === 'sessionCount' && { sort: 'runtimeSeconds', direction: 'desc' }) });
  }
  const active = () => custom() ? 'custom' : props.query.period;
  return <form class="admin-filter-bar" novalidate onSubmit={event => { event.preventDefault(); if (custom()) apply(); }}>
    <div class="admin-segmented" role="group" aria-label="Usage period">
      <For each={periods}>{period => <button type="button" classList={{ 'is-active': active() === period }} aria-pressed={active() === period}
        onClick={() => period === 'custom' ? setCustom(true) : preset(period)}>{period[0].toUpperCase() + period.slice(1)}</button>}</For>
    </div>
    <Show when={custom()} fallback={<div class="analytics-stepper">
      <button type="button" aria-label={`Previous ${props.query.period}`} onClick={() => preset(props.query.period, step(props.query, -1))}>‹</button>
      <label><span class="admin-visually-hidden">{props.query.period === 'week' ? 'Week starting Monday' : `UTC ${props.query.period}`}</span>
        <input type={props.query.period === 'year' ? 'number' : props.query.period === 'month' ? 'month' : 'date'}
          min={props.query.period === 'year' ? '1' : undefined} max={props.query.period === 'week' ? today() : startFor(props.query.period)}
          value={props.query.start} onChange={event => {
            const value = event.currentTarget.value;
            if (value && value <= today()) preset(props.query.period, startFor(props.query.period, value));
            event.currentTarget.value = props.query.start;
          }} />
      </label>
      <button type="button" aria-label={`Next ${props.query.period}`} disabled={props.query.start >= startFor(props.query.period)}
        onClick={() => preset(props.query.period, step(props.query, 1))}>›</button>
      <small>{props.query.period === 'week' ? 'Monday to Sunday' : `Calendar ${props.query.period}`} · UTC</small>
    </div>}>
      <label>From<input ref={fromField} aria-describedby="analytics-range-hint" type="date" min={oldestDay()} max={today()} value={from()} onInput={e => { setFrom(e.currentTarget.value); setError(''); }} /></label>
      <label>To<input ref={toField} aria-describedby="analytics-range-hint" type="date" min={oldestDay()} max={today()} value={to()} onInput={e => { setTo(e.currentTarget.value); setError(''); }} /></label>
      <button class="admin-primary-button" type="submit">Apply</button>
      <small id="analytics-range-hint">Inclusive · UTC · From {oldestDay()}</small>
      <Show when={error()}><p role="alert">{error()}</p></Show>
    </Show>
  </form>;
}
