import { z } from 'zod';

// REQ-OPERATOR-084 AC1: closed public metadata contract, deliberately independent
// of the private runtime envelope and backend's Zod instance.
const integer = z.number().int().nonnegative().safe();
const positive = integer.positive();
const timestamp = z.number().int().safe().min(-8_640_000_000_000_000).max(8_640_000_000_000_000);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const activityId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const eventId = z.string().max(18).regex(/^e-[1-9][0-9]*$/)
  .refine(value => Number.isSafeInteger(Number(value.slice(2))));
const operationId = z.string().max(83).regex(/^o-(?:0|[1-9][0-9]*)-[a-f0-9]{64}$/)
  .refine(value => Number.isSafeInteger(Number(value.split('-')[1])));
export const diagnosticRecordIdSchema = z.union([eventId, operationId]);
const capsuleId = z.string().max(18).regex(/^(?:f-[1-9][0-9]*|t-(?:0|[1-9][0-9]*))$/)
  .refine(value => Number.isSafeInteger(Number(value.slice(2))));
const withinBytes = (value: unknown, limit: number) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= limit;
export const diagnosticCursorSchema = z.string().min(1).max(4096).regex(/^[A-Za-z0-9_-]+$/);
export const diagnosticBoundarySchema = z.enum(['artifact', 'admission', 'construction', 'submission', 'scheduling',
  'delivery', 'model', 'inference-response', 'canonical-commit', 'tool', 'effect', 'recovery', 'settlement',
  'continuation', 'fence', 'release', 'platform', 'recorder']);
const reason = z.enum(['none', 'unclassified', 'artifact-unavailable', 'artifact-mismatch', 'admission-denied',
  'authority-expired', 'authority-denied', 'stale-drive', 'startup-failed', 'submission-failed', 'sse-json-invalid',
  'provider-failed', 'stream-failed', 'response-unusable', 'canonical-append-failed', 'tool-failed', 'effect-unknown',
  'settlement-failed', 'journal-unaccounted', 'continuation-not-ready', 'cancelled', 'deadline-expired', 'cleanup-failed', 'capacity-exhausted',
  'recorder-unavailable', 'platform-evidence-required', 'tool-json-invalid', 'model-input-invalid', 'journal-read-denied', 'profile-unavailable']);
const gap = z.enum(['legacy-uncaptured', 'sdk-import-incomplete', 'platform-evidence-required', 'routine-evicted',
  'failure-overflow', 'terminal-overflow', 'oversized-record', 'invalid-record', 'error-truncated',
  'recorder-unavailable', 'source-unverified', 'logging-disabled']);
const errorLoss = z.enum(['cause-cycle', 'cause-depth', 'message-truncated', 'stack-truncated',
  'unsafe-error-access', 'uninspectable-throw']);
const errorKind = z.enum(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ValidationError', 'TransportDenied',
  'DefiniteEffectFailure', 'other']);
// Existing public producer/domain codes, not arbitrary Error.message values.
const publicCode = z.enum(['none', 'unknown', 'schema-validation', 'target-admission', 'persisted-target',
  'repository-scope', 'immutable-ref', 'discovery-incomplete', 'source-incomplete', 'source-http', 'source-redirect',
  'source-transport', 'source-format', 'source-secret', 'source-provenance', 'decision-missing', 'decision-conflict',
  'already-sealed', 'not-sealed', 'citation-provenance', 'upgrade-evidence', 'decisions-incomplete', 'receipt-unavailable',
  'capacity', 'result-size', 'merge-decision', 'comment-receipt', 'results-incomplete', 'effect-unknown',
  'journal-unaccounted', 'effect-denied', 'provider-token-bound', 'provider-fetch', 'provider-http', 'runtime-shape']);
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
export const diagnosticErrorSchema = z.strictObject({ kind: errorKind, publicCode: publicCode.nullable(),
  messageDigest: digest.nullable(), stackDigest: digest.nullable(),
  causes: z.array(z.strictObject({ kind: errorKind, messageDigest: digest.nullable(), stackDigest: digest.nullable() })).max(3),
  loss: z.array(errorLoss).max(6), fingerprintScope: z.enum(['full', 'bounded', 'unavailable']),
  transportStatus: z.number().int().min(300).max(599).optional(),
  transportReason: z.enum(['execution-inactive', 'authority-unverified', 'request-invalid', 'policy-denied',
    'receipt-unavailable', 'operation-conflict', 'operation-limit', 'effect-uncertain', 'upstream-unavailable', 'operation-failed']).optional(),
  transportDisposition: z.enum(['authority-denied', 'operation-local', 'effect-uncertain', 'retryable']).optional(),
  admissionType: z.enum(['invalid_request', 'invalid_json', 'unsupported_media_type', 'agent_instance_not_found',
    'agent_instance_exists', 'submission_conflict', 'conversation_record_invariant', 'attachment_integrity',
    'persisted_format_version_unsupported', 'internal_error', 'conversation_stream_store_failure', 'runtime_unavailable']).optional(),
  sdkService: sdkServiceFailureSchema.optional(), journal: z.strictObject({
    gate: z.enum(['final-binding', 'operation-binding', 'terminal-binding', 'disposition-coverage',
      'read-coverage', 'mutation-kind', 'mutation-coverage', 'unresolved-count']),
    operationDigest: digest.optional(), unresolved: integer, inspectedUnresolved: integer,
    phase: z.enum(['discovery', 'target', 'final', 'single']), phaseIndex: integer.nullable(),
  }).optional() });
export const diagnosticBindingSchema = z.strictObject({ generation: integer, artifactDigest: digest, inputDigest: digest });
const repository = z.enum(['nikolanovoselec/codeflare', 'nikolanovoselec/codeflare-operator-dispatcher',
  'withastro/flue', 'cloudflare/agents']);
const frameKind = z.enum(['originating', 'catching', 'patch-boundary']);
// Only public source trees, never absolute/stack paths, URLs, dot segments,
// percent encodings, credentials, generated payload files or caller URL text.
const publicPath = z.string().max(512).regex(/^[A-Za-z0-9_-][A-Za-z0-9_./-]*\.(?:ts|tsx|js|jsx|mjs|cjs)$/)
  .refine(path => path.split('/').every(part => part !== '.' && part !== '..' && part.length > 0));
const frame = z.strictObject({ repository, commit, path: publicPath, line: positive, column: integer, kind: frameKind })
  .refine(value => {
    const prefixes: Record<z.infer<typeof repository>, readonly string[]> = {
      'nikolanovoselec/codeflare': ['src/', 'host/src/', 'preseed/'],
      'nikolanovoselec/codeflare-operator-dispatcher': ['src/'],
      'withastro/flue': ['packages/runtime/src/'],
      'cloudflare/agents': ['src/'],
    };
    return prefixes[value.repository].some(prefix => value.path.startsWith(prefix));
  }, 'Untrusted public source path');
const source = z.strictObject({ package: z.enum(['codeflare', '@codeflare/operator-dispatcher', '@flue/runtime', 'agents', 'cloudflare']),
  boundary: diagnosticBoundarySchema, baseVersion: z.string().max(128).regex(/^[A-Za-z0-9.+_-]+$/).nullable(),
  patchSetDigest: digest.nullable(), status: z.enum(['verified', 'partial', 'unavailable']), frames: z.array(frame).max(4) });
const correlation = z.strictObject({
  taskId: integer.optional(), toolCallDigest: digest.optional(),
  logicalOrdinal: integer.nullable().optional(), hostAttemptIndex: integer.nullable().optional(),
  chargedOrdinal: integer.nullable().optional(), sdkAttemptDigest: digest.nullable().optional(),
  submissionDigest: digest.nullable().optional(), deliveryDigest: digest.nullable().optional(),
  requestDigest: digest.nullable().optional(), responseDigest: digest.nullable().optional(),
  rootDigest: digest.nullable().optional(), streamIncarnationDigest: digest.nullable().optional(),
  sdkBatchSequence: integer.nullable().optional(), sdkProducerEpoch: integer.nullable().optional(),
  sdkProducerSequence: integer.nullable().optional(), sdkRecordIndex: integer.nullable().optional(),
});
const preparationSchema = z.strictObject({ step: z.enum(['parse', 'capability']),
  failureClass: z.enum(['body-limit', 'invalid-json', 'invalid-wire', 'request-denied', 'authority-denied']),
  route: z.enum(['inference', 'source', 'github-read', 'github-comment', 'github-merge', 'receipt', 'resolve', 'unknown']),
  byteLimit: integer.positive().optional(), observedBytesLowerBound: integer.positive().optional(),
}).refine(value => (value.step === 'capability') === (value.failureClass === 'authority-denied')
  && (value.failureClass === 'body-limit'
    ? value.byteLimit !== undefined && value.observedBytesLowerBound !== undefined && value.observedBytesLowerBound > value.byteLimit
    : value.byteLimit === undefined && value.observedBytesLowerBound === undefined));
const publicSdkMetadata = z.strictObject({
  kind: z.enum(['event', 'message', 'tool', 'data', 'settlement', 'history']),
  eventType: z.enum(['submission_queued', 'submission_running', 'submission_recovery', 'submission_settled',
    'turn_start', 'turn_request', 'turn', 'tool_start', 'tool', 'turn_messages']).optional(),
  eventIndex: integer.optional(), sdkTimestamp: z.string().datetime().optional(),
  attemptCount: positive.optional(), maxAttempts: positive.optional(), outcome: z.enum(['completed', 'failed', 'aborted']).optional(),
  recoveryOperation: z.enum(['materialize_submission', 'finalize_settlement', 'reconcile_submission', 'start_submission',
    'process_submission', 'reconcile_pass', 'enforce_deadline']).optional(),
  recoveryOutcome: z.enum(['deferred', 'agent_unavailable', 'attempt_cap_deferred', 'terminated']).optional(),
  messageDigest: digest.optional(), turnDigest: digest.optional(), toolCallDigest: digest.optional(),
  nameDigest: digest.optional(), offsetDigest: digest.optional(), answeredByDigest: digest.optional(),
  role: z.enum(['user', 'assistant', 'system']).optional(),
  purpose: z.enum(['user', 'assistant', 'dispatch', 'advisory', 'agent', 'compaction', 'compaction_prefix']).optional(),
  display: z.enum(['visible', 'hidden', 'diagnostic']).optional(),
  toolState: z.enum(['input-available', 'output-available', 'output-error']).optional(),
  dataPresent: z.boolean().optional(), errorPresent: z.boolean().optional(), durationMs: integer.optional(),
  stopReason: z.enum(['stop', 'length', 'toolUse', 'error', 'aborted', 'unknown']).optional(),
  recordsOmitted: integer.optional(), messageCount: integer.optional(), settlementCount: integer.optional(),
}).refine(value => (value.kind === 'event' ? value.eventType !== undefined && value.eventIndex !== undefined
  : value.eventType === undefined && value.eventIndex === undefined)
  && (value.eventType !== 'submission_running' || value.attemptCount !== undefined && value.maxAttempts !== undefined)
  && (value.attemptCount === undefined || value.maxAttempts === undefined || value.attemptCount <= value.maxAttempts)
  && (value.eventType !== 'submission_settled' && value.kind !== 'settlement' || value.outcome !== undefined));
const step = z.strictObject({ name: z.enum(['credential-read', 'policy-check', 'network', 'parse', 'settings-read',
  'settings-parse', 'settings-final-guard', 'grant-check', 'application-plan', 'journal-lookup', 'model-input', 'tool-json',
  'trigger', 'package', 'collection', 'cleanup']), durationMs: integer.optional(), elapsedMs: integer.optional(),
  reason: z.enum(['local-timeout', 'denied', 'unavailable']).optional(), boundary: z.enum(['before-r2', 'response-body']).optional(),
  status: integer.min(100).max(599).optional(), upstreamDigest: digest.optional() });
const handoff = z.strictObject({ boundary: diagnosticBoundarySchema, replayed: z.boolean().optional(), id: eventId.optional(), correlation: correlation.optional() });
const childFailure = z.strictObject({
  reason: z.enum(['handler-error', 'syntax-error', 'type-error', 'range-error', 'result-serialization', 'transport-denied',
    'effect-unknown', 'capacity-exceeded', 'invalid-step', 'handler-unavailable', 'unclassified-response']),
  status: integer.min(300).max(599), durationMs: integer,
}).refine(({ reason, status }) => reason === 'unclassified-response' || (reason === 'invalid-step' ? [400, 404, 415].includes(status)
  : reason === 'transport-denied' || reason === 'handler-unavailable' ? status === 403
    : reason === 'effect-unknown' ? status === 409 : status === 422));
export type ChildFailure = z.infer<typeof childFailure>;
function matchesChildFailure(value: { boundary: string; code: string; correlation: z.infer<typeof correlation>;
  step?: z.infer<typeof step>; childFailure?: ChildFailure }, transport?: Pick<DiagnosticErrorMetadata, 'transportStatus' | 'transportReason' | 'transportDisposition'>) {
  return !value.childFailure || !!transport && value.childFailure.status === transport.transportStatus
    && !transport.transportReason && !transport.transportDisposition
    && value.correlation.logicalOrdinal == null && !value.correlation.requestDigest && !value.correlation.responseDigest
    && (value.boundary === 'tool' && value.code === 'tool-failed' && !!value.correlation.taskId && !value.step
      || value.boundary === 'continuation' && value.code === 'continuation-not-ready' && value.step?.name === 'application-plan');
}
const sourceFailure = z.strictObject({ service: z.enum(['github', 'http']),
  publicCode: z.enum(['source-transport', 'source-incomplete', 'source-secret']), transportStatus: z.literal(422),
  operationId, timestamp: timestamp.nonnegative(), durationMs: integer });
function matchesSourceFailure(value: { generation: number; boundary: string; code: string;
  correlation: z.infer<typeof correlation>; cause?: z.infer<typeof sourceFailure> }) {
  return !value.cause || value.boundary === 'effect' && value.code === 'tool-failed'
    && value.correlation.logicalOrdinal != null && !!value.correlation.requestDigest
    && value.cause.operationId.startsWith(`o-${value.generation}-`);
}
const firstFailure = handoff.extend({ generation: integer, code: reason, correlation, step: step.optional(), previousSuccess: handoff.optional(),
  sdkService: sdkServiceFailureSchema.optional(), transportStatus: diagnosticErrorSchema.shape.transportStatus,
  reason: z.enum(['model_error', 'faulted']).optional(), cause: sourceFailure.optional(), childFailure: childFailure.optional(),
  disposition: z.enum(['continued', 'recovered', 'unrelated', 'unresolved']).optional() })
  .refine(matchesSourceFailure).refine(value => !value.childFailure || !value.sdkService && !value.reason && matchesChildFailure(value, value));
const platform = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('matched'), eventId, actor: z.enum(['Worker', 'OperatorActivity', 'FlueOperatorAgent', 'child-isolate']),
    outcome: z.enum(['exceededMemory', 'exceededCpu', 'reset']) }),
  z.strictObject({ status: z.literal('unavailable'), gap: z.enum(['missing', 'timestamp-only', 'service-mismatch',
    'execution-mismatch', 'revision-mismatch', 'request-mismatch', 'trace-mismatch', 'conflicting']) }),
]);
const event = z.strictObject({ kind: z.literal('event'), id: eventId, sequence: positive, generation: integer,
  timestamp, owner: z.enum(['host', 'sdk', 'producer', 'platform', 'recorder']), boundary: diagnosticBoundarySchema,
  outcome: z.enum(['started', 'accepted', 'applied', 'committed', 'completed', 'failed', 'recovered', 'unknown', 'released', 'suppressed']),
  code: reason, evidence: z.enum(['observed', 'unavailable']), origin: z.enum(['originating', 'catching', 'state-transition']),
  correlation, source, error: diagnosticErrorSchema.optional(), preparation: preparationSchema.optional(), capsuleId: capsuleId.optional(),
  publicSdk: publicSdkMetadata.optional(), step: step.optional(), cause: sourceFailure.optional(), childFailure: childFailure.optional(),
}).refine(value => withinBytes(value, 4096) && value.id === `e-${value.sequence}` && value.source.boundary === value.boundary
  && (!value.step || value.owner === 'host')
  && (!value.childFailure || value.owner === 'host' && value.source.package === 'codeflare' && value.origin === 'catching'
    && value.evidence === 'observed' && value.outcome === 'failed' && !value.preparation && !value.error?.publicCode
    && matchesChildFailure(value, value.error))
  && (!value.cause || value.owner === 'host' && value.origin === 'originating' && value.outcome === 'failed' && matchesSourceFailure(value))
  && (!value.publicSdk || value.owner === 'sdk' && value.source.package === '@flue/runtime'
    && value.source.patchSetDigest === null && value.source.status === 'partial' && value.source.frames.length === 0
    && value.correlation.sdkAttemptDigest === undefined && value.correlation.sdkBatchSequence === undefined
    && value.correlation.sdkProducerEpoch === undefined && value.correlation.sdkProducerSequence === undefined
    && value.correlation.sdkRecordIndex === undefined)
  && (value.code !== 'journal-unaccounted' || value.owner === 'host' && value.boundary === 'settlement')
  && (!value.error?.journal || value.owner === 'host' && value.boundary === 'settlement' && value.code === 'journal-unaccounted'
    && value.error.publicCode === 'journal-unaccounted')
  && (!value.error?.sdkService || value.owner === 'host' && value.boundary === 'model' && value.outcome === 'failed')
  && (!value.preparation || value.owner === 'host' && value.outcome === 'failed'
    && (value.preparation.step === 'parse' ? value.boundary === 'tool' && value.code === 'tool-failed'
      : value.boundary === 'admission' && (value.code === 'authority-denied' || value.code === 'platform-evidence-required'))),
  'Contradictory event identity');
const operation = z.strictObject({ kind: z.literal('operation'), id: operationId, correlation: correlation.optional(), cause: sourceFailure.optional(),
  generation: integer, operationDigest: digest, ordinal: integer.nullable(), status: z.enum(['reserved', 'completed', 'unknown']),
  requestDigest: digest.nullable(), responseDigest: digest.nullable(),
  operationKind: z.enum(['sdk-model-http', 'host-inference', 'source-read', 'source-mutation', 'unknown']).optional(),
  sdkHttp: z.strictObject({ state: z.enum(['ready', 'sending', 'completed', 'unknown', 'not-sent']), attempts: integer.max(1) }).nullable().optional(),
  terminalOutcome: z.literal('not-sent').nullable().optional(),
  binding: z.strictObject({ scope: z.enum(['requested', 'other']), submissionDigest: digest, deliveryDigest: digest,
    phase: z.enum(['discovery', 'target', 'final']), phaseIndex: integer.nullable(),
    resource: z.enum(['inference', 'source', 'comment', 'merge', 'pull-request', 'files', 'checks', 'release-notes',
      'upstream-guide', 'changed-compose', 'open-pull-requests', 'unknown']) }).nullable(),
  hostInference: z.strictObject({ index: integer, ordinal: integer, status: z.enum(['ready', 'in-flight', 'completed', 'unknown']),
    classification: z.enum(['usable', 'final-error', 'retryable', 'permanent', 'transport', 'unknown']), responseDigest: digest.nullable() }).nullable(),
  availability: z.enum(['retained', 'unavailable']), association: z.enum(['verified', 'unassociated', 'changed-binding', 'legacy', 'unavailable']),
}).refine(value => withinBytes(value, 4096) && value.id === `o-${value.generation}-${value.operationDigest}`
  && (!value.cause || value.operationKind === 'source-read' && value.status === 'completed' && value.cause.operationId === value.id
    && value.ordinal !== null && !!value.requestDigest && !!value.responseDigest)
  && (!value.sdkHttp || value.operationKind === 'sdk-model-http'
    && (value.sdkHttp.state === 'ready' || value.sdkHttp.state === 'not-sent' ? value.sdkHttp.attempts === 0 : value.sdkHttp.attempts === 1))
  && ((value.terminalOutcome === 'not-sent') === (value.sdkHttp?.state === 'not-sent')
    || value.operationKind === 'host-inference' && !value.sdkHttp && value.terminalOutcome === 'not-sent')
  && (value.terminalOutcome !== 'not-sent' || value.status === 'completed' && value.responseDigest === null), 'Contradictory operation identity');
export const diagnosticRecordSchema = z.discriminatedUnion('kind', [event, operation]);
const capsule = z.strictObject({ id: capsuleId, kind: z.enum(['failure', 'terminal']), binding: diagnosticBindingSchema,
  eventId: eventId.nullable(), code: reason, error: diagnosticErrorSchema.nullable(), lastHostPersistedId: eventId.nullable(),
  sdk: z.strictObject({ rootDigest: digest.optional(), submissionDigest: digest.optional(), attemptDigest: digest.optional(),
    batchSequence: integer.optional(), producerEpoch: integer.optional(), producerSequence: integer.optional(), recordIndex: integer.optional(),
    settlement: z.enum(['reserved', 'canonical', 'finalized', 'unknown']) }).nullable(),
  affectedOperations: z.array(z.strictObject({ operationDigest: digest, effect: z.enum(['read', 'write', 'none', 'unknown']),
    status: z.enum(['completed', 'unknown', 'unavailable']) })).max(8), affectedOperationsOmitted: integer.nullable(),
  loss: z.array(gap).max(12), uncertainty: z.enum(['none-observed', 'prior-effect-uncertain', 'evidence-incomplete']),
}).refine(value => withinBytes(value, 8192), 'Oversized diagnostic capsule');
const common = {
  version: z.literal(2), activityId, capturedAt: timestamp, consistency: z.literal('stable-binding'), binding: diagnosticBindingSchema,
  highWater: z.strictObject({ events: integer.nullable(), operations: integer.nullable() }),
  health: z.strictObject({ status: z.enum(['available', 'loss', 'unavailable']),
    sdkImport: z.enum(['host-persisted', 'pending', 'unavailable', 'legacy']),
    sdkImportReason: z.literal('retirement-tail-unwitnessed').optional(), gaps: z.array(gap).max(12) }),
  retention: z.strictObject({ epoch: integer.nullable(), firstSequence: integer.nullable(), lastSequence: integer.nullable(),
    routineLimit: z.literal(1536), failureLimit: z.literal(64), terminalLimit: z.literal(64),
    evictedRoutine: integer.nullable(), droppedFailure: integer.nullable(), droppedTerminal: integer.nullable(),
    oversized: integer.nullable(), rejected: integer.nullable() }),
};
const sdkBinding = z.strictObject({ status: z.enum(['available', 'unavailable']), rootDigest: digest.optional(),
  submissionDigest: digest.optional(), attemptDigest: digest.optional(),
  reason: z.enum(['unbound', 'legacy', 'unavailable', 'pending', 'not-dispatcher', 'retired', 'runtime-unavailable',
    'submission-missing', 'binding-mismatch', 'unsupported-storage', 'invalid-metadata', 'read-failed', 'read-timeout',
    'changed-binding', 'response-limit', 'legacy-uncaptured', 'sdk-import-incomplete', 'logging-disabled']).optional() });
export const diagnosticSummarySchema = z.strictObject({ ...common,
  capture: z.enum(['enabled', 'disabled', 'legacy', 'unavailable']),
  rawCapture: z.strictObject({ status: z.enum(['disabled', 'unavailable', 'missing', 'verified', 'pending', 'unacknowledged']),
    verified: integer.nullable(), missing: integer.nullable(), pending: integer.nullable(), unacknowledged: integer.nullable() }).optional(),
  provenance: z.strictObject({ hostRevision: commit.nullable(), sdkBaseRuntime: z.string().max(128).regex(/^[A-Za-z0-9.+_-]+$/).nullable(),
    sdkBaseAgents: z.string().max(128).regex(/^[A-Za-z0-9.+_-]+$/).nullable(), patchSetDigest: digest.nullable() }),
  capabilities: z.array(z.strictObject({ boundary: diagnosticBoundarySchema,
    availability: z.enum(['supported', 'legacy', 'platform-required', 'unavailable']),
    persistence: z.enum(['host-persisted', 'pending', 'unavailable']) })).max(18), sdkBinding,
  fence: z.strictObject({ generation: integer, timestamp, boundary: diagnosticBoundarySchema, code: reason, uncertain: z.boolean() }).nullable(),
  diagnosis: z.strictObject({ state: z.enum(['observed-failure', 'evidence-incomplete', 'no-failure-observed', 'recovered-failure']),
    lastHandoff: handoff.optional(), collection: z.enum(['collected', 'unconfirmed']).optional(),
    cleanup: z.enum(['aborted', 'unconfirmed']).optional(),
    firstFailure: firstFailure.nullable().optional(), missingHandoff: handoff.extend({ previousSuccess: handoff.optional() }).optional(), platform: platform.optional(),
    settlement: z.enum(['pending', 'answered', 'model_error', 'faulted', 'interrupted', 'reset', 'aborted', 'unconfirmed', 'not-requested']).optional(),
    authFailure: z.strictObject({ code: z.literal('PI_LOGIN_REQUIRED'), provider: z.string().min(1).max(512).refine(value =>
      [...value].every(character => character.charCodeAt(0) >= 0x20 && character.charCodeAt(0) !== 0x7f)),
      reason: z.enum(['missing', 'expired', 'rejected']) }).optional(),
    unresolvedCount: integer.nullable().optional(),
    unresolvedEffects: z.array(z.strictObject({ id: diagnosticRecordIdSchema, correlation,
      operationKind: operation.shape.operationKind })).max(8).optional(),
    stages: z.array(step.extend({ durationMs: integer.nullable(), causeId: eventId.nullable(), id: eventId,
      correlation, outcome: event.shape.outcome })).max(32).optional(),
    code: reason, lastConfirmedId: diagnosticRecordIdSchema.nullable(), failedId: diagnosticRecordIdSchema.nullable(),
    executionStatus: z.enum(['queued', 'running', 'waiting', 'completed', 'failed', 'cancel-requested', 'unknown']).optional(),
    publicCode: publicCode.optional(), childFailure: childFailure.optional(), sdkService: sdkServiceFailureSchema.optional(),
    journal: diagnosticErrorSchema.shape.journal, continuedId: eventId.optional(),
    transportStatus: diagnosticErrorSchema.shape.transportStatus,
    transportReason: diagnosticErrorSchema.shape.transportReason,
    transportDisposition: diagnosticErrorSchema.shape.transportDisposition,
    nextCheck: z.enum(['inspect-failure', 'inspect-sdk-import', 'inspect-platform-events', 'inspect-retention-gap',
      'inspect-original-binding', 'inspect-pending-handoff', 'inspect-provider-login', 'none']) }),
}).refine(value => withinBytes(value, 65536) && new Set(value.capabilities.map(row => row.boundary)).size === value.capabilities.length
  && (!value.diagnosis.firstFailure || value.diagnosis.firstFailure.generation <= value.binding.generation)
  && (!value.diagnosis.childFailure || (value.diagnosis.code === 'tool-failed' || value.diagnosis.code === 'continuation-not-ready')
    && value.diagnosis.transportStatus === value.diagnosis.childFailure.status
    && !value.diagnosis.transportReason && !value.diagnosis.transportDisposition && !value.diagnosis.publicCode
    && !value.diagnosis.sdkService && !value.diagnosis.journal)
  && (value.diagnosis.platform?.status !== 'matched' || value.diagnosis.platform.eventId === value.diagnosis.firstFailure?.id
    || value.diagnosis.platform.eventId === value.diagnosis.missingHandoff?.id)
  && (!value.fence || value.fence.generation <= value.binding.generation), 'Contradictory summary binding');
const pageShape = { ...common, records: z.array(diagnosticRecordSchema).max(32), nextCursor: diagnosticCursorSchema.nullable(),
  pageStatus: z.enum(['more', 'complete', 'unavailable']), retainedStatus: z.enum(['complete', 'loss', 'unavailable']),
  sourceOrder: z.literal('diagnostic-sequence-then-operation-storage-key') };
export type DiagnosticSummary = z.infer<typeof diagnosticSummarySchema>;
export type DiagnosticRecord = z.infer<typeof diagnosticRecordSchema>;
export type DiagnosticEvent = Extract<DiagnosticRecord, { kind: 'event' }>;
export type DiagnosticErrorMetadata = z.infer<typeof diagnosticErrorSchema>;
export type DiagnosticBinding = z.infer<typeof diagnosticBindingSchema>;
export function sameDiagnosticBinding(left: DiagnosticBinding, right: DiagnosticBinding): boolean {
  return left.generation === right.generation && left.artifactDigest === right.artifactDigest && left.inputDigest === right.inputDigest;
}
function validPage(value: z.infer<z.ZodObject<typeof pageShape>>): boolean {
  let lastSequence = 0;
  let operationsStarted = false;
  return withinBytes(value, 65536) && (value.pageStatus === 'more' ? value.nextCursor !== null : value.nextCursor === null)
    && new Set(value.records.map(row => row.id)).size === value.records.length
    && value.records.every(row => {
      if (row.generation > value.binding.generation) return false;
      if (row.kind === 'operation') { operationsStarted = true; return true; }
      if (operationsStarted || row.sequence <= lastSequence
        || value.highWater.events === null || row.sequence > value.highWater.events) return false;
      lastSequence = row.sequence;
      return true;
    });
}
export const diagnosticHistorySchema = z.strictObject(pageShape).refine(validPage, 'Contradictory diagnostic traversal');
export const diagnosticExportSchema = z.strictObject({ ...pageShape, snapshotDigest: digest, partDigest: digest })
  .refine(validPage, 'Contradictory export traversal');
export const diagnosticDetailSchema = z.strictObject({ ...common, record: diagnosticRecordSchema, capsule: capsule.optional() })
  .refine(value => withinBytes(value, 65536) && value.record.generation <= value.binding.generation && (!value.capsule
    || value.capsule.binding.generation === value.record.generation
      && value.capsule.binding.artifactDigest === value.binding.artifactDigest
      && value.capsule.binding.inputDigest === value.binding.inputDigest
      && value.record.kind === 'event' && value.record.capsuleId === value.capsule.id
      && (value.capsule.kind === 'failure' ? value.capsule.id === `f-${value.record.sequence}` : value.capsule.id === `t-${value.record.generation}`)
      && (value.capsule.eventId === null || value.capsule.eventId === value.record.id)), 'Contradictory record capsule');
export type DiagnosticHistory = z.infer<typeof diagnosticHistorySchema>;
export type DiagnosticExport = z.infer<typeof diagnosticExportSchema>;
export type DiagnosticDetail = z.infer<typeof diagnosticDetailSchema>;
export type DiagnosticSnapshot = Pick<DiagnosticSummary, 'activityId' | 'binding' | 'highWater' | 'retention'>;

export function verifiedDiagnosticSourceUrl(source: DiagnosticEvent['source'], coordinate: DiagnosticEvent['source']['frames'][number]): string | null {
  if (source.status !== 'verified' || !frame.safeParse(coordinate).success) return null;
  return `https://github.com/${coordinate.repository}/blob/${coordinate.commit}/${coordinate.path}#L${coordinate.line}`;
}
