import type { OperatorActivityDetail, OperatorActivitySummary } from '../api/operator-activities';
import { ApiError } from '../api/fetch-helper';

type Run = Pick<OperatorActivitySummary, 'executionStatus' | 'cleanupStatus' | 'resultSummary'>;

// A projection may predate the optional counts. Only a recognized, bounded
// detail report can fill that gap. Never infer zero from an absent report.
export function reportedImpact(run: OperatorActivityDetail) {
  if (run.resultSummary) return run.resultSummary;
  const report = run.result;
  if (!report || typeof report !== 'object' || !('repository' in report) || typeof report.repository !== 'string'
    || !('results' in report) || !Array.isArray(report.results) || report.results.length > 1024) return;
  const counts = { assessed: report.results.length, merged: 0, notMerged: 0, deferred: 0, unknown: 0 };
  for (const item of report.results) {
    if (item?.outcome === 'MERGED') counts.merged++;
    else if (item?.outcome === 'NOT_MERGED') counts.notMerged++;
    else if (item?.outcome === 'DEFERRED') counts.deferred++;
    else counts.unknown++;
  }
  return counts;
}

export function cleanupLabel(run: Pick<OperatorActivitySummary, 'cleanupStatus' | 'cleanupEvidence'>) {
  switch (run.cleanupEvidence) {
    case 'shared-flue-no-release-ack':
      return 'unconfirmed — shared Flue provides no per-run release confirmation. Check the assessment outcome in diagnostics without rerunning.';
    case 'owned-session-stopped': return 'Owned session stop confirmed';
    case 'assessment-aborted': return 'Assessment abort confirmed; physical stop unconfirmed';
    case 'not-started': return 'No runtime was started';
    default:
      if (run.cleanupStatus === 'unknown') {
        return 'unconfirmed — this record has no stop or release acknowledgement. Check diagnostics for cleanup events without rerunning.';
      }
      return run.cleanupStatus === 'released' ? 'SDK release confirmed' : run.cleanupStatus;
  }
}

export function runOutcome(run: Run, counts = run.resultSummary) {
  switch (run.executionStatus) {
    case 'unknown': return 'Blocked';
    case 'cancel-requested': return run.cleanupStatus === 'stopped' || run.cleanupStatus === 'released' ? 'Stopped' : 'In progress';
    case 'queued': case 'waiting': case 'running': return 'In progress';
    case 'failed': return 'Failed';
    case 'completed':
      if (!counts || !counts.deferred && !counts.unknown) return 'Finished';
      return counts.merged || counts.notMerged ? 'Partial success' : 'Blocked';
  }
}

export function needsReview(run: OperatorActivitySummary) {
  return run.attention || !!run.authFailure || ['Partial success', 'Failed', 'Blocked'].includes(runOutcome(run));
}

// Do not retain on an authority, identity, schema or binding error.
export function transientRunRead(cause: unknown) {
  return cause instanceof TypeError || cause instanceof ApiError && [408, 429, 500, 502, 503, 504].includes(cause.status);
}
