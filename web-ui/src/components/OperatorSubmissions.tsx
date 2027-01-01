import { For, Show, createSignal, type Component } from 'solid-js';
import { mdiCheck, mdiCheckCircleOutline, mdiTagOutline } from '@mdi/js';
import { listSubmissions, reviewSubmission, type ManagementChoices, type SubmissionReview } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';
import OperatorPublication from './OperatorPublication';
import OperatorActivityPages from './OperatorActivityPages';

const OperatorSubmissions: Component<{ choices?: ManagementChoices; busy: boolean; setBusy: (busy: boolean) => void }> = props => {
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [notice, setNotice] = createSignal('');
  const [uncertain, setUncertain] = createSignal(false);
  const { data: page, loading, failed, refetch } = createRequest(() => ({ cursor: cursor() }), value => listSubmissions(value.cursor),
    () => setUncertain(false));
  const locked = () => props.busy || loading() || uncertain();
  const perform = async (action: () => Promise<unknown>, message: string) => {
    if (locked()) return;
    props.setBusy(true); setNotice('');
    try {
      await action();
      if (await refetch()) setNotice(message);
    } catch { setUncertain(true); }
    finally { props.setBusy(false); }
  };
  const decide = (item: SubmissionReview, feedback?: string) => {
    const { id, revision, controlsRevision, bundleDigest, manifestDigest } = item;
    if (item.status !== 'pending' || (feedback === undefined ? !item.valid : !feedback.trim())) return;
    void perform(async () => {
      const response = await reviewSubmission(id, { revision, controlsRevision, bundleDigest, manifestDigest,
        ...(feedback === undefined ? { decision: 'approve' as const } : { decision: 'changes' as const, feedback: feedback.trim() }) });
      if (response.revision !== revision + 1) throw new Error('Review not confirmed');
    }, feedback === undefined ? 'Version approved. Choose an audience separately to publish it.' : 'Changes requested. The creator can read your feedback.');
  };
  return <section class="operator-submissions" aria-label="Submissions">
    <div class="operator-section-heading"><h2>Submissions</h2>
      <button type="button" class="admin-secondary-button" disabled={props.busy || loading()} onClick={() => { setNotice(''); void refetch(); }}>Refresh submissions</button>
    </div>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={uncertain()}><p role="alert">Change not confirmed. Refresh submissions before another decision.</p></Show>
    <Show when={!loading()} fallback={<p role="status">Loading submissions…</p>}>
      <Show when={!failed()} fallback={<p role="alert">Submissions unavailable. Refresh to try again.</p>}>
        <Show when={!page()?.items.length}><p>No submissions on this page.</p></Show>
        <For each={page()?.items}>{item => {
          const [feedback, setFeedback] = createSignal('');
          const detail = { operator: { id: item.operatorId, revision: item.operatorRevision, name: item.name, repositoryUrl: item.repositoryUrl ?? '' },
            releases: [item], catalog: { controlsRevision: item.controlsRevision, publications: item.publication ? [item.publication] : [] } };
          return <article class="admin-panel operator-panel operator-publication" aria-label={`Review ${item.name} ${item.version}`}>
            <div class="operator-publication-version"><Icon path={mdiTagOutline} size={20} aria-hidden="true" />
              <div><strong>{item.name}</strong><small>{item.version} · {item.bundleDigest.slice(0, 8)}…{item.bundleDigest.slice(-8)}</small></div>
              <span class={item.status !== 'approved' ? 'is-pending' : undefined}>{item.status === 'pending' ? 'In review' : item.status === 'changes' ? 'Changes requested' : 'Approved'}</span>
            </div>
            <h3>Release review</h3><p>{item.description}</p>
            <dl class="operator-submission-facts">
              <dt>Origin</dt><dd>{item.repositoryUrl ?? 'Local build · Publisher not verified'}</dd>
              <dt>Capabilities</dt><dd>{item.capabilities.join(', ') || 'None'}</dd>
              <dt>Permissions</dt><dd>{item.permissions.join(' · ') || 'None'}</dd>
              <dt>Destinations</dt><dd>{item.destinations.join(', ') || 'None'}</dd>
              <dt>Setup</dt><dd>{item.setup.length ? `${item.setup.join(', ')} required` : 'None'}</dd>
              <dt>Changes</dt><dd>{item.changes.join(' · ') || 'No changes'}</dd>
            </dl>
            <details><summary>SHA-256 digests</summary><p>Build: <code>{item.bundleDigest}</code></p><p>Manifest: <code>{item.manifestDigest}</code></p></details>
            <Show when={item.valid} fallback={<p role="alert">Package or capability checks failed. This version cannot be published.</p>}>
              <p class="operator-submission-verified"><Icon path={mdiCheckCircleOutline} size={16} aria-hidden="true" />Package and capability checks passed</p>
            </Show>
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
              <OperatorPublication detail={detail} choices={item.valid ? props.choices : undefined} locked={locked()} perform={perform} />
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
