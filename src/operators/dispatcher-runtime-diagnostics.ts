import type { PublicSdkSnapshot } from './dispatcher-public-diagnostics';

/** Closed parent-journal evidence, independent of SDK-origin capture/phase association. */
export interface DispatcherOperationEvidence {
  operationKind: 'sdk-model-http' | 'host-inference' | 'source-read' | 'source-mutation' | 'unknown';
  sdkHttp: null | { state: 'ready' | 'sending' | 'completed' | 'unknown' | 'not-sent'; attempts: number };
  terminalOutcome: 'not-sent' | null;
}
/** Own data only: never invoke getters; inaccessible descriptors/Proxy failures stay unknown. */
export function projectDispatcherOperationEvidence(raw: unknown): DispatcherOperationEvidence {
  const unknown: DispatcherOperationEvidence = { operationKind: 'unknown', sdkHttp: null, terminalOutcome: null };
  const own = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !('value' in descriptor)) throw new Error('Inaccessible operation metadata');
    return descriptor?.value;
  };
  try {
    const permit = own(raw, 'sdkHttp');
    const method = own(own(raw, 'request'), 'method');
    const inference = own(raw, 'inference');
    const native = own(raw, 'native');
    const model = own(raw, 'model');
    if ([permit, method, inference, native, model].filter(value => value !== undefined).length !== 1) return unknown;
    if (model !== undefined) {
      const turn = own(model, 'turn'), id = own(model, 'assessmentId'), profile = own(model, 'profileDigest');
      const delivery = own(model, 'delivery'), outcome = own(raw, 'terminalOutcome');
      if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn < 0 || typeof delivery !== 'string' || !delivery
        || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}\.[a-f0-9]{64}$/.test(id)
        || typeof profile !== 'string' || !/^[a-f0-9]{64}$/.test(profile)
        || outcome !== undefined && (own(raw, 'modelSend') !== undefined || outcome !== 'not-sent' || own(raw, 'phase') !== 'completed'
          || own(raw, 'responseDigest') !== undefined || own(raw, 'response') !== undefined)) return unknown;
      return { operationKind: 'host-inference', sdkHttp: null, terminalOutcome: outcome === 'not-sent' ? outcome : null };
    }
    if (permit !== undefined) {
      const state = own(permit, 'phase');
      const attempts = own(permit, 'attempts');
      if (!['ready', 'sending', 'completed', 'unknown', 'not-sent'].includes(state as string)
        || typeof attempts !== 'number' || !Number.isSafeInteger(attempts) || attempts < 0 || attempts > 1
        || state === 'ready' && attempts !== 0 || ['sending', 'completed', 'unknown'].includes(state as string) && attempts !== 1) return unknown;
      const notSent = state === 'not-sent' && attempts === 0 && own(raw, 'phase') === 'completed'
        && own(raw, 'terminalOutcome') === 'not-sent' && own(raw, 'responseDigest') === undefined && own(raw, 'response') === undefined
        && own(permit, 'requestDigest') === undefined && own(permit, 'responseKey') === undefined;
      if (state === 'not-sent' && !notSent) return unknown;
      return { operationKind: 'sdk-model-http', sdkHttp: { state: state as NonNullable<DispatcherOperationEvidence['sdkHttp']>['state'], attempts },
        terminalOutcome: notSent ? 'not-sent' : null };
    }
    if (method === 'GET') return { ...unknown, operationKind: 'source-read' };
    if (method === 'POST' || method === 'PUT') return { ...unknown, operationKind: 'source-mutation' };
    const nativeAttempt = own(native, 'attempt');
    const nativeProfile = own(native, 'profileDigest');
    if (own(inference, 'version') === 1 || typeof nativeAttempt === 'number' && Number.isSafeInteger(nativeAttempt) && nativeAttempt >= 0
      && typeof nativeProfile === 'string' && /^[a-f0-9]{64}$/.test(nativeProfile)
      && ['admitted', 'in-flight', 'committed', 'unknown'].includes(own(native, 'phase') as string)) {
      return { ...unknown, operationKind: 'host-inference' };
    }
    return unknown;
  } catch { return unknown; }
}

/** Owner-only lifecycle metadata. This interface is separate from result collection. */
export interface DispatcherActivityDiagnostics {
  version: 1;
  activityId: string;
  capturedAt: string;
  consistency: 'stable-binding' | 'changed-binding';
  parent: {
    admissionPhase: 'prepared' | 'admitting' | 'queued' | 'cancelled';
    driveGeneration: number | null;
    executionStatus: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancel-requested' | 'unknown';
    updatedAt: number | null;
    checkpointPresent: boolean;
    resultPresent: boolean;
    lease: null | {
      generation: number; status: 'admitting' | 'running' | 'settled' | 'unknown';
      artifactDigest: string; inputDigest: string; expiresAt: number; expired: boolean;
      sdkReleased: boolean; projectionPresent: boolean;
      submissionDigest: string | null; settledSubmissionDigest: string | null;
      phase: 'discovery' | 'target' | 'final' | 'single'; phaseIndex: number | null;
      deliveryDigest: string | null; receiptPresent: boolean;
      previousPhases: number; targetCount: number | null; resultCount: number | null;
    };
    journal: null | { generation: number; count: number; unresolved: number; nextOrdinal: number };
    operations: DispatcherOperationDiagnostics;
    reconciliationInFlight: boolean;
    facetCachePresent: boolean;
  };
  sdk: DispatcherSdkDiagnostics;
}
/** A bounded logical-operation tail, not an inference-attempt or response-body history. */
export interface DispatcherOperationDiagnostics {
  status: 'available' | 'unavailable';
  reason?: 'not-dispatcher' | 'no-journal' | 'binding-mismatch' | 'read-failed' | 'read-timeout' | 'changed-binding';
  generation: number | null;
  selection: 'highest-logical-ordinals';
  scan: 'complete' | 'bounded' | 'unavailable';
  inspectedEntries: number;
  omittedEntries: boolean;
  records: Array<Partial<DispatcherOperationEvidence> & {
    operationDigest: string; ordinal: number | null; status: 'reserved' | 'completed' | 'unknown';
    requestDigest: string | null; responseDigest: string | null;
    binding: null | {
      scope: 'requested' | 'other'; submissionDigest: string; deliveryDigest: string;
      phase: 'discovery' | 'target' | 'final'; phaseIndex: number | null;
      resource: 'inference' | 'source' | 'comment' | 'merge' | 'pull-request' | 'files' | 'checks'
        | 'release-notes' | 'upstream-guide' | 'changed-compose' | 'open-pull-requests' | 'unknown';
    };
    /** Current retained host attempt only. This index/ordinal is never an SDK attempt identity. */
    hostInference: null | {
      index: number; ordinal: number; status: 'ready' | 'in-flight' | 'completed' | 'unknown';
      classification: 'usable' | 'final-error' | 'retryable' | 'permanent' | 'transport' | 'unknown';
      responseDigest: string | null;
    };
  }>;
}
export interface DispatcherSdkDiagnostics {
  status: 'available' | 'unavailable';
  /** Public observations retained by the parent; never substituted for private SQL fields. */
  public?: PublicSdkSnapshot;
  reason?: 'not-dispatcher' | 'unbound' | 'retired' | 'runtime-unavailable' | 'submission-missing'
    | 'binding-mismatch' | 'unsupported-storage' | 'invalid-metadata' | 'read-failed' | 'read-timeout'
    | 'changed-binding' | 'response-limit';
  submission?: {
    status: 'queued' | 'running' | 'terminalizing' | 'settled' | 'joining' | 'joined' | 'unknown';
    sequence: number; attemptCount: number; maxAttempts: number;
    acceptedAt: number | null; canonicalReadyAt: number | null; inputAppliedAt: number | null;
    abortRequestedAt: number | null; startedAt: number | null; settledAt: number | null;
    timeoutAt: number | null; leaseExpiresAt: number | null;
    attemptDigest: string | null; ownerPresent: boolean; joinedIntoDigest: string | null;
    errorPresent: boolean; settlementRecordPresent: boolean;
    settlementOutcome: 'completed' | 'failed' | 'aborted' | 'unknown';
  };
  stream?: { nextOffset: number; producerEpoch: number; nextProducerSequence: number; producerPresent: boolean };
  canonical?: {
    scope: 'latest-instance-batches'; contentRecordsExcluded: true;
    olderBatchesOmitted: boolean; recordLimitReached: boolean; inlineMetadataComplete: boolean;
    batches: Array<{ sequence: number; submissionDigest: string | null; attemptDigest: string | null; inline: boolean }>;
    records: Array<{
      sequence: number; index: number; type: typeof RECORD_TYPES[number] | 'unknown'; timestamp: string | null;
      scope: 'requested' | 'other' | 'unassociated';
      recordDigest: string | null; submissionDigest: string | null; attemptDigest: string | null;
      messageDigest: string | null; toolCallDigest: string | null; nameDigest: string | null;
      error: boolean; terminate: boolean; dataPresent: boolean;
      stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted' | 'unknown';
      outcome: 'completed' | 'failed' | 'aborted' | 'unknown';
    }>;
  };
}

const RECORD_TYPES = ['assistant_message_started', 'assistant_tool_call', 'assistant_message_completed',
  'tool_outcome', 'tool_results_committed', 'agent_start_run', 'agent_finish_cycle',
  'message_data_write', 'submission_settled', 'tool_step_settled', 'signal', 'state_write'] as const;
export const sdkUnavailable = (reason: NonNullable<DispatcherSdkDiagnostics['reason']>): DispatcherSdkDiagnostics =>
  ({ status: 'unavailable', reason });
export const operationsUnavailable = (reason: NonNullable<DispatcherOperationDiagnostics['reason']>,
  generation: number | null = null): DispatcherOperationDiagnostics => ({ status: 'unavailable', reason, generation,
  selection: 'highest-logical-ordinals', scan: 'unavailable', inspectedEntries: 0, omittedEntries: true, records: [] });
