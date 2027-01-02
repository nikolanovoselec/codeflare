import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, onSettled, type Component } from 'solid-js';
import { mdiChevronLeft, mdiChevronRight, mdiPlay, mdiRefresh, mdiStopCircleOutline } from '@mdi/js';
import Icon from './Icon';
import OperatorImpact from './OperatorImpact';
import { MarkRunsRead, type createOperatorNotifications } from './OperatorNotifications';
import { OperatorMark } from './OperatorCardTitle';
import OperatorActivityResult from './OperatorActivityResult';
import { cleanupLabel, runOutcome } from '../lib/operator-outcome';
import * as api from '../api/operator-management';
import { formatOperatorTimestamp } from '../lib/operator-time';
import { piAuthFailureTitle, piLoginRecoveryCopy, type OperatorActivitySummary, type OperatorActivityDetail } from '../api/operator-activities';
import { ApiError } from '../api/fetch-helper';
import OperatorActivityDiagnostics from './OperatorActivityDiagnostics';
import OperatorInvocationFields, { invocationReview } from './OperatorInvocationFields';

const working = new Set(['queued', 'running', 'waiting', 'cancel-requested', 'unknown']);
const nativeSelection = (selection: OperatorActivityDetail['inferenceSelection']) => selection?.source === 'pi-native' ? selection : undefined;
function nativeReasoningLabel(selection: NonNullable<ReturnType<typeof nativeSelection>>): string {
  const level = selection.reasoningLevel;
  if (level === null) return 'Provider default';
  const origin = selection.reasoningSource === 'installation' ? 'installation override'
    : selection.reasoningSource === 'default' ? 'Medium default'
      : selection.reasoningSource ? 'inherited Pi default' : 'reasoning origin unavailable';
  return `${level.charAt(0).toUpperCase() + level.slice(1)} (${origin})`;
}
function message(error: unknown) {
  if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return 'Access denied. Invocation requires its own grant; management is not invocation.';
  if (error instanceof ApiError && error.status === 409) return 'Activity or installation state changed. Refresh and review before acting again.';
  if (error instanceof ApiError && error.status === 400) return 'Invalid invocation. Check the approved operator input contract.';
  return 'Activity state could not be confirmed. Refresh before another action; uncertain work must not be blindly repeated.';
}
const RunData: Component<{ label: string; value: unknown }> = props => {
  const [expanded, setExpanded] = createSignal(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}><summary>{props.label}</summary>
    <Show when={expanded()}><pre class="operator-result">{JSON.stringify(props.value, null, 2)}</pre></Show>
  </details>;
};

const RunHeader: Component<{ run: OperatorActivitySummary; id?: string }> = props => {
  const run = () => props.run;
  return <header class="operator-card-title">
    <OperatorMark kind="run" />
    <div id={props.id}>
      <h3>{run().operatorName || run().operatorId}</h3>
      <small>{[run().context || run().source, run().version].filter(Boolean).join(' · ') || run().activityId}</small>
    </div>
    <span class="operator-run-status" data-status={runOutcome(run())}>{runOutcome(run())}</span>
  </header>;
};

/** Reads never drive or renew activity authority. No background mutation or automatic retry. */
const OperatorManagementActivity: Component<{ installationId?: string; onBackToCatalog: (event: MouseEvent) => void;
  notifications?: ReturnType<typeof createOperatorNotifications> }> = props => {
  const [items, setItems] = createSignal<OperatorActivitySummary[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [uncertain, setUncertain] = createSignal(false);
  const [unresolvedStartId, setUnresolvedStartId] = createSignal('');
  const [invocation, setInvocation] = createSignal<Record<string, unknown>>({});
  const [preview, setPreview] = createSignal<Awaited<ReturnType<typeof api.getInstallationActivityPreview>>>();
  const review = createMemo(() => invocationReview(preview()));
  const [previewLoading, setPreviewLoading] = createSignal(false);
  const [previewError, setPreviewError] = createSignal(false);
  const [preparedId, setPreparedId] = createSignal('');
  const [selected, setSelected] = createSignal('');
  const [detail, setDetail] = createSignal<Awaited<ReturnType<typeof api.getOwnedActivity>>>();
  const [detailLoading, setDetailLoading] = createSignal(false);
  let active = true;
  let detailSequence = 0;
  let heading: HTMLHeadingElement | undefined;
  let activityList: HTMLUListElement | undefined;
  let refreshButton: HTMLButtonElement | undefined;
  function backToRuns() {
    const id = selected();
    ++detailSequence;
    setDetail(undefined); setSelected(''); setDetailLoading(false);
    queueMicrotask(() => (activityList?.querySelector<HTMLButtonElement>(`[data-view="${id}"]`) ?? refreshButton)?.focus());
  }
  onCleanup(() => { active = false; });
  createEffect(() => props.installationId, id => {
    setPreview(undefined); setPreviewError(false); setInvocation({});
    if (!id) return;
    let current = true;
    setPreviewLoading(true);
    void api.getInstallationActivityPreview(id).then(value => { if (current) setPreview(value); })
      .catch(() => { if (current) setPreviewError(true); })
      .finally(() => { if (current) setPreviewLoading(false); });
    return () => { current = false; };
  });
  async function refresh() {
    setLoading(true); setError('');
    try { const result = await api.getOwnedActivities(); if (active) {
      setItems(result.items);
      if (!unresolvedStartId()) setUncertain(false);
    } }
    catch (cause) { if (active) { setError(message(cause)); setItems([]); } }
    finally { if (active) setLoading(false); }
  }
  async function read(id: string, focus = false) {
    const sequence = ++detailSequence;
    setSelected(id); setDetail(undefined); setDetailLoading(true); setError('');
    try { const value = await api.getOwnedActivity(id); if (active && sequence === detailSequence) {
      if (value.activityId !== id) throw new Error('Unconfirmed activity');
      setDetail(value);
      if (focus) queueMicrotask(() => { if (sequence === detailSequence) heading?.focus(); });
      if (unresolvedStartId() === id && value.executionStatus !== 'unknown') {
        setUnresolvedStartId(''); setUncertain(false);
      }
    } }
    catch (cause) { if (active && sequence === detailSequence) setError(message(cause)); }
    finally { if (active && sequence === detailSequence) setDetailLoading(false); }
  }
  onSettled(() => { void refresh(); });
  async function perform(action: () => Promise<unknown>, success: string, onUncertain?: () => void) {
    if (busy() || uncertain()) return;
    setBusy(true); setError(''); setNotice('');
    try { await action(); if (active) { setNotice(success); await refresh(); if (selected()) await read(selected()); } }
    catch (cause) { if (active) { setError(message(cause)); setUncertain(true); onUncertain?.(); } }
    finally { if (active) setBusy(false); }
  }
  function invoke() {
    const reviewed = preview();
    if (!reviewed || !review() || previewLoading()) return;
    let attemptedStartId = '';
    void perform(async () => {
      const prepared = await api.prepareInstallationActivity(props.installationId!, invocation(), reviewed.revision);
      if (!active) return;
      attemptedStartId = prepared.activityId;
      setPreparedId(attemptedStartId);
      await api.startInstallationActivity(attemptedStartId, prepared.startCapability);
      // The single-use start capability is neither rendered nor retained.
      if (active) setSelected(prepared.activityId);
    }, 'Activity start accepted. Observe execution and cleanup separately.',
    () => { if (attemptedStartId) {
      setUnresolvedStartId(attemptedStartId);
      setError('Activity start state could not be confirmed. Inspect the prepared activity before preparing more work.');
    } });
  }
  const listUnavailable = () => !!error() && !items().length && !props.installationId && !uncertain();
  return <>
    <Show when={error() && !listUnavailable()}><div class="operator-message" role="alert"><p>{error()}</p><button class="admin-secondary-button" disabled={busy() || loading()} onClick={() => void refresh()}>Refresh activity state</button></div></Show>
    <Show when={notice()}><p class="operator-message" role="status">{notice()}</p></Show>
    <Show when={props.installationId}>
      <section class="admin-panel operator-panel" aria-label="Prepare run">
        <Show when={previewLoading()}><p role="status">Checking your invocation access and installed package…</p></Show>
        <Show when={previewError()}><p role="alert">The installation is unavailable or you cannot invoke it. Return to Operators and review your access.</p></Show>
        <Show when={!previewLoading() && preview()}>{value => <Show when={value().application?.controlVersion === 1}
          fallback={<p>This installed version does not expose the application control contract. Install a compatible release before starting {value().name}.</p>}>
          <Show when={review()} fallback={<p role="alert">Saved repository unavailable. Review the installation settings.</p>}>
            <div class="operator-identity"><h2>Run {value().name}</h2><small>{value().version}</small></div>
            <p>{value().description}</p>
            <p>Uses the saved configuration, your invocation grant and the input below. Nothing runs until you start it.</p>
            <form onSubmit={event => { event.preventDefault(); if (event.currentTarget.checkValidity()) invoke(); }}><fieldset disabled={busy() || uncertain()}>
              <div class="admin-form-grid">
                <OperatorInvocationFields review={review()!} value={invocation()} onChange={setInvocation} />
              </div>
              <div class="operator-actions"><button type="submit" class="admin-primary-button">Start run</button><a href="/operators" onClick={props.onBackToCatalog}>Back to operators</a></div></fieldset></form>
          </Show>
        </Show>}</Show>
        <Show when={preparedId()}><p>Prepared activity: <button class="admin-secondary-button" disabled={busy()} onClick={() => void read(preparedId(), true)}>{preparedId()}</button>. If submission was interrupted, inspect its state before preparing more work.</p></Show>
      </section>
    </Show>
    <Show when={detailLoading()}><p class="admin-status-text" role="status">Loading activity detail…</p></Show>
    <Show when={detail()} keyed>{run => <section class="admin-panel operator-panel operator-owned-detail" aria-label="Activity detail">
      <button type="button" class="admin-secondary-button" disabled={busy()} onClick={backToRuns}>
        <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />Back to My activity</button>
      <h2 tabindex="-1" ref={heading}>Activity detail</h2>
      <div class="operator-card">
        <RunHeader run={run} />
        <Show when={run.executionStatus === 'waiting'}>
          <div class="operator-run-notice"><strong>Ready to continue</strong><p>Continuing uses your current permissions.</p></div>
        </Show>
        <Show when={run.progress}><p>{run.progress}</p></Show>
        <p>Execution: {run.executionStatus} · Cleanup: {cleanupLabel(run)}</p>
        <small>Activity ID: {run.activityId}</small>
        <Show when={nativeSelection(run.inferenceSelection)}>{selection => <p>Inference: Pi built-in providers · {selection().provider} / {selection().model} · {nativeReasoningLabel(selection())}</p>}</Show>
        <Show when={run.authFailure}>{failure => <div role="alert"><p>{piAuthFailureTitle(failure())}</p><p>{piLoginRecoveryCopy}</p></div>}</Show>
        <Show when={run.checkpoint != null}><RunData label="Progress" value={run.checkpoint} /></Show>
        <Show when={run.result != null} fallback={<p>No result available.</p>}>
          <h3>Result</h3>
          <Show when={typeof run.result === 'object' && run.result && 'outcome' in run.result && typeof run.result.outcome === 'string' && run.result.outcome}
            fallback={<OperatorActivityResult result={run.result} />}>{outcome => <p>{outcome()}</p>}</Show>
          <RunData label="Result data" value={run.result} />
        </Show>
        <Show when={run.sessionId}><a data-tour="operator-owned-session" href={`/app?session=${encodeURIComponent(run.sessionId!)}`}>Open owned session</a></Show>
      </div>
      <OperatorActivityDiagnostics activityId={run.activityId} run={run} />
    </section>}</Show>
    <section class="admin-panel operator-panel" aria-label="My activity"><div class="operator-section-heading"><h2>My activity</h2>
      <Show when={props.notifications}>{notices => <MarkRunsRead notifications={notices()} disabled={busy()}
        returnFocus={() => refreshButton?.focus()} />}</Show>
      <button type="button" ref={refreshButton} class="admin-secondary-button" disabled={busy() || loading()} onClick={() => void refresh()}>
        <Icon path={mdiRefresh} size={17} aria-hidden="true" />Refresh activities</button></div>
      <p>Only your runs are shown. Refreshing does not renew access or continue a run.</p>
      <Show when={listUnavailable()}><p class="operator-activity-state" role="alert">{error()}</p></Show>
      <Show when={loading()}><p class="operator-activity-state" role="status">Loading owned activities…</p></Show>
      <Show when={!loading() && !error()}><Show when={items().length} fallback={<p class="operator-activity-state" role="status">No owned activity.</p>}>
        <ul ref={activityList} class="operator-card-list operator-owned-activities"><For each={items()}>{item => {
          const id = createUniqueId();
          return <li><article class="operator-card" aria-labelledby={id} aria-current={detail()?.activityId === item.activityId ? 'true' : undefined}>
            <RunHeader run={item} id={id} />
            <Show when={item.progress}><p>{item.progress}</p></Show>
            <OperatorImpact counts={item.resultSummary} />
            <small>Updated {formatOperatorTimestamp(item.updatedAt)}{Date.now() - new Date(item.updatedAt).getTime() > 120000 ? ' · Stale observation — refresh before acting' : ''}</small>
            <Show when={item.authFailure}>{failure => <p class="operator-activity-attention">{piAuthFailureTitle(failure())}</p>}</Show>
            <Show when={item.attention && !item.authFailure}><p class="operator-activity-attention">Needs attention</p></Show>
            <p class="operator-run-state">Execution: {item.executionStatus} · Cleanup: {cleanupLabel(item)} · Collection: {item.collectionStatus}</p>
            <footer class="operator-card-actions">
              <Show when={working.has(item.executionStatus)}>
                <button type="button" class="admin-secondary-button operator-card-remove" disabled={busy() || uncertain() || item.executionStatus === 'cancel-requested'}
                  aria-label={`Cancel ${item.activityId}`} aria-describedby={id} onClick={() => void perform(() => api.cancelOwnedActivity(item.activityId), 'Cancellation requested. Already-admitted effects cannot be undone.')}>
                  <Icon path={mdiStopCircleOutline} size={17} aria-hidden="true" />{item.executionStatus === 'cancel-requested' ? 'Stop requested' : 'Cancel run'}</button>
              </Show>
              <Show when={item.executionStatus === 'waiting'}><button type="button" class="admin-primary-button" disabled={busy() || uncertain()}
                aria-label={`Continue ${item.activityId}`} aria-describedby={id} onClick={() => void perform(() => api.continueOwnedActivity(item.activityId), 'Continuation requested with current authorization.')}>
                <Icon path={mdiPlay} size={17} aria-hidden="true" />Continue</button></Show>
              <button type="button" class="admin-secondary-button operator-card-open" disabled={busy()} data-view={item.activityId} aria-label={`View ${item.activityId}`}
                aria-describedby={id} onClick={() => void read(item.activityId, true)}>
                {item.executionStatus === 'completed' ? 'View result' : working.has(item.executionStatus) ? 'View progress' : 'View details'}
                <Icon path={mdiChevronRight} size={16} aria-hidden="true" /></button>
            </footer>
          </article></li>;
        }}</For></ul>
      </Show></Show>
    </section>
  </>;
};
export default OperatorManagementActivity;
