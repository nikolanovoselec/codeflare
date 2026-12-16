import { spendFields, type UsageRate } from './usage-rate';
import type { UsagePeriod } from './admin-usage';

const DAY = 86_400_000;

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && dateOnly(date) === value;
}

function validStart(period: UsagePeriod, start: string): boolean {
  if (period === 'year') return /^\d{4}$/.test(start);
  if (period === 'month') return /^\d{4}-(0[1-9]|1[0-2])$/.test(start);
  return validDay(start) && (period === 'day' || new Date(start).getUTCDay() === 1);
}

export function calendarBounds(period: UsagePeriod, start: string) {
  const periodStart = period === 'month' ? `${start}-01` : period === 'year' ? `${start}-01-01` : start;
  const end = new Date(periodStart);
  if (period === 'week') end.setUTCDate(end.getUTCDate() + 6);
  if (period === 'month') end.setUTCMonth(end.getUTCMonth() + 1, 0);
  if (period === 'year') end.setUTCMonth(11, 31);
  return { periodStart, periodEnd: dateOnly(end) };
}

// A custom selection may use one stored distinct count, never a sum of daily counts.
function matchingPeriod(start: string, end: string): UsagePeriod | null {
  if (start === end) return 'day';
  if (validStart('week', start) && calendarBounds('week', start).periodEnd === end) return 'week';
  if (start.endsWith('-01') && calendarBounds('month', start.slice(0, 7)).periodEnd === end) return 'month';
  if (start.endsWith('-01-01') && `${start.slice(0, 4)}-12-31` === end) return 'year';
  return null;
}

export function resolvePeriod(
  { period, start, end }: { period: UsagePeriod | 'custom'; start: string; end?: string }, now: Date,
) {
  const today = dateOnly(now);
  const dailySince = dateOnly(new Date(now.getTime() - 399 * DAY));
  const metadata = { generatedAt: now.toISOString(), timezone: 'UTC', dailySince };
  if (period === 'custom') {
    if (!end || !validDay(start) || !validDay(end) || start < dailySince || end > today || start > end) return null;
    return { ...metadata, periodStart: start, periodEnd: end, inProgress: end === today,
      native: matchingPeriod(start, end), monthly: Date.parse(end) - Date.parse(start) >= 31 * DAY };
  }
  if (end !== undefined || !validStart(period, start)) return null;
  const bounds = calendarBounds(period, start);
  return { ...metadata, ...bounds, inProgress: bounds.periodStart <= today && bounds.periodEnd >= today,
    native: period, monthly: false };
}

// Both report downloads and the monthly attachment keep seconds authoritative.
export function durationFields(seconds: number | null): [string, string] {
  if (seconds === null) return ['', ''];
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const rest = String(seconds % 60).padStart(2, '0');
  return [`${Math.floor(seconds / 3600)}h ${minutes}m ${rest}s`, (seconds / 3600).toFixed(4)];
}

export function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^\s*[=+@-]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

interface ExportPeriod {
  period: UsagePeriod | 'custom';
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  outsideRetention?: boolean;
}

interface ExportOwner {
  userKey: string;
  email: string;
  accountStatus: string;
  dataSince: string | null;
  deletedAt: string | null;
}

interface ExportUsage {
  runtimeSeconds: number | null;
  sessionCount: number | null;
  historyUpdatedAt: string | null;
  daysUsed?: number | null;
}

export function usageCsvLine(owner: ExportOwner, usage: ExportUsage | undefined, total: number,
  { period, periodStart, periodEnd, generatedAt, outsideRetention }: ExportPeriod, range?: [string, string], rate?: UsageRate) {
  const runtime = usage?.runtimeSeconds ?? null;
  const today = generatedAt.slice(0, 10);
  const late = owner.dataSince && owner.dataSince.slice(0, 10) > periodStart;
  const coverage = outsideRetention ? 'outside_retention' : runtime === null ? 'no_record' : late ? 'partial' : 'recorded';
  const sessionStatus = runtime === null ? 'no_record' : usage?.sessionCount == null ? 'not_derivable' : 'recorded';
  return [owner.userKey, owner.email, owner.accountStatus, owner.dataSince, owner.deletedAt,
    runtime, usage?.sessionCount, usage?.historyUpdatedAt, period, periodStart, periodEnd, 'UTC', ...durationFields(runtime),
    usage?.daysUsed, runtime === null || !total ? null : runtime * 100 / total, sessionStatus, coverage,
    periodStart <= today && today <= periodEnd, generatedAt, ...(range ?? []),
    ...(rate && runtime !== null ? spendFields(rate, runtime, total) : []),
  ].map(csvCell).join(',') + '\r\n';
}
