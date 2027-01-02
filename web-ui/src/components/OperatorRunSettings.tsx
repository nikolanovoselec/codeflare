import { For, Show, createEffect, createSignal, createUniqueId, type Component } from 'solid-js';
import '../styles/operator-run-settings.css';

const units = { seconds: 1, minutes: 60, hours: 3600 } as const;
type Unit = keyof typeof units;
const unitFor = (seconds: number): Unit => seconds % 3600 === 0 ? 'hours' : seconds % 60 === 0 ? 'minutes' : 'seconds';
export const validRunSeconds = (seconds: number) => Number.isSafeInteger(seconds) && seconds > 0
  && Number.isFinite(new Date(Date.now() + seconds * 1000).getTime());

export function formatRunInterval(seconds: number): string {
  const unit = unitFor(seconds);
  const quantity = seconds / units[unit];
  return `${quantity} ${quantity === 1 ? unit.slice(0, -1) : unit}`;
}

/** Keep exact seconds on the wire, including values not divisible by a larger unit. */
export function createRunInterval(seconds = 3600) {
  const [quantity, setQuantity] = createSignal(seconds / units[unitFor(seconds)]);
  const [unit, setUnit] = createSignal<Unit>(unitFor(seconds));
  const setSeconds = (value: number) => {
    const next = unitFor(value);
    setUnit(next); setQuantity(value / units[next]);
  };
  const value = () => quantity() * units[unit()];
  return { quantity, setQuantity, unit, setUnit, seconds: value, setSeconds,
    valid: () => Number.isSafeInteger(quantity()) && quantity() > 0 && validRunSeconds(value()) };
}
export const runSettingsSaved = 'Run settings saved. Installation is disabled; Activate in Administration when ready.';
export const runSettingsHelp = 'Saving run settings disables this installation. It does not start a run and stops future automatic observations. Activate in Administration to use the saved settings.';

export const RunIntervalField: Component<{ interval: ReturnType<typeof createRunInterval>; disabled?: boolean;
  label?: string; defaultSeconds?: number; description?: string; onChange?: (seconds: number) => void }> = props => {
  const id = createUniqueId();
  let input: HTMLInputElement | undefined;
  createEffect(() => props.interval.valid(), valid => input?.setCustomValidity(valid ? ''
    : 'Enter a valid interval: positive whole seconds within the supported range.'));
  const label = () => props.label ?? 'Repeat interval';
  const reset = () => {
    const seconds = props.defaultSeconds ?? 3600;
    props.interval.setSeconds(seconds);
    props.onChange?.(seconds);
  };
  const defaultLabel = () => formatRunInterval(props.defaultSeconds ?? 3600);
  const description = () => `${id}-help${!props.interval.valid() ? ` ${id}-error` : ''}`;
  return <div class="operator-run-interval">
    <div class="operator-interval">
      <label class="admin-form-field">{label()}<input ref={input} type="number" min="1" step="1" required
        value={Number.isFinite(props.interval.quantity()) ? props.interval.quantity() : ''}
        aria-invalid={!props.interval.valid() ? 'true' : 'false'} aria-describedby={description()}
        disabled={props.disabled} onInput={event => {
          const quantity = props.interval.setQuantity(event.currentTarget.valueAsNumber);
          props.onChange?.(quantity * units[props.interval.unit()]);
        }} /></label>
      <label class="admin-form-field">Interval unit<select value={props.interval.unit()} disabled={props.disabled} aria-describedby={description()}
        onChange={event => {
          const unit = props.interval.setUnit(event.currentTarget.value as Unit);
          props.onChange?.(props.interval.quantity() * units[unit]);
        }}>
        <For each={Object.keys(units) as Unit[]}>{unit => <option value={unit}>{unit}</option>}</For>
      </select></label>
    </div>
    <button type="button" class="admin-secondary-button" disabled={props.disabled}
      aria-label={`Reset ${label()} to default`} aria-describedby={`${id}-help`} onClick={reset}>Reset interval</button>
    <small id={`${id}-help`}>Default: {defaultLabel()}. {props.description ?? 'Turning automatic runs off retains the interval and leaves manual runs available.'}</small>
    <Show when={!props.interval.valid()}><p id={`${id}-error`} role="alert">Enter a valid interval: positive whole seconds within the supported range.</p></Show>
  </div>;
};
