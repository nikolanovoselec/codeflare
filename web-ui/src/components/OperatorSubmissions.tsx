import { For, Show, createSignal, type Component } from 'solid-js';
import { mdiCheck, mdiCheckCircleOutline, mdiTagOutline } from '@mdi/js';
import { listSubmissions, reviewSubmission, type ManagementChoices, type SubmissionReview } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';
import OperatorPublication, { SubmittedPackageFacts, type AudiencePicker } from './OperatorPublication';
import OperatorActivityPages from './OperatorActivityPages';

const OperatorSubmissions: Component<{
  Picker: AudiencePicker; choices?: ManagementChoices; choicesError: boolean; retryChoices: () => void;
  busy: boolean; setBusy: (busy: boolean) => void;
}> = props => {
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [target, setTarget] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [uncertain, setUncertain] = createSignal(false);
  const { data: page, loading, failed, refetch } = createRequest(() => ({ cursor: cursor() }), value => listSubmissions(value.cursor),
    () => setUncertain(false));
  const locked = () => props.busy || loading() || uncertain();
  const perform = async (id: string, action: () => Promise<unknown>, message: string) => {
    if (locked()) return;
    setTarget(id); props.setBusy(true); setNotice('');
    try {
      await action();
      if (await refetch()) setNotice(message);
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
      <button type="button" class="admin-secondary-button" disabled={props.busy || loading()} onClick={() => { setNotice(''); void refetch(); }}>Refresh submissions</button>
    </div>
    <Show when={notice() && !page()?.items.some(item => item.id === target())}><p role="status">{notice()}</p></Show>
    <Show when={!loading()} fallback={<p class="operator-activity-state" role="status">Loading submissions…</p>}>
      <Show when={!failed()} fallback={<p class="operator-activity-state" role="alert">Submissions unavailable. Refresh to try again.</p>}>
        <Show when={!page()?.items.length}><p class="operator-activity-state" role="status">No submissions on this page.</p></Show>
        <Show when={props.choicesError && page()?.items.some(item => item.status === 'approved' && item.valid)}>
          <div class="operator-message" role="alert"><p>Audience choices are unavailable.</p>
            <button type="button" class="admin-secondary-button" disabled={props.busy} onClick={() => void props.retryChoices()}>Retry choices</button>
          </div>
        </Show>
        <For each={page()?.items}>{item => {
          const [feedback, setFeedback] = createSignal('');
          const detail = { operator: { id: item.operatorId, revision: item.operatorRevision, name: item.name, repositoryUrl: item.repositoryUrl ?? '' },
            releases: [item], catalog: { controlsRevision: item.controlsRevision, publications: item.publication ? [item.publication] : [] } };
          return <article class="admin-panel operator-panel operator-publication" aria-label={`Review ${item.name} ${item.version}`}>
            <header class="operator-publication-version"><Icon path={mdiTagOutline} size={20} aria-hidden="true" />
              <div><h3>{item.name} <span>{item.version}</span></h3><small>SHA-256 · {item.bundleDigest.slice(0, 8)}…{item.bundleDigest.slice(-8)}</small></div>
              <span class={item.status !== 'approved' ? 'is-pending' : undefined}>{item.status === 'pending' ? 'In review' : item.status === 'changes' ? 'Changes requested' : 'Approved'}</span>
            </header>
            <h4>{item.catalogUpdate ? 'Administrator Catalog update' : 'Release review'}</h4><SubmittedPackageFacts item={item} changes={item.changes} />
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
            <Show when={item.status === 'pending'}>
              <label class="admin-form-field">Feedback for changes<textarea rows="2" maxlength="2048" disabled={locked()}
                value={feedback()} onInput={event => setFeedback(event.currentTarget.value)} /></label>
              <p>Approving this version does not publish it.</p>
              <div class="operator-actions"><button type="button" class="admin-secondary-button" disabled={locked() || !feedback().trim()}
                onClick={() => decide(item, feedback())}>Request changes</button>
                <button type="button" class="admin-primary-button" disabled={locked() || !item.valid || !!feedback().trim()}
                  onClick={() => decide(item)}><Icon path={mdiCheck} size={16} aria-hidden="true" />Approve {item.version}</button></div>
            </Show>
            <Show when={item.status === 'approved' && (item.valid || item.publication)}>
              <OperatorPublication inSubmission Picker={props.Picker} detail={detail} choices={item.valid ? props.choices : undefined}
                locked={locked()} perform={(action, message) => perform(item.id, action, message)} />
            </Show>
            <Show when={target() === item.id}>
              <Show when={props.busy}><p role="status">Saving changes to {item.name} {item.version}…</p></Show>
              <Show when={uncertain()}><p role="alert">Change not confirmed. Refresh submissions before another decision.</p></Show>
              <Show when={notice()}><p class="operator-message" data-state="saved" role="status">{notice()}</p></Show>
            </Show>
          </article>;
        }}</For>
        <Show when={!locked()}><OperatorActivityPages label="Submission pages" hasNewer={previous().length > 0} hasNext={!!page()?.cursor}
          onNewer={() => { setNotice(''); setCursor(previous()[previous().length - 1] ?? null); setPrevious(values => values.slice(0, -1)); }}
          onNext={() => { setNotice(''); setPrevious(values => [...values, cursor()]); setCursor(page()!.cursor); }} /></Show>
      </Show>
    </Show>
  </section>;
};
export default OperatorSubmissions;
