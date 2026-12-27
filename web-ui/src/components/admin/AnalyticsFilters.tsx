import { mdiChevronDown, mdiChevronLeft, mdiChevronRight } from '@mdi/js';
import { For, Show, createEffect, createSignal } from 'solid-js';
import type { AnalyticsQuery } from '../../api/analytics';
import Icon from '../Icon';
import { customError, oldestDay, periods, startFor, step, today, validPreset } from './analytics-period';
import './AnalyticsFilters.css';

const months = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function MonthPicker(props: { start: string; select: (start: string) => void }) {
  let trigger!: HTMLButtonElement;
  let dialog!: HTMLDivElement;
  const buttons: HTMLButtonElement[] = [];
  const [open, setOpen] = createSignal(false);
  const [year, setYear] = createSignal('');
  const [cursor, setCursor] = createSignal(0);
  const selected = () => Number(props.start.slice(5, 7)) - 1;
  const last = (value = year()) => value === startFor('year') ? Number(today().slice(5, 7)) - 1 : 11;
  const key = (index: number) => `${year()}-${String(index + 1).padStart(2, '0')}`;

  function show() {
    setYear(props.start.slice(0, 4));
    setCursor(selected());
    setOpen(true);
  }
  function close() {
    setOpen(false);
    trigger.focus();
  }
  createEffect(open, visible => {
    if (!visible) return;
    dialog.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    dialog.scrollIntoView?.({ block: 'nearest' });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !trigger.contains(event.target) && !dialog.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  });

  function changeYear(delta: number, control?: HTMLButtonElement) {
    const next = Number(year()) + delta;
    if (next < 1 || next > Number(startFor('year'))) return;
    const nextYear = String(next).padStart(4, '0');
    const nextCursor = Math.min(cursor(), last(nextYear));
    setYear(nextYear);
    setCursor(nextCursor);
    queueMicrotask(() => { if (!control || control.disabled) buttons[nextCursor]?.focus(); });
  }
  function navigate(event: KeyboardEvent, index: number) {
    const targets: Record<string, number> = {
      ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - 3, ArrowDown: index + 3,
      Home: 0, End: last(),
    };
    if (event.key === 'PageUp' || event.key === 'PageDown') changeYear(event.key === 'PageUp' ? -1 : 1);
    else if (typeof targets[event.key] === 'number') buttons[targets[event.key]]?.focus();
    else return;
    event.preventDefault();
  }

  return <>
    <button ref={trigger} type="button" class="analytics-month-trigger" aria-haspopup="dialog" aria-expanded={open() ? 'true' : 'false'}
      aria-controls={open() ? 'analytics-month-dialog' : undefined}
      onClick={() => open() ? close() : show()} onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        if (open()) buttons[cursor()].focus();
        else show();
      }}>
      <span>{months[selected()]} {props.start.slice(0, 4)}</span><Icon path={mdiChevronDown} size={16} aria-hidden="true" />
    </button>
    <Show when={open()}>
      <div ref={dialog} id="analytics-month-dialog" class="analytics-month-dialog" role="dialog" aria-label="Choose UTC month"
        aria-describedby="analytics-month-help">
        <span id="analytics-month-help" hidden>Use arrow keys to move between months and Page Up or Page Down to change year.</span>
        <div class="analytics-month-year">
          <button type="button" aria-label="Previous year" disabled={Number(year()) <= 1} onClick={e => changeYear(-1, e.currentTarget)}>
            <Icon path={mdiChevronLeft} size={20} aria-hidden="true" />
          </button>
          <strong aria-live="polite">{year()}</strong>
          <button type="button" aria-label="Next year" disabled={year() >= startFor('year')} onClick={e => changeYear(1, e.currentTarget)}>
            <Icon path={mdiChevronRight} size={20} aria-hidden="true" />
          </button>
        </div>
        <div class="analytics-month-grid">
          <For each={months}>{(month, index) => <button type="button" ref={button => { buttons[index()] = button; }}
            aria-label={`${month} ${year()}`} aria-pressed={key(index()) === props.start ? 'true' : 'false'} disabled={index() > last()}
            tabindex={index() === cursor() ? 0 : -1} onFocus={() => setCursor(index())}
            onKeyDown={event => navigate(event, index())} onClick={() => { close(); props.select(key(index())); }}>
            {month.slice(0, 3)}
          </button>}</For>
        </div>
      </div>
    </Show>
  </>;
}

export default function AnalyticsFilters(props: {
  query: AnalyticsQuery; apply: (next: AnalyticsQuery) => void; dirty: (value: boolean) => void;
}) {
  let fromField: HTMLInputElement | undefined;
  let toField: HTMLInputElement | undefined;
  const [custom, setCustom] = createSignal(false);
  const [from, setFrom] = createSignal('');
  const [to, setTo] = createSignal('');
  const [error, setError] = createSignal('');
  createEffect(() => props.query, q => {
    setCustom(q.period === 'custom');
    setFrom(q.period === 'custom' ? q.start : startFor('month') + '-01');
    setTo(q.end ?? today());
    setError('');
  });
  createEffect(() => custom() && (props.query.period !== 'custom' || from() !== props.query.start || to() !== props.query.end),
    dirty => { props.dirty(dirty); });
  const preset = (period: AnalyticsQuery['period'], start = startFor(period)) => {
    if (!validPreset(period, start)) return;
    setCustom(false);
    setError('');
    props.apply({ ...props.query, period, start, end: undefined, cursor: undefined, view: props.query.view === 'compare' ? 'compare' : 'report' });
  };
  function changeDate(field: HTMLInputElement) {
    const { period } = props.query;
    if (field.value && field.validity.valid) {
      if (period === 'year') preset(period, field.value.padStart(4, '0'));
      else if (validPreset('day', field.value)) preset(period, startFor(period, field.value));
    }
    field.value = props.query.start;
  }
  function apply() {
    const message = customError(from(), to());
    setError(message);
    if (message) {
      const field = !from() || from() < oldestDay() || (to() && from() > to()) ? fromField : toField;
      field?.focus();
      return;
    }
    const q = props.query;
    props.apply({ ...q, view: 'breakdown', period: 'custom', start: from(), end: to(), cursor: undefined,
      ...(q.sort === 'sessionCount' && { sort: 'runtimeSeconds', direction: 'desc' }) });
  }
  const active = () => custom() ? 'custom' : props.query.period;
  const period = () => props.query.period;
  return <form class="analytics-filters" novalidate onSubmit={event => { event.preventDefault(); if (custom()) apply(); }}>
    <div class="analytics-segments" role="group" aria-label="Usage period">
      <For each={periods}>{item => <button type="button" aria-pressed={active() === item ? 'true' : 'false'}
        onClick={() => item === 'custom' ? setCustom(true) : preset(item)}>{item[0].toUpperCase() + item.slice(1)}</button>}</For>
    </div>
    <Show when={custom()} fallback={<div class="analytics-calendar">
      <div class="analytics-date-stepper">
        <button type="button" aria-label={`Previous ${period()}`} disabled={step(props.query, -1) < '0001'}
          onClick={() => preset(period(), step(props.query, -1))}>
          <Icon path={mdiChevronLeft} size={20} aria-hidden="true" />
        </button>
        <Show when={period() === 'month'} fallback={
          <input aria-label={period() === 'week' ? 'Week starting Monday' : `UTC ${period()}`}
            type={period() === 'year' ? 'number' : 'date'} min={period() === 'year' ? '1' : '0001-01-01'}
            max={period() === 'year' ? startFor('year') : today()} value={props.query.start}
            onChange={event => changeDate(event.currentTarget)} />
        }>
          <MonthPicker start={props.query.start} select={start => preset('month', start)} />
        </Show>
        <button type="button" aria-label={`Next ${period()}`} disabled={props.query.start >= startFor(period())}
          onClick={() => preset(period(), step(props.query, 1))}>
          <Icon path={mdiChevronRight} size={20} aria-hidden="true" />
        </button>
      </div>
      <Show when={period() === 'week'}><small>Monday to Sunday · UTC</small></Show>
    </div>}>
      <div class="analytics-custom-range">
        <label>From<input ref={fromField} aria-describedby="analytics-range-hint" type="date" min={oldestDay()} max={today()}
          value={from()} onInput={e => { setFrom(e.currentTarget.value); setError(''); }} /></label>
        <label>To<input ref={toField} aria-describedby="analytics-range-hint" type="date" min={oldestDay()} max={today()}
          value={to()} onInput={e => { setTo(e.currentTarget.value); setError(''); }} /></label>
        <button class="admin-primary-button" type="submit">Apply</button>
        <small id="analytics-range-hint">Inclusive · UTC · From {oldestDay()}</small>
        <Show when={error()}><p role="alert">{error()}</p></Show>
      </div>
    </Show>
  </form>;
}
