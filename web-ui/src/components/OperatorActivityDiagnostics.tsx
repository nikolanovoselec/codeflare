import { For, Show, createEffect, createSignal, createUniqueId, onSettled, type Component } from 'solid-js';
import type { OperatorActivitySummary } from '../api/operator-activities';
import { cleanupLabel, runOutcome, transientRunRead } from '../lib/operator-outcome';
import OperatorImpact from './OperatorImpact';
import { ApiError } from '../api/fetch-helper';
import { formatOperatorTimestamp } from '../lib/operator-time';
import { exportOperatorActivityDiagnostics, getOperatorActivityDiagnosticHistory,
  getOperatorActivityDiagnosticRecord, getOperatorActivityDiagnostics } from '../api/operator-activities';
import type { DiagnosticDetail, DiagnosticExport, DiagnosticHistory, DiagnosticRecord, DiagnosticSummary } from '../api/operator-diagnostics-wire';
import OperatorDiagnosticRecord, { childFailureText, DiagnosticRecordMetadata, diagnosticWords, legacyToolFailure,
  sdkServiceCause, sdkServiceNext, SourceReadEvidence, sourceReadCause } from './OperatorDiagnosticRecord';

const reasons: Record<DiagnosticSummary['diagnosis']['code'], string> = {
  none: 'The retained records do not identify a failure.', unclassified: 'The retained records do not classify the failure.',
  'artifact-unavailable': 'The admitted artifact was unavailable.', 'artifact-mismatch': 'The artifact did not match its immutable binding.',
  'admission-denied': 'Activity admission was denied.', 'authority-expired': 'Execution authority expired.',
  'authority-denied': 'The platform rejected a request because it could not confirm the run’s current authorization.', 'stale-drive': 'The request belonged to an earlier execution.',
  'startup-failed': 'The execution runtime could not start.', 'submission-failed': 'The work could not be submitted to the execution runtime.',
  'sse-json-invalid': 'Provider stream JSON parsing failed.', 'provider-failed': 'The model provider failed.',
  'stream-failed': 'The response stream failed.', 'response-unusable': 'The inference response was unusable.',
  'canonical-append-failed': 'The response could not be saved to the execution journal; a durable save was not confirmed.',
  'tool-failed': 'The tool did not return a usable result. Check its failure record and the last confirmed operation.',
  'effect-unknown': 'The destination did not confirm the outcome. Do not replay uncertain work.',
  'journal-unaccounted': 'The final result was received, but protected operations were not fully accounted for. Collection was refused; uncertain work must not be replayed.',
  'settlement-failed': 'The runtime did not finish with a confirmed final result.', 'continuation-not-ready': 'The run was not ready to continue.',
  cancelled: 'Cancellation was observed.', 'deadline-expired': 'The activity deadline expired.',
  'cleanup-failed': 'The execution runtime could not finish cleanup.', 'capacity-exhausted': 'The admitted capacity was exhausted.',
  'tool-json-invalid': 'The tool result was rejected at the JSON handoff to Pi.',
  'model-input-invalid': 'The model input failed validation before dispatch.',
  'profile-unavailable': 'The admitted model settings could not be verified.',
  'journal-read-denied': 'The parent could not return a verified journal entry.',
  'recorder-unavailable': 'The diagnostic recorder is unavailable.',
  'platform-evidence-required': 'Correlated platform evidence is required; the JavaScript cause is not known.',
};
const nextChecks: Record<DiagnosticSummary['diagnosis']['nextCheck'], string> = {
  'inspect-failure': 'Check the failure record in the timeline to see what was recorded.',
  'inspect-sdk-import': 'Check the technical details for records that have not been confirmed as saved by the host.',
  'inspect-provider-login': 'Check the saved provider login or API key in Pi and confirm that it synced to R2.',
  'inspect-platform-events': 'Ask an authorized operator to match the service, revision and request or trace in platform events.',
  'inspect-retention-gap': 'Check the retention gaps in technical details for missing records before drawing conclusions.',
  'inspect-original-binding': 'Check the original activity binding in technical details to check any recorded reason for stopping this run.',
  'inspect-pending-handoff': 'Check the pending handoff in the timeline; receiving a response does not confirm that it was saved or the work finished.',
  none: 'Review the retained timeline if more context is needed. These diagnostics cannot resume or replay work.',
};
function diagnosticFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if ([401, 403, 404].includes(error.status)) return 'Diagnostics are not available: access or permission could not be confirmed.';
    if (error.status === 409) return 'Diagnostic binding changed or retention epoch expired. The stale snapshot has been discarded; open diagnostics manually for a fresh snapshot.';
    if (error.status === 503) return 'Diagnostics unavailable. Retained evidence could not be read; this does not mean no failure occurred.';
  }
  return 'Diagnostic metadata is invalid or unavailable. It cannot be used as evidence.';
}
const quantity = (value: number | null) => value === null ? 'Unknown / unavailable' : String(value);
const Retention: Component<{ summary: DiagnosticSummary | DiagnosticHistory | DiagnosticExport; additionalGaps: string[]; expanded?: boolean }> = props => <div class="operator-diagnostic-retention">
  <details open={props.expanded}><summary data-tour="operator-retention">Evidence availability technical details</summary>
  <p>{props.summary.health.status === 'loss' ? 'Some diagnostic metadata is missing. The retained records may not explain everything that happened.'
    : props.summary.health.status === 'unavailable' ? 'Diagnostic metadata availability is unknown. Missing records cannot rule out a failure.'
    : 'Only the metadata saved in this snapshot is shown; uncaptured failures cannot be ruled out.'} Protected runtime logs are stored separately; gaps here do not prove those logs were lost.</p>
  <h4>Retention</h4>
  <p>Retained evidence health: {props.summary.health.status}. {props.summary.health.status === 'loss' ? 'Evidence gaps are reported; counters below describe observed retention loss only.'
    : props.summary.health.status === 'unavailable' ? 'Retention loss quantities are unknown / unavailable.' : 'Availability applies only to this captured metadata snapshot.'}</p>
  <p>Routine events evicted: {quantity(props.summary.retention.evictedRoutine)}</p>
  <p>Failure capsules: {quantity(props.summary.retention.droppedFailure)} dropped</p>
  <p>Terminal capsules dropped: {quantity(props.summary.retention.droppedTerminal)}</p>
  <p>Oversized records: {quantity(props.summary.retention.oversized)} · Rejected records: {quantity(props.summary.retention.rejected)}</p>
  <Show when={props.additionalGaps.length}><p>Additional evidence gaps: {props.additionalGaps.map(diagnosticWords).join(', ')}</p></Show>
  </details>
</div>;

function conflictCause(d: DiagnosticSummary['diagnosis']) {
  const first = d.firstFailure;
  if (first?.id && first.id === d.failedId && (first.boundary === 'model' || first.boundary === 'inference-response')) {
    return 'The platform refused an inference request with HTTP 409 (operation-conflict). No additional vendor send was authorized for that refusal; the exact conflict condition is not retained.';
  }
  return 'A local operation conflict blocked this request (HTTP 409). Compare the original operation with the requested inputs.';
}

function responseCause(d: DiagnosticSummary['diagnosis']) {
  if (d.childFailure) return childFailureText(d.childFailure);
  if (d.code === 'tool-failed' && d.transportStatus === 422 && !d.transportReason && !d.publicCode
    && d.firstFailure?.boundary === 'tool' && d.firstFailure.transportStatus === 422) return legacyToolFailure;
}

// Only confirmed outcomes determine status. An attempt number is neither a
// failure count nor evidence that a later operation reconciled this one.
function diagnosisOverview(snapshot: DiagnosticSummary, run?: OperatorActivitySummary) {
  const d = snapshot.diagnosis;
  const first = d.firstFailure;
  const unresolved = d.unresolvedCount ?? d.unresolvedEffects?.length;
  const uncertain = !!unresolved || snapshot.fence?.uncertain || d.code === 'effect-unknown';
  const status = uncertain ? 'Blocked' : runOutcome({ executionStatus: d.executionStatus ?? run?.executionStatus ?? 'unknown',
    cleanupStatus: run?.cleanupStatus ?? 'unknown', resultSummary: run?.resultSummary });
  const recovered = first?.disposition === 'recovered' || d.state === 'recovered-failure';
  const continued = first?.disposition === 'continued' || !!d.continuedId;
  const platform = d.platform?.status === 'matched' ? ({ exceededMemory: 'The memory limit was exceeded.',
    exceededCpu: 'The CPU limit was exceeded.', reset: 'The runtime was reset.' })[d.platform.outcome] : '';
  const step = first?.step;
  const failure = step?.reason === 'local-timeout' && ['settings-final-guard', 'policy-check', 'grant-check'].includes(step.name)
    ? 'The permission check timed out.' : d.sdkService ? sdkServiceCause(d.sdkService)
      : first?.cause && d.code === 'tool-failed' ? sourceReadCause(first.cause)
      : d.code === 'settlement-failed' && d.settlement === 'model_error' ? 'The model assessment failed.'
        : responseCause(d) ?? (d.code !== 'none' ? reasons[d.code] : '');
  const logging = snapshot.capture === 'disabled' ? 'Optional logging was off.' : snapshot.capture === 'legacy'
    ? 'Optional evidence was not captured for this older run.' : '';
  if (uncertain) return { status, logging,
    message: [unresolved ? `${unresolved} unconfirmed operation${unresolved === 1 ? '' : 's'}.` : 'The effects of this run are uncertain.',
      first?.code === 'tool-json-invalid' ? reasons[first.code] : '', platform].filter(Boolean).join(' '),
    next: 'Verify the original operation and its effects. Do not replay uncertain work.' };
  const message = recovered ? 'An earlier failed attempt recovered.' : continued
    ? `An earlier attempt failed, but work continued. ${failure}` : failure;
  const next = status === 'Finished' || status === 'Stopped' || recovered && status === 'In progress' ? ''
    : d.sdkService ? sdkServiceNext(d.sdkService) : d.nextCheck === 'none' ? '' : nextChecks[d.nextCheck];
  return { status, logging, message: [message, platform].filter(Boolean).join(' '), next };
}

/** Manual metadata reads only. Component lifetime owns responses and download URLs. */
const OperatorActivityDiagnostics: Component<{ activityId: string; openOnMount?: boolean; run?: OperatorActivitySummary;
  embedded?: boolean; registerRefresh?: (refresh?: () => void) => void }> = props => {
  const evidenceId = createUniqueId();
  const [technical, setTechnical] = createSignal(false);
  const [opened, setOpened] = createSignal(false);
  const [summary, setSummary] = createSignal<DiagnosticSummary>();
  const [history, setHistory] = createSignal<DiagnosticHistory>();
  const [records, setRecords] = createSignal<DiagnosticRecord[]>([]);
  const [detail, setDetail] = createSignal<DiagnosticDetail>();
  const [detailPlacement, setDetailPlacement] = createSignal<'summary' | 'timeline'>('timeline');
  const [exportPart, setExportPart] = createSignal<DiagnosticExport>();
  const [partCount, setPartCount] = createSignal(0);
  const [exportRetention, setExportRetention] = createSignal('complete');
  const [download, setDownload] = createSignal<string>();
  let exportController: AbortController | undefined;
  const [error, setError] = createSignal('');
  const [loading, setLoading] = createSignal('');
  const [recordLoading, setRecordLoading] = createSignal('');
  let active = true;
  let revision = 0;
  let recordRevision = 0;
  const urls = new Set<string>();
  function releaseDownloads() {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear(); setDownload(undefined);
  }
  function discard() {
    ++revision; ++recordRevision;
    setTechnical(false); setSummary(undefined); setHistory(undefined); setRecords([]); setDetail(undefined);
    exportController?.abort(); exportController = undefined;
    setExportPart(undefined); setPartCount(0);
    releaseDownloads(); setLoading(''); setRecordLoading('');
  }
  createEffect(() => props.activityId, () => { discard(); setOpened(false); setError(''); });
  // The dropdown mounts this reader only after its own explicit View action.
  onSettled(() => {
    props.registerRefresh?.(open);
    if (props.openOnMount) void open();
    return () => { props.registerRefresh?.(); exportController?.abort(); active = false; ++revision; ++recordRevision; releaseDownloads(); };
  });
  function current(id: string, token: number) { return active && props.activityId === id && revision === token; }
  function fail(cause: unknown, id: string, token: number) {
    if (!current(id, token)) return;
    if (!(cause instanceof ApiError) || [401, 403, 404, 409].includes(cause.status)) discard();
    setError(diagnosticFailure(cause));
  }
  async function open() {
    if (loading() || recordLoading()) return;
    const previous = props.openOnMount && summary();
    if (!previous) discard();
    else { ++revision; ++recordRevision; }
    setOpened(true); setError(''); setLoading('Loading diagnostics…');
    const id = props.activityId, token = revision;
    try {
      const value = await getOperatorActivityDiagnostics(id);
      if (!current(id, token)) return;
      if (!props.openOnMount) setSummary(value);
      setLoading('Loading diagnostic history…');
      const page = await getOperatorActivityDiagnosticHistory(id, null, value);
      if (!current(id, token)) return;
      // Publish a refresh only after history authorizes the same binding.
      if (previous) discard();
      setSummary(value); setHistory(page); setRecords(page.records);
    } catch (cause) {
      if (!current(id, token)) return;
      if (previous && transientRunRead(cause)) setError('Refresh failed. Showing the last verified diagnosis.');
      else fail(cause, id, token);
    }
    finally { if (current(id, token)) setLoading(''); }
  }
  async function nextHistory() {
    const previous = history();
    if (loading() || recordLoading() || !previous?.nextCursor || !summary()) return;
    const id = props.activityId, token = revision;
    setError(''); setLoading('Loading next history records…');
    try {
      const page = await getOperatorActivityDiagnosticHistory(id, previous.nextCursor, previous);
      if (!current(id, token)) return;
      const retained = records();
      const ids = new Set(retained.map(row => row.id));
      const events = retained.filter(row => row.kind === 'event');
      const lastEvent = events[events.length - 1];
      if (page.nextCursor === previous.nextCursor || page.records.some(row => ids.has(row.id)
        || row.kind === 'event' && (retained.some(old => old.kind === 'operation')
          || lastEvent?.kind === 'event' && row.sequence <= lastEvent.sequence))) throw new Error('Invalid traversal progress');
      setRecords([...retained, ...page.records]); setHistory(page);
    } catch (cause) { fail(cause, id, token); }
    finally { if (current(id, token)) setLoading(''); }
  }
  async function inspect(recordId: string, placement: 'summary' | 'timeline' = 'timeline') {
    const snapshot = summary();
    if (!snapshot || loading() || recordLoading()) return;
    const id = props.activityId, token = revision, request = ++recordRevision;
    setError(''); setDetail(undefined); setDetailPlacement(placement); setRecordLoading(recordId);
    try {
      const value = await getOperatorActivityDiagnosticRecord(id, recordId, snapshot);
      if (current(id, token) && recordRevision === request) setDetail(value);
    } catch (cause) { if (recordRevision === request) fail(cause, id, token); }
    finally { if (current(id, token) && recordRevision === request) setRecordLoading(''); }
  }
  async function exportMetadata() {
    const snapshot = summary();
    if (!snapshot || loading() || recordLoading()) return;
    const id = props.activityId, token = revision;
    const controller = new AbortController();
    exportController = controller;
    releaseDownloads(); setExportPart(undefined); setPartCount(0);
    setError(''); setLoading('Loading metadata export…');
    const parts: DiagnosticExport[] = [];
    const cursors = new Set<string>();
    const ids = new Set<string>();
    let lastSequence = 0;
    let operationsStarted = false;
    let cursor: string | null = null;
    try {
      do {
        const previous = parts.length ? parts[parts.length - 1] : undefined;
        const part = await exportOperatorActivityDiagnostics(id, cursor, previous ?? snapshot, controller.signal);
        if (!current(id, token) || controller.signal.aborted) return;
        if (previous && part.snapshotDigest !== previous.snapshotDigest)
          throw new ApiError('Export snapshot changed.', 409, 'Conflict');
        if (part.pageStatus === 'unavailable') throw new Error('Export evidence unavailable');
        if (part.nextCursor && (cursors.has(part.nextCursor) || !part.records.length))
          throw new Error('Invalid export traversal progress');
        for (const record of part.records) {
          if (ids.has(record.id)) throw new Error('Invalid export traversal progress');
          if (record.kind === 'event') {
            if (operationsStarted || record.sequence <= lastSequence) throw new Error('Invalid export event order');
            lastSequence = record.sequence;
          } else operationsStarted = true;
          ids.add(record.id);
        }
        if (part.nextCursor) cursors.add(part.nextCursor);
        parts.push(part); setPartCount(parts.length);
        setLoading(`Loading metadata export… ${parts.length} parts read`);
        cursor = part.nextCursor;
      } while (cursor);
      if (!current(id, token) || controller.signal.aborted) return;
      const first = parts[0];
      // Preserve validated parts verbatim, including individual digests, order and
      // retention loss. Exhaustion describes retained traversal, not execution history.
      const retainedStatus = parts.some(part => part.retainedStatus === 'loss') ? 'loss'
        : parts.some(part => part.retainedStatus === 'unavailable') ? 'unavailable' : 'complete';
      const bundle = { version: 1, format: 'codeflare-diagnostic-export', activityId: id,
        binding: first.binding, highWater: first.highWater, snapshotDigest: first.snapshotDigest,
        traversal: 'complete', retainedStatus, parts };
      setExportRetention(retainedStatus);
      if (typeof URL.createObjectURL !== 'function') throw new Error('File downloads unavailable');
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle)], { type: 'application/json' }));
      urls.add(url); setDownload(url); setExportPart(parts[parts.length - 1]);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = `${id}-diagnostics.json`;
      anchor.click();
    } catch (cause) {
      if (current(id, token)) { releaseDownloads(); setExportPart(undefined); }
      fail(cause, id, token);
    }
    finally {
      if (exportController === controller) exportController = undefined;
      if (current(id, token)) setLoading('');
    }
  }
  const disabled = () => !!loading() || !!recordLoading();
  return <div class="operator-diagnostics">
    <Show when={!props.openOnMount}><div class="operator-actions"><button class="admin-secondary-button" disabled={disabled()} aria-expanded={opened() ? 'true' : 'false'}
      onClick={() => void open()}>View diagnostics</button></div></Show>
    <Show when={opened()}><section aria-label="Activity Diagnostics" aria-busy={disabled() ? 'true' : 'false'} class="operator-diagnostic-panel">
      <h3>Diagnostics</h3>
      <Show when={loading()}><p role="status" aria-live="polite">{loading()}</p></Show>
      <Show when={error()}><p class="operator-message" role="alert">{error()}</p></Show>
      <Show when={summary()}>{value => <>
        <Show when={props.openOnMount && diagnosisOverview(value(), props.run)}>{info => <>
          <Show when={!props.embedded}>
            <strong>{props.run?.operatorName || props.run?.operatorId}</strong>
            <Show when={props.run?.context || props.run?.source}>{context => <p>{context()}</p>}</Show>
            <span class="operator-run-status" data-status={info().status}>{info().status}</span>
            <OperatorImpact counts={props.run?.resultSummary} />
          </Show>
          <Show when={info().message}><p>{info().message}</p></Show>
          <Show when={info().logging}><p>{info().logging}</p></Show>
          <Show when={info().next}><p>Next: {info().next}</p></Show>
          <small>Verified <time datetime={new Date(value().capturedAt).toISOString()}>{formatOperatorTimestamp(value().capturedAt)}</time></small>
          <button type="button" id={`${evidenceId}-toggle`} aria-expanded={technical() ? 'true' : 'false'}
            aria-controls={technical() ? evidenceId : undefined} onClick={() => setTechnical(show => !show)}>Technical details</button>
        </>}</Show>
        <Show when={!props.openOnMount || technical()}>
        <section class="operator-diagnostic-evidence" id={evidenceId} aria-labelledby={props.openOnMount ? `${evidenceId}-toggle` : undefined}>
        <Show when={props.openOnMount}><p>Activity ID: <span class="operator-full-id">{props.activityId}</span></p></Show>
        <div class="operator-diagnostic-diagnosis">
          <h4>Evidence summary</h4>
          <Show when={value().diagnosis.firstFailure}>{first => <>
            <Show when={first().previousSuccess}>{previous => <p>Last confirmed before failure: {diagnosticWords(previous().boundary)}{previous().replayed ? ' (journal replay)' : ''}{previous().id ? ` (${previous().id})` : ''}.</p>}</Show>
            <p>First failure: {diagnosticWords(first().boundary)}{first().correlation.logicalOrdinal == null ? '' : ` · operation ${first().correlation.logicalOrdinal}`}
              {first().correlation.taskId == null ? '' : ` · Pi task ${first().correlation.taskId}`}. {first().childFailure ? childFailureText(first().childFailure!)
                : first().reason ?? (first().code === value().diagnosis.code ? '' : reasons[first().code])}</p>
            <Show when={first().cause}>{cause => <SourceReadEvidence cause={cause()} />}</Show>
            <Show when={first().step}>{step => <p>Failed check: {diagnosticWords(step().name)}{step().reason ? ` · ${diagnosticWords(step().reason!)}` : ''}
              {step().status ? ` · HTTP ${step().status}` : ''}{step().durationMs == null ? '' : ` · ${step().durationMs} ms`}{step().elapsedMs == null ? '' : ` · ${step().elapsedMs} ms aggregate`}.</p>}</Show>
            <Show when={!first().childFailure && first().transportStatus}>{status => <p>Original refusal: HTTP {status()}.</p>}</Show>
            <Show when={first().disposition}>{status => <p>{status() === 'recovered' ? 'The original operation was reconciled.'
              : status() === 'continued' ? 'Work continued on this assessment. Recovery is not confirmed.'
                : status() === 'unrelated' ? 'Later progress belongs to a different attempt.' : 'No recovery is confirmed.'}</p>}</Show>
          </>}</Show>
          <Show when={value().diagnosis.missingHandoff}>{gap => <p>Missing handoff: {diagnosticWords(gap().boundary)}.
            <Show when={gap().previousSuccess}>{before => <> Last confirmed before the gap: {diagnosticWords(before().boundary)}{before().replayed ? ' (journal replay)' : ''}.</>}</Show> No outcome is inferred.</p>}</Show>
          <Show when={value().diagnosis.platform} keyed>{evidence => {
            return evidence.status === 'matched' ? <p>{evidence.actor}: {evidence.outcome === 'exceededMemory' ? 'memory limit exceeded'
              : evidence.outcome === 'exceededCpu' ? 'CPU limit exceeded' : 'isolate reset'} ({evidence.eventId}).</p>
              : <p>Platform evidence: {diagnosticWords(evidence.gap)}. A crash is not confirmed.</p>;
          }}</Show>
          <Show when={value().diagnosis.lastHandoff}>{last => <p>Latest confirmed handoff: {diagnosticWords(last().boundary)}{last().replayed ? ' (journal replay)' : ''}
            {last().correlation?.logicalOrdinal == null ? '' : ` · operation ${last().correlation?.logicalOrdinal}`}.</p>}</Show>
          <Show when={value().diagnosis.collection}>{status => <p>Report: {status()}. Cleanup: {value().diagnosis.cleanup === 'aborted'
            ? 'assessment abort confirmed; physical stop unconfirmed.' : props.run?.cleanupEvidence ? cleanupLabel(props.run)
              : 'this snapshot contains no per-run release confirmation.'}</p>}</Show>
          <Show when={value().diagnosis.settlement}>{status => <p>Assessment settlement: {diagnosticWords(status())}.</p>}</Show>
          <Show when={value().diagnosis.authFailure}>{auth => <p>Provider authentication {auth().reason} · {auth().provider}</p>}</Show>
          <Show when={value().diagnosis.unresolvedCount || value().diagnosis.unresolvedEffects?.length}>
            <p>Unresolved operations: {value().diagnosis.unresolvedCount ?? 'count unavailable'}. Do not replay uncertain work.</p>
            <For each={value().diagnosis.unresolvedEffects}>{effect => <p>{diagnosticWords(effect.operationKind ?? 'effect')}
              {effect.correlation.logicalOrdinal == null ? '' : ` · operation ${effect.correlation.logicalOrdinal}`} · {effect.id}</p>}</For>
          </Show>
          <Show when={value().diagnosis.sdkService} fallback={<Show when={value().diagnosis.code !== 'none' && !(value().diagnosis.code === 'tool-failed' && value().diagnosis.firstFailure?.cause)}><p>{value().diagnosis.continuedId || value().diagnosis.state === 'recovered-failure' ? 'Earlier attempt: ' : ''}{value().diagnosis.transportStatus === 409 && value().diagnosis.transportReason === 'operation-conflict'
            ? conflictCause(value().diagnosis)
            : value().diagnosis.code === 'tool-failed' && value().diagnosis.publicCode === 'citation-provenance' ? 'A citation did not match retained source evidence.'
              : responseCause(value().diagnosis) ?? reasons[value().diagnosis.code]}</p></Show>}>
            {cause => <p>{value().diagnosis.continuedId || value().diagnosis.state === 'recovered-failure' ? 'Earlier attempt: ' : ''}{sdkServiceCause(cause())}</p>}
          </Show>
          <Show when={value().diagnosis.journal}>{journal => <p>Root accounting gate: {diagnosticWords(journal().gate)} · Unaccounted operations: {journal().unresolved} · Observed phase: {journal().phase}. Inspect the linked failure and operation evidence; these diagnostics do not authorize replay.</p>}</Show>
          <Show when={!props.openOnMount}>
          <Show when={value().diagnosis.executionStatus}>{status => <p class="operator-state">Execution in this snapshot: {diagnosticWords(status())}</p>}</Show>
          <p class="operator-state">{value().fence ? 'The run stopped at an execution fence.'
            : value().diagnosis.state === 'recovered-failure' ? 'An earlier failed attempt recovered; the final run outcome is not established here.'
            : value().diagnosis.continuedId ? 'Work continued after a failed attempt. Full recovery is not confirmed.'
            : value().diagnosis.collection === 'collected' ? 'The report was collected. Check individual assessment outcomes separately.'
            : value().diagnosis.state === 'observed-failure' ? 'No later work is confirmed after the retained failed attempt.'
            : value().diagnosis.state === 'evidence-incomplete' ? 'Evidence is incomplete; the run outcome is unconfirmed.'
            : 'No failure is retained; this does not confirm success.'}</p>
          <Show when={value().fence && value().diagnosis.sdkService}><p>{reasons[value().diagnosis.code]}</p></Show>
          <Show when={value().fence && value().diagnosis.continuedId}><p>Later work was recorded after the failed attempt; full recovery is not confirmed.</p></Show>
          <p>Next: {['inspect-provider-login', 'inspect-platform-events', 'inspect-pending-handoff'].includes(value().diagnosis.nextCheck)
            ? nextChecks[value().diagnosis.nextCheck] : value().fence?.uncertain ? 'Inspect the execution fence and reconcile uncertain effects before considering another run. Do not replay uncertain work.' : value().diagnosis.sdkService && !value().diagnosis.continuedId && value().diagnosis.state !== 'recovered-failure'
            ? sdkServiceNext(value().diagnosis.sdkService!) : value().diagnosis.continuedId || value().diagnosis.state === 'recovered-failure'
              ? 'Inspect the later evidence and final result before deciding whether another run is needed.'
              : value().diagnosis.transportStatus === 409 && value().diagnosis.transportReason === 'operation-conflict'
                ? 'Inspect the original operation and request comparison before retrying. Do not replay uncertain work.'
                : nextChecks[value().diagnosis.nextCheck]}</p>
          </Show>
          <Show when={value().diagnosis.failedId}>{id => <button class="admin-secondary-button" disabled={disabled()}
            onClick={() => void inspect(id(), 'summary')}>View failure evidence</button>}</Show>
          <Show when={detailPlacement() === 'summary' ? detail() : undefined}>{selected => <OperatorDiagnosticRecord detail={selected()} />}</Show>
          <Show when={!props.openOnMount && value().capture !== 'enabled'}><p>{value().capture === 'legacy' ? 'This older run did not capture diagnostic evidence.'
            : value().capture === 'disabled' ? 'Logging was off. Optional errors and timeline records were not captured.'
            : 'Diagnostic capture is unavailable.'}</p></Show>
          <Show when={value().fence?.uncertain}><p>Earlier effects are uncertain. Do not replay uncertain work.</p></Show>
          <Show when={value().rawCapture}>{raw => <p>Protected capture: {raw().status}.
            <Show when={raw().status !== 'disabled' && raw().status !== 'unavailable'}> Verified: {quantity(raw().verified)} · Pending: {quantity(raw().pending)} · Unacknowledged: {quantity(raw().unacknowledged)} · {raw().missing === null ? 'Missing count not measured' : `Missing: ${raw().missing}`}</Show>
          </p>}</Show>
          <Show when={value().diagnosis.stages?.length}><details open={props.openOnMount}><summary data-tour="operator-stages">Recorded stages</summary>
            <ol aria-label="Recorded stages"><For each={value().diagnosis.stages}>{step => <li>{diagnosticWords(step.name)} · {step.outcome}
              {step.reason ? ` · ${diagnosticWords(step.reason)}` : ''}{step.status ? ` · HTTP ${step.status}` : ''}
              {step.durationMs === null ? ' · duration not recorded' : ` · ${step.durationMs} ms`}
              {step.elapsedMs === undefined ? '' : ` · ${step.elapsedMs} ms aggregate`} ({step.id})</li>}</For></ol>
          </details></Show>
          <details><summary data-tour="operator-summary">Summary technical details</summary>
          <p>Capture status: {value().capture}</p>
          <p>Last confirmed evidence: {value().diagnosis.lastConfirmedId ?? 'Unavailable; no last success is inferred.'}</p>
          <p>{value().diagnosis.failedId ? `Retained failed / unfulfilled handoff: ${value().diagnosis.failedId}`
            : 'Failed transition: unconfirmed.'}</p>
          <p>Snapshot captured <time datetime={new Date(value().capturedAt).toISOString()}>{formatOperatorTimestamp(value().capturedAt)}</time>. No automatic refresh or polling.</p>
          <p>Current original-lease binding generation: {value().binding.generation}</p>
          <Show when={value().fence}>{fence => <p>Essential fence: {diagnosticWords(fence().boundary)} · {fence().code === value().diagnosis.code ? 'Reason shown above' : reasons[fence().code]} · Fence generation: {fence().generation} · {formatOperatorTimestamp(fence().timestamp)}{fence().uncertain ? ' · Prior effects uncertain.' : ''}</p>}</Show>
          <p>SDK evidence: {value().health.sdkImport === 'host-persisted' ? 'retained by the Activity' : diagnosticWords(value().health.sdkImport)}</p>
          <Show when={value().health.sdkImport === 'pending' || value().health.gaps.includes('sdk-import-incomplete')}>
            <p>Some runtime records have not been imported into this metadata view. This does not establish whether their original runtime logs are available.</p>
          </Show>

          <Show when={value().health.sdkImport === 'pending' || value().health.gaps.includes('sdk-import-incomplete')}>
            <p>{value().health.sdkImportReason === 'retirement-tail-unwitnessed'
              ? 'The last observed SDK watermark and its known record window are host-persisted. This does not prove that an unseen retirement tail reached the host; the future tail is unwitnessed, not an observed dropped-record count.'
              : 'Local child capture does not confirm a host-persisted cause. A persisted last-observed watermark does not prove that an unseen retirement tail reached the host.'} This uncertainty does not authorize reopening retired SDK work.</p>
          </Show>
          </details>
        </div>
        <Retention expanded={props.openOnMount} summary={value()} additionalGaps={value().health.gaps.filter(gap =>
          !(gap === 'legacy-uncaptured' && value().capture === 'legacy')
          && !(gap === 'logging-disabled' && value().capture === 'disabled')
          && !(gap === 'sdk-import-incomplete' && value().health.sdkImport === 'pending')
          && gap !== value().diagnosis.code)} />

        <Show when={history()}>{page => <div class="operator-diagnostic-history">
          <details open={props.openOnMount}><summary>Timeline technical details and retained records</summary>
          <p>A host response does not prove that the runtime received or saved it, or that the work finished.</p>
          <Show when={page().health.status !== value().health.status && page().health.status !== 'available' || page().retainedStatus !== 'complete' && value().health.status === 'available'}>
            <p>The history page reports missing or unavailable evidence. Check timeline technical details for the gaps.</p>
          </Show>
          <details><summary>Timeline technical details</summary>
          <p>Diagnostic event sequence is host-persistence order, not SDK source time. Legacy operations follow in operation storage-key order, not logical ordinal order or a total chronology.</p>
          <p>History page: {page().pageStatus} · Retained history: {page().retainedStatus} · Event high-water: {quantity(page().highWater.events)} · Operation high-water: {quantity(page().highWater.operations)}. Counts do not prove enumeration exhaustion.</p>
          <p>History metadata read <time datetime={new Date(page().capturedAt).toISOString()}>{formatOperatorTimestamp(page().capturedAt)}</time>; resumed pages preserve the history snapshot’s high-water and retention epoch.</p>
          <Show when={page().health.status !== value().health.status || page().retainedStatus !== 'complete'}>
            <p>Page evidence gaps: {page().health.gaps.filter(gap => !value().health.gaps.includes(gap)).map(diagnosticWords).join(', ') || 'Already described in the snapshot above'}.</p>
          </Show>
          </details>
          <ol class="operator-diagnostic-timeline" aria-label="Diagnostic timeline"><For each={records().filter(row => row.kind === 'event')}>{record => <li>
            <DiagnosticRecordMetadata record={record} />
            <button class="admin-secondary-button" disabled={disabled()} aria-expanded={detail()?.record.id === record.id ? 'true' : 'false'}
              onClick={() => void inspect(record.id)}>View record {record.id}</button>
            <Show when={recordLoading() === record.id}><p role="status" aria-live="polite">Loading record detail…</p></Show>
            <Show when={detailPlacement() === 'timeline' && detail()?.record.id === record.id ? detail() : undefined}>{selected => <OperatorDiagnosticRecord detail={selected()} />}</Show>

          </li>}</For></ol>
          <Show when={!records().some(row => row.kind === 'event')}><p>No retained diagnostic events in the pages read. {page().pageStatus === 'unavailable' ? 'History is unavailable, not empty complete evidence.' : 'This does not exclude uncaptured failures.'}</p></Show>
          <Show when={records().some(row => row.kind === 'operation')}><h4>Retained operation metadata</h4>
            <ul class="operator-diagnostic-operations" aria-label="Retained operations"><For each={records().filter(row => row.kind === 'operation')}>{record => <li>
              <DiagnosticRecordMetadata record={record} />
              <button class="admin-secondary-button" disabled={disabled()} aria-expanded={detail()?.record.id === record.id ? 'true' : 'false'}
                onClick={() => void inspect(record.id)}>View record {record.id}</button>
              <Show when={recordLoading() === record.id}><p role="status" aria-live="polite">Loading record detail…</p></Show>
            <Show when={detailPlacement() === 'timeline' && detail()?.record.id === record.id ? detail() : undefined}>{selected => <OperatorDiagnosticRecord detail={selected()} />}</Show>

            </li>}</For></ul>
          </Show>
          <Show when={page().nextCursor}><div class="operator-actions"><button class="admin-secondary-button" disabled={disabled()} onClick={() => void nextHistory()}>Load next history page</button></div></Show>
          </details>
        </div>}</Show>
        <details><summary data-tour="operator-capture">Capture and source technical details</summary>
        <section aria-label="Capture capabilities" class="operator-diagnostic-coverage">
          <h4>Capture capabilities and provenance</h4>
          <p>Support describes this artifact’s capture capability, not identification of an earlier historical failure.</p>
          <ul class="operator-diagnostic-capabilities"><For each={value().capabilities}>{capability => <li><strong>{diagnosticWords(capability.boundary)}</strong><span>{diagnosticWords(capability.availability)} · {diagnosticWords(capability.persistence)}</span></li>}</For></ul>
          <Show when={!value().capabilities.length}><p>No capture capability metadata supplied; support is not inferred.</p></Show>
          <p>{value().provenance.patchSetDigest ? 'Codeflare-derived patched SDK provenance' : 'SDK patch provenance unavailable'}</p>
          <dl class="operator-diagnostic-facts"><For each={Object.entries(value().provenance).filter(([, entry]) => entry != null)}>{([key, entry]) => <div>
            <dt>{({ hostRevision: 'Host revision', sdkBaseRuntime: 'Flue base runtime', sdkBaseAgents: 'Agents base SDK', patchSetDigest: 'Patch set digest' } as Record<string, string>)[key]}</dt><dd>{entry}</dd>
          </div>}</For><div><dt>Original artifact digest</dt><dd>{value().binding.artifactDigest}</dd></div>
            <div><dt>Original input digest</dt><dd>{value().binding.inputDigest}</dd></div></dl>
          <p>SDK binding: {value().sdkBinding.status}{value().sdkBinding.reason ? ` · ${diagnosticWords(value().sdkBinding.reason!)}` : ''}</p>
          <dl class="operator-diagnostic-facts"><For each={(['rootDigest', 'submissionDigest', 'attemptDigest'] as const).filter(key => value().sdkBinding[key] != null)}>{key => <div>
            <dt>{key === 'rootDigest' ? 'SDK root digest' : key === 'submissionDigest' ? 'SDK submission digest' : 'SDK attempt digest'}</dt>
            <dd>{value().sdkBinding[key] ?? 'Unavailable'}</dd>
          </div>}</For></dl>
        </section>
        </details>
        <section class="operator-diagnostic-export" aria-label="Diagnostics metadata export"><h4>Metadata export</h4>
          <p>Read-only public metadata; no prompts, payloads, credentials or raw errors. One download includes all retained cursor parts.</p>
          <button class="admin-secondary-button" disabled={disabled()} onClick={() => void exportMetadata()}>Export metadata</button>
          <Show when={exportPart()}><>
            <p role="status">Export traversal exhausted: all retained metadata parts read ({partCount()} parts). This does not establish complete execution history.</p>
            <p>{exportRetention() === 'loss' ? 'Retained evidence loss remains in the download.'
              : exportRetention() === 'unavailable' ? 'Retained evidence availability is unknown.'
              : 'The download covers only retained records.'}</p>
            <Show when={download()}>{url => <a href={url()} download={`${props.activityId}-diagnostics.json`}>Save metadata (.json)</a>}</Show>
          </></Show>
        </section>
        </section>
        </Show>
      </>}</Show>
    </section></Show>
  </div>;
};
export default OperatorActivityDiagnostics;
