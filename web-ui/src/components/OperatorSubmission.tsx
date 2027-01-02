import { Show, createSignal, createUniqueId, onSettled, type Component } from 'solid-js';
import { mdiChevronLeft, mdiLockOutline, mdiSendOutline } from '@mdi/js';
import { OperatorMark } from './OperatorCardTitle';
import { checkGithubSubmission, getPrivateSubmission, submitGithubSubmission, submitPrivateRelease, type InstalledOperator } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import { failure } from '../lib/operator-presentation';
import Icon from './Icon';

type Draft = Awaited<ReturnType<typeof getPrivateSubmission>>;
type Candidate = NonNullable<Awaited<ReturnType<typeof checkGithubSubmission>>['candidate']>;
const pin = ({ releaseId, revision, submissionRevision, controlsRevision }: Draft) => ({ releaseId, revision, submissionRevision, controlsRevision });

const OperatorSubmission: Component<{ item: InstalledOperator; pending: (value: boolean) => void; close: (message?: string) => void }> = props => {
  const feedback = createUniqueId();
  const disclosure = createUniqueId();
  const [description, setDescription] = createSignal('');
  const [operation, setOperation] = createSignal<'checking' | 'submitting'>();
  const pending = () => !!operation();
  const [uncertain, setUncertain] = createSignal(false);
  const [preview, setPreview] = createSignal<Candidate>();
  const [checkError, setCheckError] = createSignal('');
  const [upToDate, setUpToDate] = createSignal(false);
  let previousDescription = '';
  const { data: draft, loading, failed, refetch } = createRequest(() => props.item.id, getPrivateSubmission,
    value => {
      setDescription(value.description); setUncertain(false); setPreview(undefined); setCheckError(''); setUpToDate(false);
    });
  let heading: HTMLHeadingElement | undefined;
  onSettled(() => { heading?.focus(); });
  const editable = () => !!preview() || draft()?.status === 'changes' || draft()?.status === 'draft';
  const disabled = () => pending() || uncertain() || loading() || failed() || !editable() || (!preview() && !draft()?.valid)
    || draft()?.revision !== props.item.revision || !description().trim();
  const check = async () => {
    const value = draft();
    if (!value || pending() || uncertain() || preview()) return;
    setOperation('checking'); props.pending(true); setCheckError(''); setUpToDate(false);
    try {
      const { candidate } = await checkGithubSubmission(props.item.id, pin(value));
      if (!candidate) { setUpToDate(true); return; }
      previousDescription = description();
      setPreview(candidate); setDescription(candidate.description);
      heading?.focus();
    } catch (error) { setCheckError(failure(error, true)); }
    finally { setOperation(undefined); props.pending(false); }
  };
  const submit = async () => {
    const value = draft(), candidate = preview();
    if (!value || disabled()) return;
    const command = { ...pin(value), description: description().trim() };
    setOperation('submitting'); props.pending(true);
    try {
      const saved = candidate
        ? await submitGithubSubmission(props.item.id, { ...command, fingerprint: candidate.fingerprint })
        : await submitPrivateRelease(props.item.id, { ...command, bundleDigest: value.bundleDigest, manifestDigest: value.manifestDigest });
      if (saved.revision !== (candidate ? 1 : value.submissionRevision + 1)) throw new Error('Unconfirmed submission');
      props.close('Submitted for review. Your copy stays private.');
    } catch { setUncertain(true); }
    finally { setOperation(undefined); props.pending(false); }
  };
  return <div class="operator-dropdown-body operator-submission">
    <button type="button" class="operator-back-action" disabled={pending()} onClick={() => props.close()}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>
    <h3 ref={heading} tabindex="-1">{preview() ? 'Review new release' : editable() ? 'Submit to Catalog' : 'Catalog status'}</h3>
    <Show when={!loading()} fallback={<p role="status">Checking package…</p>}>
      <Show when={!failed() && draft()?.revision === props.item.revision && draft()}
        fallback={<p role="alert">Package unavailable or changed. Return to My Operators and refresh.</p>}>
        {item => {
          const displayed = () => preview() ?? item();
          return <>
            <div class="operator-entry-card">
              <div class="operator-catalog-title"><OperatorMark kind={displayed().repositoryUrl ? 'dispatcher' : 'local'} />
                <div><strong>{displayed().name}</strong><p>Private · {displayed().repositoryUrl ?? 'Local build'}</p>
                  <small title={displayed().bundleDigest}>SHA-256 · {displayed().bundleDigest.slice(0, 8)}…{displayed().bundleDigest.slice(-8)}</small></div>
                <span>{displayed().version}</span></div>
              <Show when={preview() || props.item.version !== item().version && item().source === 'github-release'}>
                <p role="status">Your private copy stays on {props.item.version}.</p>
              </Show>
              <Show when={!preview() && item().feedback}><div id={feedback} class="operator-catalog-note"><div><strong>Changes requested</strong><p>{item().feedback}</p></div></div></Show>
              <label>Description for the Catalog<textarea rows="4" maxlength="4096" required value={description()}
                aria-describedby={!preview() && item().feedback ? feedback : undefined}
                disabled={!editable() || pending() || uncertain()} onInput={event => setDescription(event.currentTarget.value)} /></label>
              <div class="operator-dropdown-heading"><span>Access</span><strong>{displayed().permissions.join(' · ') || 'None'}</strong></div>
              <Show when={preview()}>{candidate => <>
                <div class="operator-dropdown-heading"><span>Destinations</span><strong>{candidate().destinations.join(' · ') || 'None'}</strong></div>
                <div class="operator-dropdown-heading"><span>Setup</span><strong>{candidate().setup.join(' · ') || 'None'}</strong></div>
              </>}</Show>
            </div>
            <p id={disclosure} class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />Only the build and description go to review. Your connections, settings, schedule and run history stay private.</p>
            <Show when={!preview() && !item().valid}><p role="alert">This package no longer meets the Catalog policy.</p></Show>
            <Show when={uncertain()}><p role="alert">Submission not confirmed. Check its status before trying again.</p></Show>
            <Show when={!preview() && !uncertain() && item().source === 'github-release' && (item().status === 'approved' || item().status === 'changes')}>
              <button type="button" disabled={pending()} onClick={() => void check()}>Check for a newer release</button>
              <Show when={operation() === 'checking'}><p role="status">Verifying GitHub release…</p></Show>
              <Show when={upToDate()}><p role="status">This is the newest release.</p></Show>
              <Show when={checkError()}><p role="alert">{checkError()}</p></Show>
            </Show>
            <div class="operator-dropdown-actions">
              <Show when={!preview()} fallback={<Show when={!uncertain()}><button type="button" disabled={pending()}
                onClick={() => { setPreview(undefined); setDescription(previousDescription); heading?.focus(); }}>Cancel</button></Show>}>
                <small>{item().published ? 'Published' : item().status === 'pending' ? 'In review'
                  : item().status === 'approved' ? 'Approved · not published' : 'Not yet published'}</small>
              </Show>
              <Show when={editable() && !uncertain()} fallback={<button type="button" disabled={pending()} onClick={() => void refetch()}>Refresh status</button>}>
                <button type="button" class="operator-primary-action" aria-describedby={disclosure} disabled={disabled()} onClick={() => void submit()}>
                  <Icon path={mdiSendOutline} size={16} aria-hidden="true" />{operation() === 'submitting' ? 'Submitting…' : 'Submit for review'}</button>
              </Show>
            </div>
          </>;
        }}
      </Show>
    </Show>
  </div>;
};
export default OperatorSubmission;
