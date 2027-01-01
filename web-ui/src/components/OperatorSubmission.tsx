import { Show, createSignal, onSettled, type Component } from 'solid-js';
import { mdiChevronLeft, mdiLockOutline, mdiSendOutline, mdiTagOutline } from '@mdi/js';
import { getPrivateSubmission, submitPrivateRelease, type InstalledOperator } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';

const OperatorSubmission: Component<{ item: InstalledOperator; pending: (value: boolean) => void; close: (message?: string) => void }> = props => {
  const [description, setDescription] = createSignal('');
  const [pending, setPending] = createSignal(false);
  const [uncertain, setUncertain] = createSignal(false);
  const { data: draft, loading, failed, refetch } = createRequest(() => props.item.id, getPrivateSubmission,
    value => { setDescription(value.description); setUncertain(false); });
  let heading: HTMLHeadingElement | undefined;
  onSettled(() => { heading?.focus(); });
  const editable = () => draft()?.status === 'changes' || draft()?.status === 'draft';
  const disabled = () => pending() || uncertain() || loading() || failed() || !editable() || !draft()?.valid
    || draft()?.revision !== props.item.revision || !description().trim();
  const submit = async () => {
    const value = draft();
    if (!value || disabled()) return;
    const { releaseId, revision, submissionRevision, controlsRevision, bundleDigest, manifestDigest } = value;
    setPending(true); props.pending(true);
    try {
      const saved = await submitPrivateRelease(props.item.id, { releaseId, revision, controlsRevision, submissionRevision,
        bundleDigest, manifestDigest, description: description().trim() });
      if (saved.revision !== submissionRevision + 1) throw new Error('Unconfirmed submission');
      props.close('Submitted for review. Your copy stays private.');
    } catch { setUncertain(true); }
    finally { setPending(false); props.pending(false); }
  };
  return <div class="operator-dropdown-body operator-submission">
    <button type="button" class="operator-back-action" disabled={pending()} onClick={() => props.close()}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>
    <h3 ref={heading} tabindex="-1">Submit to Catalog</h3>
    <Show when={!loading()} fallback={<p role="status">Checking package…</p>}>
      <Show when={!failed() && draft()?.revision === props.item.revision && draft()}
        fallback={<p role="alert">Package unavailable or changed. Return to My Operators and refresh.</p>}>
        {item => <>
          <div class="operator-catalog-title"><Icon path={mdiTagOutline} class="operator-catalog-mark" size={18} aria-hidden="true" />
            <div><strong>{item().name}</strong><p>Private · {item().repositoryUrl ?? 'Local build'}</p>
              <small title={item().bundleDigest}>SHA-256 · {item().bundleDigest.slice(0, 8)}…{item().bundleDigest.slice(-8)}</small></div>
            <span>{item().version}</span></div>
          <Show when={item().feedback}><div class="operator-catalog-note"><div><strong>Changes requested</strong><p>{item().feedback}</p></div></div></Show>
          <label>Description for the Catalog<textarea rows="4" maxlength="4096" required value={description()}
            disabled={!editable() || pending() || uncertain()} onInput={event => setDescription(event.currentTarget.value)} /></label>
          <div class="operator-dropdown-heading"><span>Access</span><strong>{item().permissions.join(' · ') || 'None'}</strong></div>
          <p class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />Only the build and description go to review. Your connections, settings, schedule and run history stay private.</p>
          <Show when={!item().valid}><p role="alert">This package no longer meets the Catalog policy.</p></Show>
          <Show when={uncertain()}><p role="alert">Submission not confirmed. Check its status before trying again.</p></Show>
          <div class="operator-dropdown-actions"><small>{item().published ? 'Published' : item().status === 'pending' ? 'In review'
            : item().status === 'approved' ? 'Approved · not published' : 'Not yet published'}</small>
            <Show when={editable() && !uncertain()} fallback={<button type="button" onClick={() => void refetch()}>Refresh status</button>}>
              <button type="button" class="operator-primary-action" disabled={disabled()} onClick={() => void submit()}>
                <Icon path={mdiSendOutline} size={16} aria-hidden="true" />{pending() ? 'Submitting…' : 'Submit for review'}</button>
            </Show>
          </div>
        </>}
      </Show>
    </Show>
  </div>;
};
export default OperatorSubmission;
