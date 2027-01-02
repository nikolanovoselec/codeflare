import { z } from 'zod';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createLogger } from '../lib/logger';
import { dispatcherRefusalReasons, dispatcherRefusalDispositions, transportDiagnosticShape } from './dispatcher-refusal';

// Closed v2 display codes only. No private producer endpoint accepts these as facts.
const producerCodes = ['none', 'unknown', 'schema-validation', 'target-admission', 'persisted-target',
  'repository-scope', 'immutable-ref', 'discovery-incomplete', 'source-incomplete', 'source-http', 'source-redirect',
  'source-transport', 'source-format', 'source-secret', 'source-provenance', 'decision-missing', 'decision-conflict',
  'already-sealed', 'not-sealed', 'citation-provenance', 'upgrade-evidence', 'decisions-incomplete', 'receipt-unavailable',
  'capacity', 'result-size', 'merge-decision', 'comment-receipt', 'results-incomplete', 'effect-unknown',
  'effect-denied', 'provider-token-bound', 'provider-fetch', 'provider-http', 'runtime-shape'] as const;

export const boundaries = ['artifact', 'admission', 'construction', 'submission', 'scheduling', 'delivery', 'model',
  'inference-response', 'canonical-commit', 'tool', 'effect', 'recovery', 'settlement', 'continuation', 'fence',
  'release', 'platform', 'recorder'] as const;
export const reasonCodes = ['none', 'unclassified', 'artifact-unavailable', 'artifact-mismatch', 'admission-denied',
  'authority-expired', 'authority-denied', 'stale-drive', 'startup-failed', 'submission-failed', 'sse-json-invalid',
  'provider-failed', 'stream-failed', 'response-unusable', 'canonical-append-failed', 'tool-failed', 'effect-unknown',
  'settlement-failed', 'journal-unaccounted', 'continuation-not-ready', 'cancelled', 'deadline-expired', 'cleanup-failed',
  'capacity-exhausted', 'recorder-unavailable', 'platform-evidence-required', 'tool-json-invalid', 'model-input-invalid', 'journal-read-denied', 'profile-unavailable'] as const;
export const gaps = ['legacy-uncaptured', 'sdk-import-incomplete', 'platform-evidence-required', 'routine-evicted',
  'failure-overflow', 'terminal-overflow', 'oversized-record', 'invalid-record', 'error-truncated',
  'recorder-unavailable', 'source-unverified', 'logging-disabled'] as const;
const errorLoss = ['cause-cycle', 'cause-depth', 'message-truncated', 'stack-truncated', 'unsafe-error-access', 'uninspectable-throw'] as const;
const kinds = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ValidationError', 'TransportDenied', 'DefiniteEffectFailure', 'other'] as const;
/** Public pinned-SDK error types only; never retain response messages/details/meta. */
const sdkAdmissionTypes = ['invalid_request', 'invalid_json', 'unsupported_media_type', 'agent_instance_not_found',
  'agent_instance_exists', 'submission_conflict', 'conversation_record_invariant', 'attachment_integrity',
  'persisted_format_version_unsupported', 'internal_error', 'conversation_stream_store_failure', 'runtime_unavailable'] as const;
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const counter = z.number().int().nonnegative().safe();
/** Public SDK observations are not private SQL coordinates or a contiguous outbox. */
const publicSdkMetadataSchema = z.strictObject({
  kind: z.enum(['event', 'message', 'tool', 'data', 'settlement', 'history']),
  eventType: z.enum(['submission_queued', 'submission_running', 'submission_recovery', 'submission_settled',
    'turn_start', 'turn_request', 'turn', 'tool_start', 'tool', 'turn_messages']).optional(),
  eventIndex: counter.optional(), sdkTimestamp: z.string().datetime().optional(),
  attemptCount: counter.positive().optional(), maxAttempts: counter.positive().optional(),
  outcome: z.enum(['completed', 'failed', 'aborted']).optional(),
  recoveryOperation: z.enum(['materialize_submission', 'finalize_settlement', 'reconcile_submission', 'start_submission',
    'process_submission', 'reconcile_pass', 'enforce_deadline']).optional(),
  recoveryOutcome: z.enum(['deferred', 'agent_unavailable', 'attempt_cap_deferred', 'terminated']).optional(),
  messageDigest: digestSchema.optional(), turnDigest: digestSchema.optional(), toolCallDigest: digestSchema.optional(),
  nameDigest: digestSchema.optional(), offsetDigest: digestSchema.optional(), answeredByDigest: digestSchema.optional(),
  role: z.enum(['user', 'assistant', 'system']).optional(),
  purpose: z.enum(['user', 'assistant', 'dispatch', 'advisory', 'agent', 'compaction', 'compaction_prefix']).optional(),
  display: z.enum(['visible', 'hidden', 'diagnostic']).optional(),
  toolState: z.enum(['input-available', 'output-available', 'output-error']).optional(),
  dataPresent: z.boolean().optional(), errorPresent: z.boolean().optional(), durationMs: counter.optional(),
  stopReason: z.enum(['stop', 'length', 'toolUse', 'error', 'aborted', 'unknown']).optional(),
  recordsOmitted: counter.optional(), messageCount: counter.optional(), settlementCount: counter.optional(),
}).refine(value => (value.kind === 'event' ? value.eventType !== undefined && value.eventIndex !== undefined
  : value.eventType === undefined && value.eventIndex === undefined)
  && (value.eventType !== 'submission_running' || value.attemptCount !== undefined && value.maxAttempts !== undefined)
  && (value.attemptCount === undefined || value.maxAttempts === undefined || value.attemptCount <= value.maxAttempts)
  && (value.eventType !== 'submission_settled' && value.kind !== 'settlement' || value.outcome !== undefined));
export type PublicSdkMetadata = z.infer<typeof publicSdkMetadataSchema>;
export const bindingSchema = z.strictObject({ generation: counter, artifactDigest: digestSchema, inputDigest: digestSchema });
const sourceFrameSchema = z.strictObject({ repository: z.enum(['nikolanovoselec/codeflare',
  'nikolanovoselec/codeflare-operator-dispatcher', 'withastro/flue', 'cloudflare/agents']),
  commit: z.string().regex(/^[a-f0-9]{40}$/), path: z.string().min(1).max(512).regex(/^[A-Za-z0-9_@./~-]+$/)
    .refine(path => !path.startsWith('/') && path.split('/').every(part => part && part !== '.' && part !== '..')),
  line: counter.min(1), column: counter, kind: z.enum(['originating', 'catching', 'patch-boundary']) });
const sourceSchema = z.strictObject({ package: z.enum(['codeflare', '@codeflare/operator-dispatcher', '@flue/runtime', 'agents', 'cloudflare']),
  boundary: z.enum(boundaries), baseVersion: z.string().max(128).nullable(), patchSetDigest: digestSchema.nullable(),
  status: z.enum(['verified', 'partial', 'unavailable']), frames: z.array(sourceFrameSchema).max(4) });
const causeSchema = z.strictObject({ kind: z.enum(kinds), messageDigest: digestSchema.nullable(), stackDigest: digestSchema.nullable() });
/** Closed projection of Root's SDK classification; never vendor text or auth bodies. */
export const sdkServiceFailureSchema = z.strictObject({
  sdkCode: z.enum(['model_source', 'model_validation', 'provider', 'stream', 'auth', 'oauth']).nullable(),
  sdkStage: z.enum(['refresh', 'derivation']).nullable(),
  httpStatus: z.number().int().min(400).max(599).nullable(),
  oauthError: z.enum(['invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client',
    'unsupported_grant_type', 'invalid_scope']).nullable(),
  exceptionCategory: z.enum(['unknown', 'error', 'timeout', 'abort']), requestAborted: z.boolean(),
  wrapperStatus: z.union([z.literal(403), z.literal(409), z.literal(413)]),
}).refine(value => (!value.sdkStage || value.sdkCode === 'oauth')
  && (!value.oauthError || value.sdkStage === 'refresh' && value.httpStatus !== null));
export type SdkServiceFailure = z.infer<typeof sdkServiceFailureSchema>;
/** Root-owned collection refusal, never supplied by SDK envelopes or child reports. */
const journalFailureSchema = z.strictObject({
  gate: z.enum(['final-binding', 'operation-binding', 'terminal-binding', 'disposition-coverage',
    'read-coverage', 'mutation-kind', 'mutation-coverage', 'unresolved-count']),
  operationDigest: digestSchema.optional(), unresolved: counter, inspectedUnresolved: counter,
  phase: z.enum(['discovery', 'target', 'final', 'single']), phaseIndex: counter.nullable(),
});
export type JournalFailure = z.infer<typeof journalFailureSchema>;
export const errorSchema = z.strictObject({ ...causeSchema.shape,
  publicCode: z.enum([...producerCodes, 'journal-unaccounted']).nullable(), causes: z.array(causeSchema).max(3), loss: z.array(z.enum(errorLoss)).max(6),
  fingerprintScope: z.enum(['full', 'bounded', 'unavailable']), ...transportDiagnosticShape,
  admissionType: z.enum(sdkAdmissionTypes).optional(), sdkService: sdkServiceFailureSchema.optional(), journal: journalFailureSchema.optional() });
export const correlationSchema = z.strictObject({ taskId: counter.optional(), toolCallDigest: digestSchema.optional(),
  logicalOrdinal: counter.optional(), hostAttemptIndex: counter.optional(),
  chargedOrdinal: counter.optional(), sdkAttemptDigest: digestSchema.optional(), submissionDigest: digestSchema.optional(),
  deliveryDigest: digestSchema.optional(), requestDigest: digestSchema.optional(), responseDigest: digestSchema.optional(),
  rootDigest: digestSchema.optional(), streamIncarnationDigest: digestSchema.optional(), sdkBatchSequence: counter.optional(),
  sdkProducerEpoch: counter.optional(), sdkProducerSequence: counter.optional(), sdkRecordIndex: counter.optional() });
const diagnosticStep = z.strictObject({ name: z.enum(['credential-read', 'policy-check', 'network', 'parse',
  'settings-read', 'settings-parse', 'settings-final-guard', 'grant-check', 'application-plan', 'journal-lookup',
  'model-input', 'tool-json', 'trigger', 'package', 'collection', 'cleanup']),
  durationMs: counter.optional(), elapsedMs: counter.optional(), reason: z.enum(['local-timeout', 'denied', 'unavailable']).optional(),
  boundary: z.enum(['before-r2', 'response-body']).optional(), status: z.number().int().min(100).max(599).optional(),
  upstreamDigest: digestSchema.optional() });
export type DiagnosticStep = z.infer<typeof diagnosticStep>;
/** The child can describe its own failure only. Status and elapsed time are
 * measured by the host. A missing or inconsistent report is not a cause. */
const childFailureSchema = z.strictObject({
  reason: z.enum(['handler-error', 'syntax-error', 'type-error', 'range-error', 'result-serialization', 'transport-denied',
    'effect-unknown', 'capacity-exceeded', 'invalid-step', 'handler-unavailable', 'unclassified-response']),
  status: z.number().int().min(300).max(599), durationMs: counter,
}).refine(({ reason, status }) => reason === 'unclassified-response' || (reason === 'invalid-step' ? [400, 404, 415].includes(status)
  : reason === 'transport-denied' || reason === 'handler-unavailable' ? status === 403
    : reason === 'effect-unknown' ? status === 409 : status === 422));
export type ChildFailure = z.infer<typeof childFailureSchema>;
export function childResponseFailure(response: Response, started: number): ChildFailure | undefined {
  const status = response.status;
  if (status < 300 || status > 599) return;
  const durationMs = Math.max(0, Date.now() - started);
  try {
    const reason = response.headers.get('x-codeflare-dispatcher-failure');
    if (reason && reason.length <= 32) {
      const parsed = childFailureSchema.safeParse({ reason, status, durationMs });
      if (parsed.success) return parsed.data;
    }
  } catch { /* An unreadable child hint cannot replace its actual response. */ }
  return { reason: 'unclassified-response', status, durationMs };
}
function matchesChildFailure(value: { boundary: string; code: string; correlation: z.infer<typeof correlationSchema>;
  step?: DiagnosticStep; childFailure?: ChildFailure }, transport?: Pick<ErrorMetadata, 'transportStatus' | 'transportReason' | 'transportDisposition'>) {
  return !value.childFailure || !!transport && value.childFailure.status === transport.transportStatus
    && !transport.transportReason && !transport.transportDisposition
    && value.correlation.logicalOrdinal == null && !value.correlation.requestDigest && !value.correlation.responseDigest
    && (value.boundary === 'tool' && value.code === 'tool-failed' && !!value.correlation.taskId && !value.step
      || value.boundary === 'continuation' && value.code === 'continuation-not-ready' && value.step?.name === 'application-plan');
}
/** A failed protected GET can have a completed (immutable refusal) journal slot. */
export const sourceFailureSchema = z.strictObject({ service: z.enum(['github', 'http']),
  publicCode: z.enum(['source-transport', 'source-incomplete', 'source-secret']), transportStatus: z.literal(422),
  operationId: z.string().regex(/^o-(0|[1-9][0-9]*)-[a-f0-9]{64}$/), timestamp: counter, durationMs: counter });
export type SourceFailure = z.infer<typeof sourceFailureSchema>;
function matchesSourceFailure(value: { generation: number; boundary: string; code: string; correlation: z.infer<typeof correlationSchema>;
  cause?: SourceFailure }) {
  return !value.cause || value.boundary === 'effect' && value.code === 'tool-failed'
    && value.correlation.logicalOrdinal !== undefined && !!value.correlation.requestDigest
    && value.cause.operationId.startsWith(`o-${value.generation}-`);
}
/** Essential, parent-only failure. Neither child data nor an optional SDK report may supply it. */
export const handoff = z.strictObject({ boundary: z.enum(boundaries), correlation: correlationSchema, replayed: z.boolean().optional() });
export const dispatcherFunctionalFailure = z.strictObject({ generation: counter, ...handoff.shape,
  code: z.enum(reasonCodes), step: diagnosticStep.optional(),
  previousSuccess: handoff.optional(), disposition: z.literal('recovered').optional(), sdkService: sdkServiceFailureSchema.optional(),
  reason: z.enum(['model_error', 'faulted']).optional(), cause: sourceFailureSchema.optional(), childFailure: childFailureSchema.optional(),
  ...transportDiagnosticShape,
}).refine(matchesSourceFailure).refine(value => !value.childFailure || !value.sdkService && !value.reason && matchesChildFailure(value, value));
export type DispatcherFunctionalFailure = z.infer<typeof dispatcherFunctionalFailure>;
const preparationSchema = z.strictObject({ step: z.enum(['parse', 'capability']),
  failureClass: z.enum(['body-limit', 'invalid-json', 'invalid-wire', 'request-denied', 'authority-denied']),
  route: z.enum(['inference', 'source', 'github-read', 'github-comment', 'github-merge', 'receipt', 'resolve', 'unknown']),
  byteLimit: counter.positive().optional(), observedBytesLowerBound: counter.positive().optional(),
}).refine(value => (value.step === 'capability') === (value.failureClass === 'authority-denied')
  && (value.failureClass === 'body-limit'
    ? value.byteLimit !== undefined && value.observedBytesLowerBound !== undefined && value.observedBytesLowerBound > value.byteLimit
    : value.byteLimit === undefined && value.observedBytesLowerBound === undefined));
export type DiagnosticPreparation = z.infer<typeof preparationSchema>;
export const eventSchema = z.strictObject({ kind: z.literal('event'), id: z.string().regex(/^e-[1-9][0-9]*$/), sequence: counter.min(1),
  generation: counter, timestamp: counter, owner: z.enum(['host', 'sdk', 'producer', 'platform', 'recorder']),
  boundary: z.enum(boundaries), outcome: z.enum(['started', 'accepted', 'applied', 'committed', 'completed', 'failed', 'recovered', 'unknown', 'released', 'suppressed']),
  code: z.enum(reasonCodes), evidence: z.enum(['observed', 'unavailable']), origin: z.enum(['originating', 'catching', 'state-transition']),
  correlation: correlationSchema, source: sourceSchema, error: errorSchema.optional(), preparation: preparationSchema.optional(),
  publicSdk: publicSdkMetadataSchema.optional(), step: diagnosticStep.optional(), cause: sourceFailureSchema.optional(),
  childFailure: childFailureSchema.optional(),
  capsuleId: z.string().regex(/^(f-[1-9][0-9]*|t-[0-9]+)$/).optional()
}).refine(record => record.id === `e-${record.sequence}` && record.boundary === record.source.boundary
  && (!record.step || record.owner === 'host')
  && (!record.childFailure || record.owner === 'host' && record.source.package === 'codeflare' && record.origin === 'catching'
    && record.evidence === 'observed' && record.outcome === 'failed' && !record.preparation && !record.error?.publicCode
    && matchesChildFailure(record, record.error))
  && (!record.cause || record.owner === 'host' && record.origin === 'originating' && record.outcome === 'failed'
    && matchesSourceFailure(record))
  && (!record.publicSdk || record.owner === 'sdk' && record.source.package === '@flue/runtime'
    && record.source.patchSetDigest === null && record.source.status === 'partial' && record.source.frames.length === 0
    && record.correlation.sdkAttemptDigest === undefined && record.correlation.sdkBatchSequence === undefined
    && record.correlation.sdkProducerEpoch === undefined && record.correlation.sdkProducerSequence === undefined
    && record.correlation.sdkRecordIndex === undefined)
  && (record.code !== 'journal-unaccounted' || record.owner === 'host' && record.boundary === 'settlement')
  && (!record.error?.journal || record.owner === 'host' && record.boundary === 'settlement' && record.code === 'journal-unaccounted'
    && record.error.publicCode === 'journal-unaccounted')
  && (!record.error?.sdkService || record.owner === 'host' && record.boundary === 'model' && record.outcome === 'failed')
  && (!record.preparation || record.owner === 'host' && record.outcome === 'failed'
    && (record.preparation.step === 'parse' ? record.boundary === 'tool' && record.code === 'tool-failed'
      : record.boundary === 'admission' && (record.code === 'authority-denied' || record.code === 'platform-evidence-required'))));
export type DiagnosticEvent = z.infer<typeof eventSchema>;
export type DiagnosticBinding = z.infer<typeof bindingSchema>;
export type ErrorMetadata = z.infer<typeof errorSchema>;
export type Boundary = typeof boundaries[number];
export type ReasonCode = typeof reasonCodes[number];
export type Correlation = z.infer<typeof correlationSchema>;
export type DiagnosticSource = z.infer<typeof sourceSchema>;
export const hashDiagnostic = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
type ActivityRpcCheckpoint = 'constructor-migration' | 'agent-initialized' | 'plan-entered' | 'admission-read-completed';
const receiverCheckpoints = new WeakMap<DurableObjectState, Set<ActivityRpcCheckpoint>>();

/** Native receiver correlation only; never retain its opaque ID or user-supplied name. */
export const activityRpcReceiverDigest = (id: DurableObjectId): string =>
  hashDiagnostic(JSON.stringify(['operator-activity-rpc-receiver:v1', id.toString()]));

/** At most four best-effort attempts per cold receiver; no durable state or execution authority. */
export function recordActivityRpcCheckpoint(ctx: DurableObjectState, checkpoint: ActivityRpcCheckpoint): void {
  try {
    let seen = receiverCheckpoints.get(ctx);
    if (!seen) { seen = new Set(); receiverCheckpoints.set(ctx, seen); }
    if (seen.has(checkpoint)) return;
    seen.add(checkpoint);
    createLogger('operator-activity').info('Operator Activity receiver checkpoint', {
      checkpoint, receiverDigest: activityRpcReceiverDigest(ctx.id),
    });
  } catch { /* Diagnostics cannot replace constructor, storage or RPC outcomes. */ }
}
export const canonicalDiagnostic = (value: unknown): string => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export const diagnosticBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');
export function encodeOpaque(value: string): string { return Buffer.from(value, 'utf8').toString('base64url'); }
export function decodeOpaque(value: string, limit: number): string {
  if (!value || value.length > limit || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid encoding');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) throw new Error('Invalid encoding');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
}
/** Snapshot only own data descriptors. Never call arbitrary toString, message/stack/cause getters. */
function captureDiagnosticErrorInternal(original: unknown): ErrorMetadata {
  const loss = new Set<typeof errorLoss[number]>();
  const seen = new Set<object>();
  const transport: Pick<ErrorMetadata, 'transportStatus' | 'transportReason' | 'transportDisposition' | 'admissionType'> = {};
  const descriptor = (value: object, key: string): unknown => {
    try { const field = Object.getOwnPropertyDescriptor(value, key);
      if (field && !('value' in field)) loss.add('unsafe-error-access');
      return field && 'value' in field ? field.value : undefined;
    } catch { loss.add('unsafe-error-access'); return undefined; }
  };
  const fingerprint = (value: unknown, field: 'message' | 'stack'): string | null => {
    if (typeof value !== 'string') return null;
    // Slice before encoding: allocation/CPU is bounded even for enormous strings.
    const bytes = Buffer.from(value.slice(0, 8192), 'utf8');
    if (bytes.length > 8192 || value.length > 8192) loss.add(`${field}-truncated`);
    return hashDiagnostic(bytes.subarray(0, 8192));
  };
  const inspect = (value: unknown): z.infer<typeof causeSchema> => {
    let kind: ErrorMetadata['kind'] = 'other';
    try {
      kind = value instanceof TypeError ? 'TypeError' : value instanceof RangeError ? 'RangeError'
        : value instanceof SyntaxError ? 'SyntaxError' : value instanceof Error ? 'Error' : 'other';
    } catch { loss.add('unsafe-error-access'); }
    if (value !== null && typeof value === 'object') {
      const name = descriptor(value, 'name');
      if (kind === 'Error' && kinds.includes(name as typeof kinds[number])) kind = name as typeof kinds[number];
      if (!Object.keys(transport).length) {
        const status = descriptor(value, 'transportStatus');
        const reason = descriptor(value, 'transportReason');
        const disposition = descriptor(value, 'transportDisposition');
        const admissionType = descriptor(value, 'admissionType');
        if (typeof status === 'number' && Number.isInteger(status) && status >= 300 && status <= 599) transport.transportStatus = status;
        if (typeof admissionType === 'string' && sdkAdmissionTypes.includes(admissionType as typeof sdkAdmissionTypes[number])) {
          transport.admissionType = admissionType as typeof sdkAdmissionTypes[number];
        }
        if (typeof reason === 'string' && dispatcherRefusalReasons.includes(reason as typeof dispatcherRefusalReasons[number])) {
          transport.transportReason = reason as typeof dispatcherRefusalReasons[number];
        }
        if (typeof disposition === 'string' && dispatcherRefusalDispositions.includes(disposition as typeof dispatcherRefusalDispositions[number])) {
          transport.transportDisposition = disposition as typeof dispatcherRefusalDispositions[number];
        }
      }
      return { kind, messageDigest: fingerprint(descriptor(value, 'message'), 'message'), stackDigest: fingerprint(descriptor(value, 'stack'), 'stack') };
    }
    if (typeof value === 'bigint' && (value > 18446744073709551615n || value < -18446744073709551615n)) {
      loss.add('uninspectable-throw'); return { kind, messageDigest: null, stackDigest: null };
    }
    if (['string', 'number', 'boolean', 'undefined', 'bigint'].includes(typeof value) || value === null) {
      return { kind, messageDigest: fingerprint(String(value), 'message'), stackDigest: null };
    }
    loss.add('uninspectable-throw'); return { kind, messageDigest: null, stackDigest: null };
  };
  const root = inspect(original);
  const causes: ErrorMetadata['causes'] = [];
  let value = original;
  if (value !== null && typeof value === 'object') seen.add(value);
  for (let index = 0; value !== null && typeof value === 'object'; index++) {
    const cause = descriptor(value, 'cause');
    if (cause === undefined) break;
    if (cause !== null && typeof cause === 'object' && seen.has(cause)) { loss.add('cause-cycle'); break; }
    if (index === 3) { loss.add('cause-depth'); break; }
    causes.push(inspect(cause)); value = cause;
    if (value !== null && typeof value === 'object') seen.add(value);
  }
  return { ...root, ...transport, publicCode: null, causes, loss: [...loss], fingerprintScope:
    root.messageDigest === null && root.stackDigest === null ? 'unavailable' : loss.size ? 'bounded' : 'full' };
}

/** Source callbacks cannot throw a replacement error, including sanitizer/hash/access failures. */
export function captureError(original: unknown): ErrorMetadata {
  try { return captureDiagnosticErrorInternal(original); }
  catch { return { kind: 'other', publicCode: null, messageDigest: null, stackDigest: null, causes: [],
    loss: ['unsafe-error-access', 'uninspectable-throw'], fingerprintScope: 'unavailable' }; }
}

export const hostSource = (boundary: Boundary): DiagnosticSource => ({ package: 'codeflare', boundary,
  baseVersion: null, patchSetDigest: null, status: 'unavailable', frames: [] });
