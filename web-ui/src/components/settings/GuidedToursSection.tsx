import { Component, createEffect, createSignal, flush, For, Show } from 'solid-js';
import { mdiCompassOutline } from '@mdi/js';
import type { GuidedTours } from '../../lib/guided-tours/controller';
import AdminActionButton from './AdminActionButton';

interface GuidedToursSectionProps {
  tours?: GuidedTours;
  onClose: () => void;
  isActive: boolean;
}

const TourList: Component<{ tours: GuidedTours; onClose: () => void }> = (props) => (
  <Show when={props.tours.items().length} fallback={<span class="type-hint">No tours available.</span>}>
    <ul class="settings-tours-list" aria-label="Available tours">
      <For each={props.tours.items()}>{item => {
        const action = () => item.status === 'Not started' ? 'Start'
          : item.status === 'In progress' ? 'Resume' : 'Replay';
        return (
          <li class="setting-row settings-tour-row">
            <div>
              <span class="type-label">{item.name}</span>
              <span class="type-hint" id={`tour-status-${item.id}`}>{item.status}</span>
              <span class="type-hint" id={`tour-hint-${item.id}`}>{item.hint}</span>
            </div>
            <button type="button" class="settings-action" aria-label={`${action()} ${item.name}`}
              aria-describedby={`tour-status-${item.id} tour-hint-${item.id}`}
              onClick={() => {
                const { tours, onClose } = props;
                // Commit dismissal before handing off to another surface.
                if (item.id !== 'settings') flush(onClose);
                tours.start(item.id);
              }}>
              {action()}
            </button>
          </li>
        );
      }}</For>
    </ul>
  </Show>
);

const GuidedToursSection: Component<GuidedToursSectionProps> = (props) => {
  const [confirming, setConfirming] = createSignal(false);
  let resetButton!: HTMLButtonElement;
  let cancelButton!: HTMLButtonElement;

  createEffect(
    () => props.isActive && props.tours?.ready() && !props.tours.error() ? confirming() : null,
    confirm => {
      if (confirm === null) setConfirming(false);
      else if (confirm) cancelButton.focus();
    },
  );

  const cancelReset = () => {
    setConfirming(false);
    resetButton.focus();
  };

  return (
    <section class="settings-section settings-tours">
      <AdminActionButton icon={mdiCompassOutline} label="Guided Setup" href="/app/onboarding" />
      <Show when={props.tours} keyed>{tours => (
        <Show when={!tours.error()} fallback={
          <div class="setting-row settings-tour-row">
            <span class="settings-error" role="alert">{tours.error()}</span>
            <button type="button" class="settings-action" onClick={() => tours.retry()}>Retry</button>
          </div>
        }>
          <Show when={tours.ready()} fallback={<span class="type-hint" role="status">Loading tours…</span>}>
            <div>
              <button type="button" class="setting-row settings-tours-switch" role="switch"
                aria-checked={tours.automatic() ? 'true' : 'false'} aria-describedby="automatic-tours-hint"
                onClick={() => tours.setAutomatic(!tours.automatic())}>
                <span class="type-label">Automatic tours</span>
                <span class={['toggle', { 'toggle-on': tours.automatic() }]} aria-hidden="true">
                  <span class="toggle-thumb" />
                </span>
              </button>
              <span class="type-hint" id="automatic-tours-hint">
                Start tours when you first open a feature. You can always start one here.
              </span>
            </div>
            <Show when={tours.pending()}>{name => (
              <div class="setting-row settings-tour-row">
                <span class="type-hint" role="status">{name()} is queued for the next time you open it.</span>
                <button type="button" class="settings-action" onClick={() => tours.cancelPending()}>
                  Cancel queued tour
                </button>
              </div>
            )}</Show>
            <TourList tours={tours} onClose={props.onClose} />
            <div onKeyDown={event => {
              if (confirming() && event.key === 'Escape' && !event.isComposing) {
                event.preventDefault();
                cancelReset();
              }
            }}>
              <button type="button" class="settings-action" ref={resetButton} data-tour="reset-tours" aria-expanded={confirming() ? 'true' : 'false'}
                onClick={() => setConfirming(value => !value)}>Reset all tours</button>
              <Show when={confirming()}>
                <p class="type-hint" id="reset-tours-warning">
                  Clear progress and turn automatic tours back on? Guided Setup and dashboard tips won’t change.
                </p>
                <div class="settings-tour-row" role="group" aria-label="Reset all tours">
                  <button type="button" class="settings-action" ref={cancelButton}
                    aria-describedby="reset-tours-warning" onClick={cancelReset}>Cancel</button>
                  <button type="button" class="settings-action settings-action--destructive"
                    aria-describedby="reset-tours-warning" onClick={() => { cancelReset(); tours.reset(); }}>
                    Confirm reset
                  </button>
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      )}</Show>
    </section>
  );
};

export default GuidedToursSection;
