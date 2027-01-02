import { createHash } from 'node:crypto';
import type { Message, ToolCall } from '@earendil-works/pi-ai';
import type { Correlation, DiagnosticEvent, DiagnosticStep } from './dispatcher-diagnostics-wire';

// A numeric submission, provider tool ID, timestamp or ordinal alone is never a join key.
function sameAssessment(a: Correlation, b: Correlation) {
  return !!a.rootDigest && a.rootDigest === b.rootDigest && a.deliveryDigest === b.deliveryDigest
    && a.submissionDigest === b.submissionDigest && !!(a.deliveryDigest || a.submissionDigest);
}
// Only the trusted Flue callback supplies this coordinate; raw provider IDs
// never enter the journal. This is supplementary to the receipt and Pi task.
export const toolCallDigest = (id: string, name: string) =>
  createHash('sha256').update(JSON.stringify([id, name])).digest('hex');

/** Called only after matching the preceding assistant to its committed model slot.
 * A tool may return arbitrary text, but cannot set Pi's error bit. A multi-call
 * turn or an unmatched receipt does not identify a particular journal read. */
export function piToolHandoff(scope: Correlation, last: Pick<DiagnosticEvent, 'boundary' | 'correlation'> | undefined,
  calls: ToolCall[], messages: Message[]) {
  const result = messages[0];
  if (!scope.submissionDigest || !scope.deliveryDigest || last?.boundary !== 'effect' || !sameAssessment(scope, last.correlation)
    || !last.correlation.taskId || last.correlation.logicalOrdinal === undefined || !last.correlation.responseDigest
    || calls.length !== 1 || messages.length !== 1 || result?.role !== 'toolResult'
    || result.toolName !== calls[0].name || result.toolCallId !== calls[0].id
    || last.correlation.toolCallDigest !== toolCallDigest(result.toolCallId, result.toolName)) return;
  if (result.isError === false) return 'accepted';
  const block = result.content[0];
  if (result.isError === true && result.content.length === 1 && block?.type === 'text'
    && block.text === '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>') return 'tool-json-invalid';
}

export function recovers(failed: DiagnosticEvent, later: DiagnosticEvent) {
  if (later.generation !== failed.generation || later.sequence <= failed.sequence || later.boundary !== failed.boundary) return false;
  if (failed.boundary === 'release' && failed.code === 'cleanup-failed') return later.outcome === 'completed';
  if (later.outcome !== 'recovered') return false;
  const a = failed.correlation, b = later.correlation;
  // A journal slot can have delivery evidence but no retained SDK coordinates.
  // Match that exact host operation, not a nearby successful read.
  const resolvedWrite = failed.boundary === 'effect' && failed.code === 'effect-unknown'
    && failed.owner === 'host' && later.owner === 'host' && a.logicalOrdinal !== undefined && !!a.requestDigest
    && !!a.deliveryDigest && a.deliveryDigest === b.deliveryDigest && a.rootDigest === b.rootDigest && a.submissionDigest === b.submissionDigest;
  return (resolvedWrite || sameAssessment(a, b)) && (a.logicalOrdinal !== undefined || a.taskId !== undefined || !!a.sdkAttemptDigest
    || failed.boundary === 'submission' || failed.boundary === 'settlement')
    && (['logicalOrdinal', 'taskId', 'toolCallDigest', 'sdkAttemptDigest', 'requestDigest', 'hostAttemptIndex'] as const).every(key => a[key] === b[key]);
}

const progress = new Set(['artifact', 'admission', 'model', 'inference-response', 'canonical-commit', 'tool', 'effect', 'submission', 'delivery', 'continuation', 'settlement']);
export const confirmedHandoff = (event: DiagnosticEvent) => progress.has(event.boundary) && event.evidence === 'observed'
  && ['accepted', 'applied', 'committed', 'completed', 'recovered'].includes(event.outcome);
export const failedHandoff = (event: DiagnosticEvent) => event.evidence === 'observed'
  && (event.outcome === 'failed' || event.code === 'effect-unknown') && event.code !== 'platform-evidence-required';
export const missingHandoff = (event: DiagnosticEvent) => event.evidence === 'unavailable'
  || event.code === 'platform-evidence-required' || event.outcome === 'unknown' && (event.code === 'continuation-not-ready' || event.code === 'submission-failed');

export function lastDiagnostic(records: DiagnosticEvent[], matches: (event: DiagnosticEvent) => boolean) {
  for (let index = records.length - 1; index >= 0; index--) {
    if (matches(records[index])) return records[index];
  }
}

/** Ordered, validated recorder metadata. The caller includes the pinned first incident
 * and its predecessor. Neither stream events nor reports certify settlement. */
export function explainHandoffs(records: DiagnosticEvent[]) {
  const first = records.find(failedHandoff);
  const missing = records.find(missingHandoff);
  const before = (event?: DiagnosticEvent) => lastDiagnostic(records, row => (!event || row.sequence < event.sequence) && confirmedHandoff(row));
  const previous = before(first);
  const beforeGap = before(missing);
  const gap = missing && { id: missing.id, boundary: missing.boundary, correlation: missing.correlation,
    ...(beforeGap ? { previousSuccess: { id: beforeGap.id, boundary: beforeGap.boundary, correlation: beforeGap.correlation } } : {}) };
  const confirmed = before(!first || missing && missing.sequence < first.sequence ? missing : first);
  const last = lastDiagnostic(records, confirmedHandoff);
  const failures = records.filter(failedHandoff);
  // An outer catch describes the wrapper, not a second originating failure.
  let failure = lastDiagnostic(failures, event => event.origin !== 'catching' || event.code !== 'settlement-failed') ?? failures.at(-1);
  if (failure?.code === 'settlement-failed') {
    const wrapper = failure;
    const prior = lastDiagnostic(failures, event => event.sequence < wrapper.sequence);
    if (prior && (prior.childFailure || prior.cause || prior.error?.transportReason) && prior.generation === wrapper.generation
      && sameAssessment(prior.correlation, wrapper.correlation)
      && !records.some(row => row.sequence > prior.sequence && row.sequence < wrapper.sequence && confirmedHandoff(row))) failure = prior;
  }
  const recovered = first && records.some(event => recovers(first, event));
  const disposition = recovered ? 'recovered' : !first || !last || last.sequence <= first.sequence ? 'unresolved'
    : first.generation === last.generation && sameAssessment(first.correlation, last.correlation)
      && (['taskId', 'logicalOrdinal', 'hostAttemptIndex'] as const).every(key => first.correlation[key] === undefined
        || last.correlation[key] === undefined || last.correlation[key] === first.correlation[key]) ? 'continued' : 'unrelated';
  const firstFailure = first && { id: first.id, generation: first.generation, boundary: first.boundary, code: first.code,
    correlation: first.correlation, disposition, ...(first.cause ? { cause: first.cause } : {}),
    ...(first.childFailure ? { childFailure: first.childFailure, transportStatus: first.childFailure.status,
      ...(first.step ? { step: first.step } : {}) } : {}),
    ...(previous ? { previousSuccess: { id: previous.id, boundary: previous.boundary,
      correlation: previous.correlation } } : {}) };
  const stages = records.flatMap(row => row.step ? [{ id: row.id, ...row.step, durationMs: row.step.durationMs ?? null,
    outcome: row.outcome, correlation: row.correlation, causeId: null }] : []);
  return { firstFailure, failure, confirmed, last, stages, missing, missingHandoff: gap,
    unresolvedEffects: failures.filter(event => event.code === 'effect-unknown' && !records.some(row => recovers(event, row)))
      .slice(0, 8).map(({ id, correlation }) => ({ id, correlation })) };
}

interface PlatformBinding {
  activityId: string; generation: number; serviceDigest: string; revisionDigest: string; traceDigest?: string; requestDigest?: string;
}
export interface PlatformEvidence {
  target: PlatformBinding & { eventId: string };
  events: Array<Partial<PlatformBinding> & { timestamp: number; actor?: string; outcome?: string }>;
}
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
/** Only trusted, independently bound platform evidence may reach this function.
 * No timestamp joins, caller claims, log parsing or privileged lookups. */
export function matchPlatformEvidence(activityId: string, generation: number, eventId?: string, platform?: PlatformEvidence) {
  const unavailable = (gap: string) => ({ status: 'unavailable' as const, gap });
  if (!eventId || !platform?.events.length) return unavailable('missing');
  const { target, events } = platform;
  if (target.eventId !== eventId || target.activityId !== activityId || target.generation !== generation) return unavailable('execution-mismatch');
  if (!digest(target.serviceDigest) || !digest(target.revisionDigest) || !digest(target.requestDigest) && !digest(target.traceDigest)) {
    return unavailable('missing');
  }
  let matches = events.filter(row => row.activityId !== undefined || row.generation !== undefined);
  if (!matches.length) return unavailable('timestamp-only');
  matches = matches.filter(row => row.activityId === activityId && row.generation === generation);
  if (!matches.length) return unavailable('execution-mismatch');
  matches = matches.filter(row => row.serviceDigest === target.serviceDigest);
  if (!matches.length) return unavailable('service-mismatch');
  matches = matches.filter(row => row.revisionDigest === target.revisionDigest);
  if (!matches.length) return unavailable('revision-mismatch');
  matches = matches.filter(row => (digest(target.traceDigest) && row.traceDigest === target.traceDigest
    || digest(target.requestDigest) && row.requestDigest === target.requestDigest)
    && (!row.traceDigest || !target.traceDigest || row.traceDigest === target.traceDigest)
    && (!row.requestDigest || !target.requestDigest || row.requestDigest === target.requestDigest));
  if (!matches.length) return unavailable(target.traceDigest ? 'trace-mismatch' : 'request-mismatch');
  const { actor, outcome } = matches[0];
  if (matches.some(row => row.actor !== actor || row.outcome !== outcome)) return unavailable('conflicting');
  if (actor !== 'Worker' && actor !== 'OperatorActivity' && actor !== 'FlueOperatorAgent' && actor !== 'child-isolate'
    || outcome !== 'exceededMemory' && outcome !== 'exceededCpu' && outcome !== 'reset') return unavailable('missing');
  return { status: 'matched' as const, eventId, actor, outcome };
}

// A process-wide report is not bound to a particular Activity. Never forward
// the thrown value, cause chain, task, extension, conversation or message.
const kinds = new Set(['storage_failed', 'task_faulted', 'task_interrupted', 'migration_failed', 'task_outdated',
  'task_error', 'extension_error', 'host_error', 'listener_error']);
export function safeBackgroundReport(report: unknown, emit: (kind: string) => void) {
  try {
    const kind = report && typeof report === 'object' && Object.getOwnPropertyDescriptor(report, 'kind')?.value;
    emit(typeof kind === 'string' && kinds.has(kind) ? kind : 'unclassified');
  } catch { /* No fallback rendering of the original report. */ }
}

export type StepObserver = (step: DiagnosticStep, outcome: 'failed' | 'completed') => void;
export async function measuredStep<T>(observe: StepObserver | undefined, name: DiagnosticStep['name'],
  run: () => T | Promise<T>, details?: (value: T) => Partial<DiagnosticStep>) {
  if (!observe) return run();
  const start = Date.now();
  const elapsed = () => Math.max(0, Date.now() - start);
  try {
    const value = await run();
    try { observe({ ...details?.(value), name, durationMs: elapsed() }, 'completed'); } catch { /* Optional metadata. */ }
    return value;
  } catch (error) {
    try {
      const step: DiagnosticStep = { name, durationMs: elapsed() };
      if (name.startsWith('settings-') && error instanceof Error) {
        const cause = Object.getOwnPropertyDescriptor(error, 'cause')?.value;
        if (cause && typeof cause === 'object') {
          const field = (key: string) => Object.getOwnPropertyDescriptor(cause, key)?.value;
          const boundary = field('boundary'), aggregate = field('elapsedMs');
          if (field('category') === 'local-timeout' && (boundary === 'before-r2' || boundary === 'response-body')
            && Number.isSafeInteger(aggregate) && aggregate >= 0) {
            Object.assign(step, { reason: 'local-timeout', boundary, elapsedMs: aggregate });
          }
        }
      }
      observe(step, 'failed');
    } catch { /* Never replace the originating error. */ }
    throw error;
  }
}
