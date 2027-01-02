import { createSignal, createUniqueId } from 'solid-js';
import '../styles/operator-discard.css';

/** Hold only the pending transition, never a copy of the user's draft. */
export function createOperatorDiscard(locked: () => boolean, fallback: () => HTMLElement | undefined) {
  const id = createUniqueId();
  const [reason, setReason] = createSignal('');
  let dialog: HTMLDialogElement | undefined;
  let keep: HTMLButtonElement | undefined;
  let prior: HTMLElement | undefined;
  let proceed: (() => void) | undefined;
  let cancel: (() => void) | undefined;
  const opened = () => !!dialog?.open;
  function ask(message: string, action: () => void, onKeep?: () => void) {
    if (!dialog || dialog.open || locked()) return;
    prior = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    proceed = action;
    cancel = onKeep;
    setReason(message);
    dialog.showModal();
    keep?.focus();
  }
  function finish(discard: boolean) {
    if (!dialog?.open || (discard && locked())) return;
    const action = discard ? proceed : cancel;
    proceed = cancel = undefined;
    dialog.close();
    if (!discard) (prior?.isConnected && prior !== document.body ? prior : fallback())?.focus();
    prior = undefined;
    action?.();
  }
  const keepEditing = () => finish(false);
  const Dialog = () => <dialog ref={dialog} class="operator-discard" role="alertdialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-reason`}
    onCancel={event => { event.preventDefault(); keepEditing(); }}>
    <h3 id={`${id}-title`}>Discard your changes?</h3>
    <p id={`${id}-reason`}>{reason()}</p>
    <div class="operator-dropdown-actions">
      <button ref={keep} type="button" class="operator-primary-action admin-primary-button" onClick={keepEditing}>Keep editing</button>
      <button type="button" class="admin-secondary-button" disabled={locked()} onClick={() => finish(true)}>Discard edits</button>
    </div>
  </dialog>;
  return { ask, opened, keepEditing, Dialog };
}
