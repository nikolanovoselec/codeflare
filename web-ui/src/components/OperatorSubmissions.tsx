import { Show, createSignal, createUniqueId, onCleanup, type Component } from 'solid-js';
import { mdiArrowRight, mdiCheck, mdiCheckCircleOutline, mdiChevronLeft, mdiSendOutline } from '@mdi/js';
import { OperatorMark } from './OperatorCardTitle';
import { getSubmissionReview, reviewSubmission, type ManagementChoices, type SubmissionReview, type SubmissionSummary } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';
import OperatorPublication, { SubmittedPackageFacts, type AudiencePicker } from './OperatorPublication';
import OperatorSubmissionQueue from './OperatorSubmissionQueue';
import '../styles/operator-submissions.css';

const OperatorSubmissions: Component<{
  Picker: AudiencePicker; choices?: ManagementChoices; choicesError: boolean; retryChoices: () => void;
  busy: boolean; setBusy: (busy: boolean) => void; dirty: (value: boolean) => void;
}> = props => {
  const [selected, setSelected] = createSignal<SubmissionSummary | null>(null);
  const [revision, setRevision] = createSignal(0);
  const [published, setPublished] = createSignal<string | null>(null);
  const [requesting, setRequesting] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  let back: HTMLButtonElement | undefined;
  let refresh: HTMLButtonElement | undefined;
  const [target, setTarget] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [uncertain, setUncertain] = createSignal(false);
  const { data: current, loading, failed, refetch } = createRequest(selected, getSubmissionReview, () => { setUncertain(false); setRequesting(false); });
  const locked = () => props.busy || loading() || uncertain();
  const select = (item: SubmissionSummary, button: HTMLButtonElement, live: string | null) => {
    if (props.busy || uncertain() || requesting()) return;
    trigger = button; setSelected(item); setPublished(live); setNotice('');
    queueMicrotask(() => back?.focus());
  };
  const close = () => {
    if (props.busy) return;
    setSelected(null); setUncertain(false); setRequesting(false); setNotice('');
    queueMicrotask(() => (trigger?.isConnected ? trigger : refresh)?.focus());
  };
  const perform = async (id: string, action: () => Promise<unknown>, message: string) => {
    if (locked()) return;
    setTarget(id); props.setBusy(true); setNotice('');
    try {
      await action();
      setRevision(value => value + 1);
      const refreshed = await refetch();
      if (refreshed) setNotice(refreshed.catalogRemoved && refreshed.status === 'approved' ? 'Version approved. The listing remains removed.' : message);
    } catch { setUncertain(true); }
    finally { props.setBusy(false); }
  };
  const decide = (item: SubmissionReview, feedback?: string) => {
    const { id, revision, controlsRevision, bundleDigest, manifestDigest } = item;
    if (item.status !== 'pending' || (feedback === undefined ? !item.valid : !feedback.trim())) return;
    void perform(id, async () => {
      const response = await reviewSubmission(id, { revision, controlsRevision, bundleDigest, manifestDigest,
        ...(feedback === undefined ? { decision: 'approve' as const } : { decision: 'changes' as const, feedback: feedback.trim() }) });
      if (response.revision !== revision + 1) throw new Error('Review not confirmed');
    }, feedback === undefined ? 'Version approved. Choose an audience separately to publish it.' : 'Changes requested. The creator can read your feedback.');
  };
  return <section class="operator-submissions" aria-label="Submissions">
    <div class="operator-section-heading"><h2>Submissions</h2>
      <button ref={refresh} type="button" class="admin-secondary-button" disabled={props.busy || loading() || requesting() && !uncertain()} onClick={() => {
        setNotice(''); setPublished(null); setRequesting(false); setRevision(value => value + 1); if (selected()) void refetch();
      }}>Refresh submissions</button>
    </div>
    <div class="operator-review-workspace" data-selected={selected() ? 'true' : 'false'}>
      <OperatorSubmissionQueue revision={revision()} selectedId={selected()?.operatorId} select={select} locked={props.busy || uncertain() || requesting()} />
      <Show when={selected()}><div class="operator-version-detail">
        <button ref={back} type="button" class="admin-secondary-button" disabled={props.busy || requesting() && !uncertain()} onClick={close}>
          <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />Back to submissions</button>
        <Show when={loading()}><p role="status" class="operator-activity-state">Checking the selected version…</p></Show>
        <Show when={failed()}><p role="alert" class="operator-activity-state">Version unavailable. Refresh submissions to try again.</p></Show>
        <Show when={props.choicesError && current()?.status === 'approved' && current()?.valid && !current()?.catalogRemoved}>
          <div class="operator-message" role="alert"><p>Audience choices are unavailable.</p>
            <button type="button" class="admin-secondary-button" disabled={props.busy} onClick={() => void props.retryChoices()}>Retry choices</button>
          </div>
        </Show>
        <Show when={current()} keyed>{item => {
          const [feedback, setFeedback] = createSignal('');
          onCleanup(() => props.dirty(false));
          const help = createUniqueId();
          let field: HTMLTextAreaElement | undefined;
          let request: HTMLButtonElement | undefined;
          const showFeedback = (value: boolean) => {
            if (locked()) return;
            setFeedback(''); props.dirty(false); setRequesting(value);
            queueMicrotask(() => (value ? field : request)?.focus());
          };
          const detail = { operator: { id: item.operatorId, revision: item.operatorRevision, name: item.name, repositoryUrl: item.repositoryUrl ?? '' },
            releases: [item], catalog: { controlsRevision: item.controlsRevision, publications: item.publication ? [item.publication] : [] } };
          return <article class="admin-panel operator-panel operator-publication" aria-label={`Review ${item.name} ${item.version}`}>
            <header class="operator-publication-version"><OperatorMark kind={item.source === 'local-build' ? 'local' : 'dispatcher'} />
              <div><h3>{item.name} <span>{item.version}</span></h3><small>SHA-256 · {item.bundleDigest.slice(0, 8)}…{item.bundleDigest.slice(-8)}</small></div>
              <span class={item.status !== 'approved' ? 'is-pending' : undefined}>{item.status === 'pending' ? 'In review' : item.status === 'changes' ? 'Changes requested' : 'Approved'}</span>
            </header>
            <Show when={!requesting()}>
            <h4>{item.catalogUpdate ? 'Administrator Catalog update' : selected()?.update ? 'New in this version' : 'Release review'}</h4>
            <Show when={item.status === 'pending' && published()}>{live =>
              <div class="operator-version-comparison" role="group" aria-label="Version comparison">
                <div><small>Published</small><strong>{live()}</strong></div>
                <Icon path={mdiArrowRight} size={18} aria-hidden="true" />
                <div><small>Submitted</small><strong>{item.version}</strong></div>
              </div>}
            </Show>
            <SubmittedPackageFacts item={item} changes={item.changes} />
            <Show when={item.valid} fallback={<p role="alert">Package or capability checks failed. This version cannot be published.</p>}>
              <p class="operator-submission-verified"><Icon path={mdiCheckCircleOutline} size={16} aria-hidden="true" />Package and capability checks passed</p>
            </Show>
            <Show when={item.automaticReview}>{trace => <section class="operator-scheduled-review" aria-label="Scheduled review">
              <strong>{trace().decision === 'approve' ? 'Approved by Operator'
                : item.status === 'pending' ? 'Administrator review needed' : 'Flagged by Operator'}</strong>
              <p>{trace().reason}</p>
              <small>Delegated by {trace().manager} · {new Date(trace().at).toLocaleString()}</small>
              <details><summary>Review details</summary>
                <p>Operator: {trace().reviewerId}<br />Release: {trace().reviewerReleaseId}<br />Run: {trace().activityId}</p>
              </details>
            </section>}</Show>
            <Show when={item.feedback}><p>Feedback: {item.feedback}</p></Show>
            </Show>
            <Show when={item.status === 'pending'}>
              <Show when={requesting()} fallback={<>
                <p>Approving {item.version} does not publish it.</p>
                <div class="operator-actions">
                  <button type="button" ref={request} class="admin-secondary-button" disabled={locked()} onClick={() => showFeedback(true)}>Request changes</button>
                  <button type="button" data-tour="operator-approve" class="admin-primary-button" disabled={locked() || !item.valid}
                    onClick={() => decide(item)}><Icon path={mdiCheck} size={16} aria-hidden="true" />Approve {item.version}</button>
                </div>
              </>}>
                <h4>Request changes</h4>
                <label class="admin-form-field">Feedback for the creator<textarea ref={field} rows="5" maxlength="2048" aria-describedby={help} disabled={locked()}
                  value={feedback()} onInput={event => { setFeedback(event.currentTarget.value); props.dirty(!!event.currentTarget.value); }} /></label>
                <p id={help}>Applies only to {item.version}. The creator can see this feedback. Published versions stay available.</p>
                <div class="operator-actions">
                  <button type="button" class="admin-secondary-button" disabled={locked()} onClick={() => showFeedback(false)}>Cancel</button>
                  <button type="button" class="admin-primary-button" disabled={locked() || !feedback().trim()} onClick={() => decide(item, feedback())}>
                    <Icon path={mdiSendOutline} size={16} aria-hidden="true" />Request changes</button>
                </div>
              </Show>
            </Show>
            <Show when={item.status === 'approved' && item.catalogRemoved}>
              <p>This Operator was removed from the Catalog. Choose Catalog → Show removed → Restore listing before publishing.</p>
            </Show>
            <Show when={item.status === 'approved' && !item.catalogRemoved && (item.valid || item.publication)}>
              <OperatorPublication inSubmission Picker={props.Picker} detail={detail} choices={item.valid ? props.choices : undefined}
                locked={locked()} perform={(action, message) => perform(item.id, action, message)} />
            </Show>
            <Show when={target() === item.id}>
              <Show when={props.busy}><p role="status">Saving changes to {item.name} {item.version}…</p></Show>
              <Show when={uncertain()}><p role="alert">Change not confirmed. Refresh submissions before another decision.</p></Show>
              <Show when={notice()}><p class="operator-message" data-state="saved" role="status">{notice()}</p></Show>
            </Show>
          </article>;
        }}</Show>
      </div></Show>
    </div>
  </section>;
};
export default OperatorSubmissions;
