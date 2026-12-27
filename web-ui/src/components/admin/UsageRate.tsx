import { For, Show, createContext, createMemo, createSignal, useContext, type ParentProps } from 'solid-js';
import { convertRate, currencies, isUsageRate, spend, unitSeconds, type UsageRate } from '../../../../src/lib/usage-rate';
import { previewConfiguration, startConfigurationRun } from '../../api/client';
import { useAdministration, useAdministrationRefresh } from './AdministrationLayout';

type RateUnit = UsageRate['unit'];

function createPricing() {
  const configuration = useAdministration();
  const refresh = useAdministrationRefresh();
  const settings = (configuration.sections.usageReports ?? {}) as { enabled?: boolean; rate?: unknown; exportRevision?: string };
  const initial = isUsageRate(settings.rate) ? settings.rate : undefined;
  const [saved, setSaved] = createSignal(initial);
  const [revision, setRevision] = createSignal(settings.exportRevision);
  const [unit, setUnit] = createSignal<RateUnit>(initial?.unit ?? 'hour');
  const [draft, setDraft] = createSignal<UsageRate>(initial ?? { amount: '', unit: 'hour', currency: 'USD' });
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const rate = createMemo(() => isUsageRate(draft()) ? draft() : undefined);
  const invalid = () => draft().amount !== '' && !rate();
  const display = () => rate() ? convertRate(rate()!, unit()) : { amount: draft().amount, approximate: false };
  const dirty = () => invalid() || rate()?.amount !== saved()?.amount || rate()?.unit !== saved()?.unit || rate()?.currency !== saved()?.currency;
  const edit = (change: Partial<UsageRate>) => {
    setError('');
    setDraft({ ...draft(), ...change });
  };
  const reset = () => {
    const price = saved();
    setUnit(price?.unit ?? 'hour');
    edit(price ?? { amount: '', unit: 'hour', currency: 'USD' });
  };
  const cost = (seconds: number | null, withCurrency = true) => {
    const price = rate();
    if (!price || seconds === null) return '—';
    const [whole, fraction] = spend(seconds, price)!.split('.');
    const amount = BigInt(whole).toLocaleString('en-US') + (fraction ? `.${fraction}` : '');
    return withCurrency ? `${price.currency} ${amount}` : amount;
  };
  const basis = (seconds: number) => {
    const price = rate();
    return price ? `${seconds.toLocaleString('en-US')} seconds × ${price.currency} ${price.amount} / ${unitSeconds[price.unit].toLocaleString('en-US')} s` : '';
  };
  async function save() {
    if (busy() || invalid() || !dirty() || configuration.activeRunId) return;
    setBusy(true);
    setError('');
    try {
      const price = rate();
      const base = configuration.revision;
      const values: Record<string, unknown> = { enabled: false, ...settings, rate: price };
      delete values.settingsRevision;
      delete values.exportRevision;
      const review = await previewConfiguration('usageReports', base, values);
      if (review.baseRevision !== base || review.warnings.length || review.changes.some(change => change.field !== 'rate')) {
        throw new Error('Review the report schedule separately');
      }
      const response = await startConfigurationRun('usageReports', base, values);
      // This section runs one task. Only its final successful snapshot confirms a save.
      const last = (await response.text()).trim().split('\n').pop();
      const event = last && JSON.parse(last);
      if (event?.type !== 'snapshot' || event.run?.section !== 'usageReports' || event.run.state !== 'succeeded'
        || event.run.resultingRevision !== base + 1 || typeof event.run.runId !== 'string' || !event.run.runId) {
        throw new Error('Unconfirmed rate change');
      }
      setSaved(price);
      setRevision(price ? event.run.runId : undefined);
      refresh();
    } catch {
      setError('Could not save the company rate. Reload Analytics to check the latest settings.');
    } finally { setBusy(false); }
  }
  return { rate, dirty, revision, cost, basis, draft, display, unit, setUnit, edit, invalid, save, reset, busy, error,
    locked: () => Boolean(configuration.activeRunId), enabled: settings.enabled };
}

const Pricing = createContext<ReturnType<typeof createPricing>>();

export function UsageRateProvider(props: ParentProps) {
  const pricing = createPricing();
  return <Pricing value={pricing}>{props.children}</Pricing>;
}

export function useUsageRate() {
  const pricing = useContext(Pricing);
  if (!pricing) throw new Error('Analytics pricing context is unavailable');
  return pricing;
}

export function UsageRateControls() {
  const p = useUsageRate();
  return <div class="analytics-pricing">
    <div class="analytics-price-fields">
      <label for="usage-rate">Usage rate</label>
      <input id="usage-rate" inputmode="decimal" autocomplete="off" placeholder="Enter rate" disabled={p.busy()}
        value={p.display().amount} aria-invalid={p.invalid() ? 'true' : 'false'} aria-describedby="usage-rate-note"
        onInput={e => p.edit({ amount: e.currentTarget.value, unit: p.unit() })} />
      <select aria-label="Currency" disabled={p.busy()} value={p.draft().currency} onChange={e => p.edit({ currency: e.currentTarget.value })}>
        <For each={currencies}>{currency => <option value={currency}>{currency}</option>}</For>
      </select>
      <select aria-label="Rate unit" disabled={p.busy()} value={p.unit()} onChange={e => p.setUnit(e.currentTarget.value as RateUnit)}>
        <option value="second">/ second</option><option value="minute">/ minute</option><option value="hour">/ hour</option>
      </select>
    </div>
    <div id="usage-rate-note">
      <Show when={p.invalid()} fallback={<>
        <Show when={p.display().approximate}><small>Approximate display. Calculated at {p.draft().currency} {p.draft().amount} per {p.draft().unit}.</small></Show>
        <small>{p.dirty() ? (p.rate() ? 'Preview · Save to use in exports' : 'Remove saved price from reports')
          : p.rate() ? 'Saved company rate' : 'Enter a rate to see spend'}</small>
      </>}><small role="alert">Enter a nonnegative amount with up to 12 digits before and after the decimal point.</small></Show>
      <Show when={p.dirty()}>
        <Show when={p.enabled}><small>Saving changes future monthly emails.</small></Show>
        <Show when={p.locked()}><small>Another settings change is in progress.</small></Show>
        <button type="button" class="admin-secondary-button" disabled={p.busy()} onClick={p.reset}>Reset</button>
        <button type="button" class="admin-primary-button" disabled={p.busy() || p.invalid() || p.locked()} onClick={() => void p.save()}>
          {p.busy() ? 'Saving…' : !p.draft().amount ? 'Clear rate' : 'Save rate'}
        </button>
      </Show>
      <Show when={p.error()}><p role="alert">{p.error()}</p></Show>
    </div>
  </div>;
}
