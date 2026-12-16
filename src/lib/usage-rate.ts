/// <reference lib="es2022.intl" />

export const unitSeconds = { second: 1, minute: 60, hour: 3600 } as const;
type RateUnit = keyof typeof unitSeconds;
export interface UsageRate { amount: string; unit: RateUnit; currency: string }
export const currencies = Intl.supportedValuesOf('currency');

export function isUsageRate(value: unknown): value is UsageRate {
  if (!value || typeof value !== 'object') return false;
  const { amount, unit, currency } = value as Partial<UsageRate>;
  return Object.keys(value).length === 3 && typeof amount === 'string' && /^\d{1,12}(?:\.\d{1,12})?$/.test(amount)
    && (unit === 'second' || unit === 'minute' || unit === 'hour') && typeof currency === 'string' && currencies.includes(currency);
}

// Keep the original amount and denominator. A rounded unit conversion is only a display value.
function price(rate: UsageRate, seconds: number, places: number) {
  const [whole, fraction = ''] = rate.amount.split('.');
  const numerator = BigInt(whole + fraction) * BigInt(seconds) * 10n ** BigInt(places);
  const denominator = 10n ** BigInt(fraction.length) * BigInt(unitSeconds[rate.unit]);
  const digits = ((numerator + denominator / 2n) / denominator).toString().padStart(places + 1, '0');
  const amount = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return { amount, approximate: numerator % denominator !== 0n };
}

export function convertRate(rate: UsageRate, unit: RateUnit) {
  if (unit === rate.unit) return { amount: rate.amount, approximate: false };
  const { amount, approximate } = price(rate, unitSeconds[unit], 12);
  return { amount: amount.replace(/0+$/, '').replace(/\.$/, ''), approximate };
}

const precision = new Map<string, number>();
export function spend(seconds: number | null, rate: UsageRate): string | null {
  if (seconds === null) return null;
  let places = precision.get(rate.currency);
  if (places === undefined) {
    places = new Intl.NumberFormat('en', { style: 'currency', currency: rate.currency }).resolvedOptions().maximumFractionDigits!;
    precision.set(rate.currency, places);
  }
  return price(rate, seconds, places).amount;
}

export const spendColumns = 'rate,rate_unit,currency,spend,company_spend';
export function spendFields(rate: UsageRate, seconds: number, total: number) {
  return [rate.amount, rate.unit, rate.currency, spend(seconds, rate), spend(total, rate)];
}
