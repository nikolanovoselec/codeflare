import { For, Show } from 'solid-js';
import { mdiArrowRight, mdiTagOutline } from '@mdi/js';
import Icon from './Icon';

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const readable = (value: unknown): string | null =>
  typeof value === 'string' && value.length <= 1000 && !/[\p{Cc}]/u.test(value) ? value : null;
const unavailableEvidence = 'Content unavailable (not safely readable)';
const assessmentText = (value: unknown): string | null => typeof value === 'string' && value.length <= 65_536
  && Array.from(value).every(character => {
    const code = character.codePointAt(0)!;
    return code >= 32 && code !== 127 || code === 9 || code === 10 || code === 13;
  }) ? value : null;
const repositoryPath = (value: unknown): string | null => typeof value === 'string' && value.length <= 201
  && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)
  && value.split('/').every(part => part !== '.' && part !== '..') ? value : null;

const deferrals = new Map<string, string>([
  ['response-failed', 'The assessment response failed or was unavailable.'],
  ['decision-failed', 'The decision could not be validated.'],
  ['preflight-failed', 'A prerequisite check failed.'],
  ['claim-lost', 'The claim on this change was lost.'],
  ['already-reviewed', 'This change was already reviewed.'],
  ['invalid-proposal', 'The assessment returned an invalid decision.'],
  ['target-mismatch', 'The answer referred to a different change.'],
  ['invalid-citation', 'A citation was invalid.'], ['citation-not-found', 'A cited source could not be found.'],
  ['citation-incomplete', 'A citation was incomplete.'], ['quote-mismatch', 'A quote did not match its source.'],
  ['invalid-span', 'The cited passage was outside the source.'], ['evidence-unavailable', 'The evidence could not be read.'],
  ['missing-change-proof', 'Evidence for the proposed change was missing.'], ['missing-upstream', 'Required upstream evidence was missing.'],
  ['incomplete-analysis', 'The assessment did not cover all required checks.'], ['blocking-gaps', 'Required evidence was still missing.'],
  ['unsupported-hold', 'The proposed hold lacked supporting evidence.'], ['invalid-comment', 'The proposed comment did not pass validation.'],
  ['comment-too-long', 'The proposed comment exceeded the length limit.'], ['result-too-large', 'The report exceeded the size limit.'],
]);
const exception = (value: unknown) => {
  const outcome = record(value)?.outcome;
  return outcome !== 'MERGED' && outcome !== 'NOT_MERGED';
};
const actionable = (item: Record<string, unknown>) => item.complete === false || Array.isArray(item.findings) && item.findings.length > 0
  || Array.isArray(item.omissions) && item.omissions.length > 0;

/** Present only understood, bounded report fields; never stringify an opaque result payload. */
export default function OperatorActivityResult(props: { result: unknown }) {
  const data = record(props.result);
  if (!data) return <p>Result format unavailable. Check the activity status before acting.</p>;
  const repository = repositoryPath(data.repository);
  const tag = readable(data.tag);
  if ((data.status === 'brief' || data.status === 'no-notes') && repository && tag && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,127}$/.test(tag)
    && data.source === `https://api.github.com/repos/${repository}/releases/latest`
    && (data.status === 'no-notes' ? data.summary === '' && data.quote === '' : readable(data.summary) && assessmentText(data.quote))) {
    return <article class="operator-result-item operator-release-result">
      <div class="operator-dropdown-heading"><h5>{repository} · {tag}</h5><Icon path={mdiTagOutline} size={16} aria-hidden="true" /></div>
      <Show when={data.status === 'brief'} fallback={<p>No release notes reported.</p>}>
        <p>{readable(data.summary)}</p><blockquote>{assessmentText(data.quote)}</blockquote>
      </Show>
      <a href={`https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`} target="_blank" rel="noopener noreferrer">
        Open release notes<Icon path={mdiArrowRight} size={16} aria-hidden="true" /></a>
    </article>;
  }
  if (readable(data.repository) && Array.isArray(data.results) && data.results.length <= 1024) {
    return <div class="operator-activity-reports">
      <h4>Pull request outcomes</h4><Show when={repositoryPath(data.repository)}><p>Repository: {repositoryPath(data.repository)}</p></Show>
      <Show when={data.results.length} fallback={<p>No pull request outcomes reported.</p>}>
        <For each={data.results.slice().sort((a, b) => Number(exception(b)) - Number(exception(a)))}>{value => {
          const item = record(value);
          const number = typeof item?.pullRequest === 'number' && Number.isSafeInteger(item.pullRequest) && item.pullRequest > 0 ? item.pullRequest : null;
          const prUrl = repository && number ? `https://github.com/${repository}/pull/${number}` : null;
          const outcome = item?.outcome;
          const label = outcome === 'MERGED' ? 'Merged' : outcome === 'NOT_MERGED' ? 'Not merged'
            : outcome === 'EXECUTION_FAILED' ? 'Action failed' : outcome === 'DEFERRED' ? 'Deferred' : 'Outcome unavailable';
          const comment = assessmentText(item?.comment);
          const decision = item?.decision;
          const preview = comment && comment.split(/\n\s*\n/)[0].trim();
          const reason = readable(item?.reason);
          return <article class="operator-result-item">
            <h5><Show when={prUrl} fallback={number ? `PR #${number}` : unavailableEvidence}>
              <a href={prUrl!} target="_blank" rel="noopener noreferrer">{`PR #${number}`}</a>
            </Show></h5>
            <strong>{label}</strong>
            <Show when={decision == null && outcome === 'DEFERRED'}><p>No decision reported.</p></Show>
            <Show when={decision != null && decision !== 'MERGE' && decision !== 'DO_NOT_MERGE'}><p>Decision: {unavailableEvidence}</p></Show>
            <Show when={outcome === 'NOT_MERGED' && decision === 'DO_NOT_MERGE'}><p>Recommendation: do not merge.</p></Show>
            <Show when={item?.reason !== undefined || outcome === 'DEFERRED'}><p>Reason: {reason ? deferrals.get(reason) ?? 'The Operator supplied an unrecognized reason code. Check Diagnostics for this run.'
              : item?.reason == null ? 'The Operator did not report a reason. Check Diagnostics for this run.' : unavailableEvidence}</p></Show>
            <Show when={outcome === 'EXECUTION_FAILED'}><p>Check the pull request before acting. The intended change was not confirmed.</p></Show>
            <Show when={comment && preview && !exception(value)}><p>{preview!.length > 240 ? `${preview!.slice(0, 237)}…` : preview}</p></Show>
            <Show when={item?.comment !== undefined}><Show when={comment} fallback={<p>{unavailableEvidence}</p>}>
              {full => <details><summary>Read full assessment</summary><p class="operator-full-assessment">{full()}</p></details>}
            </Show></Show>
            <Show when={prUrl && typeof item?.commentId === 'number' && Number.isSafeInteger(item.commentId) && item.commentId > 0}>
              <a href={`${prUrl}#issuecomment-${item?.commentId}`} target="_blank" rel="noopener noreferrer">Posted assessment</a>
            </Show>
          </article>;
        }}</For>
      </Show>
    </div>;
  }
  // Published Review packages retain their original lane reports under originalReports;
  // the older native Conductor fixture returns reports directly. Both are terminal bytes.
  const reportBytes = Array.isArray(data.originalReports) ? data.originalReports : data.reports;
  if (Array.isArray(reportBytes)) {
    const reports = reportBytes.map(record).filter((item): item is Record<string, unknown> => item !== null);
    const history = record(data.history);
    const presentation = record(data.presentation);
    const check = record(presentation?.check);
    return <div class="operator-activity-reports">
      <Show when={data.status === 'incomplete' || history?.clear === false || reports.some(item => item.complete === false)
        || (reports.length === 0 && data.status !== 'complete')}><p>Review reports incomplete. Do not treat this as an all-clear.</p></Show>
      <Show when={readable(check?.summary)}>{text => <p>Review: {text()}</p>}</Show>
      <Show when={check?.conclusion === 'failure'}><p>Review check failed. Findings require attention.</p></Show>
      <For each={reports.sort((a, b) => Number(actionable(b)) - Number(actionable(a)))}>{report => <section>
        <h5>{typeof report.lane === 'string' ? readable(report.lane) || unavailableEvidence : 'Review lane'}</h5>
        <p>{report.complete === true ? 'Report complete' : report.complete === false ? 'Coverage gaps' : 'Original report'} · {Array.isArray(report.findings) ? report.findings.length : 0} findings</p>
        <For each={Array.isArray(report.omissions) ? report.omissions : []}>{omission =>
          <p>Missing: {readable(omission) || unavailableEvidence}</p>}</For>
        <For each={Array.isArray(report.findings) ? report.findings : []}>{finding => {
          const entry = record(finding);
          if (!entry) return <article><strong>{unavailableEvidence}</strong></article>;
          return <article><strong>{readable(entry.title) || readable(entry.message) || unavailableEvidence}</strong>
            <Show when={typeof entry.severity === 'string'}><span> · {readable(entry.severity) || unavailableEvidence}</span></Show>
            <Show when={typeof entry.summary === 'string' || typeof entry.description === 'string'}>
              <p>{readable(entry.summary) || readable(entry.description) || unavailableEvidence}</p>
            </Show>
          </article>;
        }}</For>
      </section>}</For>
      <Show when={readable(data.cleanup)}>{text => <p>Reported cleanup: {text()}</p>}</Show>
    </div>;
  }
  // The compiled Dispatcher keeps its compatibility decision inside assessment;
  // its older read-only evidence projection is handled separately below.
  const assessment = record(data.assessment);
  if (assessment) {
    const classification = assessment.classification;
    const compatibility = readable(assessment.compatibility);
    const reasons = assessment.reasons;
    const gaps = assessment.gaps;
    const citations = assessment.citations;
    if (typeof classification !== 'string' || !['safe', 'unsafe', 'unknown'].includes(classification) || !compatibility
      || !Array.isArray(reasons) || reasons.length < 1 || reasons.length > 5
      || reasons.some(reason => !readable(reason)) || !Array.isArray(gaps) || gaps.length > 10
      || gaps.some(gap => !readable(gap)) || !Array.isArray(citations) || citations.length > 42) {
      return <p>Result format unavailable. Check the activity status before acting.</p>;
    }
    const checks = record(assessment.checks);
    return <div class="operator-activity-reports">
      <h5>Dispatcher assessment</h5>
      <Show when={readable(data.repository) && typeof data.pullRequest === 'number'
        && Number.isSafeInteger(data.pullRequest) && data.pullRequest > 0}>
        <p>{readable(data.repository)} · PR #{String(data.pullRequest)}</p>
      </Show>
      <p>Compatibility: {String(classification).toUpperCase()}</p>
      <p>{compatibility}</p>
      <For each={reasons}>{reason => <p>Reason: {readable(reason) || unavailableEvidence}</p>}</For>
      <For each={gaps}>{gap => <p>Unresolved: {readable(gap) || unavailableEvidence}</p>}</For>
      <Show when={checks && ['passing', 'failing', 'pending', 'unconfigured', 'unavailable'].includes(String(checks.state))}>
        <p>Checks {String(checks?.state)}</p>
      </Show>
      <For each={citations}>{citation => {
        const item = record(citation);
        if (!item || !['release', 'guide', 'config'].includes(String(item.kind))) {
          return <p>Evidence: {unavailableEvidence}</p>;
        }
        const source = item.kind === 'config' ? readable(item.ref) : readable(item.source);
        const quote = item.kind === 'config' ? null : readable(item.quote);
        return <p>Evidence ({String(item.kind)}): {source || unavailableEvidence}
          <Show when={item.kind !== 'config'}> · {quote || unavailableEvidence}</Show></p>;
      }}</For>
      <p>Compatibility assessment only — not merge authorization.</p>
    </div>;
  }
  if (record(data.evidence) || readable(data.summary) || readable(data.verdict) || readable(data.decision)) {
    const evidence = record(data.evidence);
    return <div class="operator-activity-reports">
      <h5>Dispatcher assessment</h5>
      <Show when={readable(data.repository) && typeof data.pullRequest === 'number'
        && Number.isSafeInteger(data.pullRequest) && data.pullRequest > 0}>
        <p>{readable(data.repository)} · PR #{String(data.pullRequest)}</p>
      </Show>
      <Show when={readable(data.summary)}>{text => <p>{text()}</p>}</Show>
      <Show when={readable(evidence?.bot)}>{text => <p>Observed author: {text()}</p>}</Show>
      <Show when={readable(data.verdict) || readable(data.decision)}>{text => <p>Conclusion: {text()}</p>}</Show>
      <Show when={evidence?.complete === false}><p>Evidence incomplete. No safety conclusion is implied.</p></Show>
      <Show when={evidence?.stale === true}><p>Evidence stale.</p></Show>
      <Show when={evidence?.truncated === true}><p>Evidence truncated.</p></Show>
      <Show when={evidence?.complete === true && evidence?.stale === false && evidence?.truncated === false}><p>Evidence collection complete.</p></Show>
    </div>;
  }
  if (data.code === 'CONDUCTOR_REVIEW_FAILED') return <p>Review failed. Check diagnostics for the last confirmed step.</p>;
  if (readable(data.code)) return <p>The Operator reported a failure. Check diagnostics for more information.</p>;
  return <p>Result format unavailable. Check the activity status before acting.</p>;
}

