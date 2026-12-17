import { z } from 'zod';
import { baseFetch } from './fetch-helper';

const native = z.enum(['day', 'week', 'month', 'year']);
const count = z.number().int().nonnegative();
const bounds = { outsideRetention: z.boolean().optional(), periodStart: z.iso.date(), periodEnd: z.iso.date() };
const metrics = { sessionCount: count.nullable(), daysUsed: count.nullable() };
const metadata = {
  ...bounds, period: z.enum(['day', 'week', 'month', 'year', 'custom']), start: z.string(), end: z.iso.date().optional(),
  source: native, timezone: z.literal('UTC'), generatedAt: z.iso.datetime(), inProgress: z.boolean(),
  historyUpdatedAt: z.iso.datetime().nullable(), dataSince: z.iso.datetime().nullable(),
  series: z.array(z.object({ ...bounds, start: z.string(), partialHistory: z.boolean().optional(),
    runtimeSeconds: count, sessionCount: count.nullable(), historyUpdatedAt: z.iso.datetime() })),
};
const owner = z.object({
  userKey: z.string().regex(/^[0-9a-f]{64}$/), email: z.string().min(1), accountStatus: z.enum(['active', 'deleted']),
  deletedAt: z.iso.datetime().nullable(), dataSince: metadata.dataSince, historyUpdatedAt: metadata.historyUpdatedAt,
  ...metrics, runtimeSeconds: count.nullable(), sharePercent: z.number().min(0).max(100).nullable(), cells: z.array(count.nullable()),
});
const report = z.object({
  ...metadata, sort: z.enum(['email', 'runtimeSeconds', 'sessionCount']), direction: z.enum(['asc', 'desc']),
  rosterComplete: z.boolean(), totalUsers: count, nextCursor: z.string().nullable(), users: z.array(owner),
  summary: z.object({ ...metrics, runtimeSeconds: count, activeUsers: count }),
});
const detail = owner.extend(metadata);
export type AnalyticsReport = z.infer<typeof report>;
export type AnalyticsQuery = Pick<AnalyticsReport, 'period' | 'start' | 'end'> & {
  view: 'report' | 'compare' | 'breakdown';
  sort?: AnalyticsReport['sort'];
  direction?: AnalyticsReport['direction'];
  cursor?: string;
  roster?: 'all' | 'recorded';
  limit?: number;
};

export function analyticsParams(query: AnalyticsQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  return params;
}

export function getAnalyticsReport(query: AnalyticsQuery) {
  const schema = report.refine(data => data.users.every(user => user.cells.length === (query.view === 'report' ? 0 : data.series.length)));
  return baseFetch<AnalyticsReport>(`/api/admin/usage?${analyticsParams(query)}`, {}, { credentials: 'same-origin', schema });
}

export function getAnalyticsDetail(key: string, { period, start, end }: AnalyticsQuery) {
  const params = analyticsParams({ view: 'report', period, start, end });
  return baseFetch<z.infer<typeof detail>>(`/api/admin/usage/users/${encodeURIComponent(key)}?${params}`, {}, {
    credentials: 'same-origin', schema: detail,
  });
}
