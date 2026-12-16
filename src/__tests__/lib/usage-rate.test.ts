import { describe, expect, it } from 'vitest';
import { spend, convertRate, isUsageRate, type UsageRate } from '../../lib/usage-rate';

const rate: UsageRate = { amount: '1', currency: 'CHF', unit: 'hour' };

describe('Exact company usage pricing', () => {
  it.each([['0.000125', 'second'], ['0.0075', 'minute'], ['0.45', 'hour']] as const)('uses the same seconds at %s per %s', (amount, unit) => {
    const price = { ...rate, amount, unit };
    expect(spend(3600, price)).toBe('0.45');
    expect(spend(1800, price)).toBe('0.23');
    expect(spend(1799, price)).toBe('0.22');
  });
  it('distinguishes no record from zero, and charges fractional units without minimums', () => {
    expect(spend(null, rate)).toBeNull();
    expect(spend(0, rate)).toBe('0.00');
    expect(spend(100, { ...rate, amount: '0' })).toBe('0.00');
    expect(spend(90, { ...rate, amount: '36' })).toBe('0.90');
    expect(spend(1, { ...rate, unit: 'second', amount: '1.005' })).toBe('1.01');
    expect(spend(1, { ...rate, unit: 'second', amount: '0.5', currency: 'JPY' })).toBe('1');
    expect(spend(1, { ...rate, unit: 'second', amount: '0.0005', currency: 'KWD' })).toBe('0.001');
    expect(spend(1000000000, { ...rate, unit: 'second', amount: '999999999999.000000000005' })).toBe('999999999999000000000.01');
  });
  it('identifies approximate display conversions without changing the exact price', () => {
    expect(convertRate(rate, 'minute')).toEqual({ amount: '0.016666666667', approximate: true });
    expect(convertRate({ ...rate, amount: '1.80' }, 'second')).toEqual({ amount: '0.0005', approximate: false });
    expect(spend(3600, rate)).toBe('1.00');
  });
  it.each(['', '-1', '+1', 'Infinity', '1e-2', '1,000.25', '1.0000000000001', '1234567890123'])('rejects invalid rate %s', amount => {
    expect(isUsageRate({ ...rate, amount })).toBe(false);
  });
});
