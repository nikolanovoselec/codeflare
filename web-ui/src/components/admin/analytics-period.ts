import { z } from 'zod';
import type { AnalyticsQuery } from '../../api/analytics';

type Period = AnalyticsQuery['period'];
export const periods = ['day', 'week', 'month', 'year', 'custom'] as const;
export const today = () => new Date().toISOString().slice(0, 10);
export const oldestDay = () => new Date(Date.now() - 399 * 86_400_000).toISOString().slice(0, 10);

export function customError(from: string, to: string) {
  if (!z.iso.date().safeParse(from).success || !z.iso.date().safeParse(to).success) return 'Enter both dates.';
  if (from > to) return 'From must be on or before To.';
  if (to > today()) return 'Choose dates no later than today (UTC).';
  if (from < oldestDay()) return `Daily history starts ${oldestDay()}. For earlier usage, choose Week, Month or Year.`;
  return '';
}

export function startFor(period: Period, day = today()) {
  if (period === 'month') return day.slice(0, 7);
  if (period === 'year') return day.slice(0, 4);
  if (period !== 'week') return day;
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
}

export function step({ period, start }: AnalyticsQuery, amount: number) {
  const date = new Date(start);
  if (period === 'year') date.setUTCFullYear(date.getUTCFullYear() + amount);
  else if (period === 'month') date.setUTCMonth(date.getUTCMonth() + amount);
  else date.setUTCDate(date.getUTCDate() + amount * (period === 'week' ? 7 : 1));
  return startFor(period, date.toISOString().slice(0, 10));
}

export function validPreset(period: Period, start: string) {
  const day = period === 'month' ? `${start}-01` : period === 'year' ? `${start}-01-01` : start;
  return z.iso.date().safeParse(day).success && day <= today() && startFor(period, day) === start;
}

export function appliedQuery(search: string): AnalyticsQuery {
  const params = new URLSearchParams(search);
  const period = periods.find(value => value === params.get('period'));
  const start = params.get('start') || '';
  const end = params.get('end') ?? undefined;
  const sort = params.get('sort');
  const defaults = { sort: 'runtimeSeconds', direction: 'desc' } as const;
  if (!period || (period === 'custom' ? customError(start, end ?? '') : !validPreset(period, start) || end !== undefined)) {
    return { view: 'report', period: 'month', start: startFor('month'), ...defaults };
  }
  return {
    period, start, end, view: period === 'custom' ? 'breakdown' : params.get('view') === 'compare' ? 'compare' : 'report',
    roster: params.get('roster') === 'all' ? 'all' : undefined,
    sort: sort === 'email' || (sort === 'sessionCount' && period !== 'custom') ? sort : defaults.sort,
    direction: params.get('direction') === 'asc' ? 'asc' : defaults.direction, cursor: params.get('cursor') || undefined,
  };
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
export const dateLabel = (iso: string) => dateFormat.format(new Date(iso));
export function span({ periodStart: from, periodEnd: to }: { periodStart: string; periodEnd: string }) {
  if (from === to) return dateLabel(from);
  const first = from.slice(0, 7) === to.slice(0, 7) ? Number(from.slice(8))
    : from.slice(0, 4) === to.slice(0, 4) ? dateLabel(from).slice(0, -5) : dateLabel(from);
  return `${first} – ${dateLabel(to)}`;
}

export function duration(seconds: number | null) {
  if (seconds === null) return 'No record';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60) % 60;
  const base = seconds < 3600 ? `${minutes}m` : `${Math.floor(seconds / 3600)}h ${String(minutes).padStart(2, '0')}m`;
  return seconds % 60 ? `${base} ${String(seconds % 60).padStart(2, '0')}s` : base;
}

export function percentage(value: number | null) {
  return value === null ? 'N/A' : `${Number(value.toFixed(1))}%`;
}
