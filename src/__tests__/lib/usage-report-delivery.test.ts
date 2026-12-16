import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildReportArtifacts, reportIdempotencyKey, scheduledDispatchId, testDispatchId } from '../../lib/usage-reports';
import { sendUsageReportEmail } from '../../lib/email';

afterEach(() => vi.unstubAllGlobals());

describe('usage report artifacts and email boundary (REQ-SUB-027)', () => {
  it('builds one escaped summary and exact deterministic CSV', () => {
    const report = buildReportArtifacts('2027-07', [
      { email: 'a+one@example.com', runtimeSeconds: 61, sessionCount: 2 },
      { email: '<ops>@example.com', runtimeSeconds: 3600, sessionCount: 1 },
    ]);
    expect(report.html).toContain('&lt;ops&gt;@example.com');
    expect(report.html).not.toContain('<ops>');
    expect(report.html).not.toMatch(/spend|currency|\brate\b/i);
    expect(report.csv).toBe('email,runtime_seconds,session_count,period_start,period_end,timezone,runtime_duration,runtime_hours\r\n'
      + '<ops>@example.com,3600,1,2027-07-01,2027-07-31,UTC,1h 00m 00s,1.0000\r\n'
      + 'a+one@example.com,61,2,2027-07-01,2027-07-31,UTC,0h 01m 01s,0.0169\r\n');
    expect(buildReportArtifacts('2027-07', [{ email: 'ops,team@example.com', runtimeSeconds: 1, sessionCount: 1 }]).csv)
      .toContain('"ops,team@example.com",1,1');
    expect(buildReportArtifacts('2027-07', [{ email: '=2+2@example.com', runtimeSeconds: 1, sessionCount: 1 }]).csv)
      .toContain("'=2+2@example.com,1,1");
  });

  it.each([
    { amount: '1.80', unit: 'hour', currency: 'CHF' },
    { amount: '0.03', unit: 'minute', currency: 'CHF' },
    { amount: '0.000500000000', unit: 'second', currency: 'CHF' },
  ] as const)('prices seconds per $unit and repeats the whole company spend beyond the HTML top ten', rate => {
    // 10 × 1.354 plus 0.22 is 13.76, not the sum of the displayed user amounts.
    const rows = Array.from({ length: 10 }, (_, i) => ({ email: `user${i}@example.com`, runtimeSeconds: 2708, sessionCount: 1 }));
    rows.unshift({ email: 'last@example.com', runtimeSeconds: 440, sessionCount: 2 });
    const { csv, html } = buildReportArtifacts('2027-07', rows, rate);
    expect(csv.split('\r\n')).toEqual([
      'email,runtime_seconds,session_count,period_start,period_end,timezone,runtime_duration,runtime_hours,rate,rate_unit,currency,spend,company_spend',
      ...Array.from({ length: 10 }, (_, i) => `user${i}@example.com,2708,1,2027-07-01,2027-07-31,UTC,0h 45m 08s,0.7522,${rate.amount},${rate.unit},CHF,1.35,13.76`),
      `last@example.com,440,2,2027-07-01,2027-07-31,UTC,0h 07m 20s,0.1222,${rate.amount},${rate.unit},CHF,0.22,13.76`, '',
    ]);
    expect(html).toContain(rate.amount);
    expect(html).toContain(rate.unit);
    expect(html).toContain('CHF');
    expect(html).toContain('13.76');
    expect(html).toContain('1.35');
    expect(html).not.toContain('last@example.com');
  });

  it('distinguishes a zero rate from an unpriced report without adding a company row', () => {
    const rate = { amount: '0.00', unit: 'second', currency: 'CHF' } as const;
    const { csv } = buildReportArtifacts('2027-07', [{ email: 'ops@example.com', runtimeSeconds: 1, sessionCount: 1 }], rate);
    expect(csv).toContain(',0.00,second,CHF,0.00,0.00\r\n');
    expect(buildReportArtifacts('2027-07', [], rate).csv.split('\r\n')).toEqual([expect.stringMatching(/,company_spend$/), '']);
  });

  it('uses the calendar report month and unwrapped hours even across leap and year boundaries', () => {
    for (const [month, last] of [['2024-02', '29'], ['2026-02', '28'], ['2026-12', '31']]) {
      const report = buildReportArtifacts(month, [{ email: '@ops,"team"\nunit', runtimeSeconds: 226800, sessionCount: 3 }]);
      expect(report.csv).toContain(`"'@ops,""team""\nunit",226800,3,${month}-01,${month}-${last},UTC,63h 00m 00s,63.0000\r\n`);
    }
  });

  it('separates scheduled and repeated test dispatch identities', () => {
    expect(scheduledDispatchId(7, '2027-07')).toBe('scheduled:7:2027-07');
    expect(testDispatchId('request-a')).not.toBe(testDispatchId('request-b'));
    expect(reportIdempotencyKey(7, '2027-07', ' Admin@Example.com ')).toBe(reportIdempotencyKey(7, '2027-07', 'admin@example.com'));
  });

  it('sends one bounded CSV attachment with deterministic idempotency', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendUsageReportEmail({
      recipient: 'admin@example.com', reportMonth: '2027-07', html: '<p>summary</p>', csv: 'email,runtime_seconds,session_count\r\n',
      idempotencyKey: 'usage-report:7:2027-07:admin@example.com', env: { RESEND_API_KEY: 'key', RESEND_EMAIL: 'reports@example.com' },
    })).resolves.toBe('accepted');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.to).toEqual(['admin@example.com']);
    expect(body.attachments).toHaveLength(1);
    expect(fetchMock.mock.calls[0][1].headers['Idempotency-Key']).toBe('usage-report:7:2027-07:admin@example.com');
  });

  it('fails closed for absent provider configuration and oversized attachments', async () => {
    await expect(sendUsageReportEmail({ recipient: 'a@example.com', reportMonth: '2027-07', html: '', csv: '', idempotencyKey: 'x', env: {} }))
      .resolves.toBe('provider_unavailable');
    await expect(sendUsageReportEmail({ recipient: 'a@example.com', reportMonth: '2027-07', html: '', csv: 'x'.repeat(8 * 1024 * 1024 + 1), idempotencyKey: 'x', env: { RESEND_API_KEY: 'key' } }))
      .resolves.toBe('attachment_too_large');
  });
});
