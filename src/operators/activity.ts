/**
 * Durable execution owner
 * Admission intent and receipt reconciliation come first; drive/checkpoint transitions follow.
 * Only the authenticated parent calls this object. Registry ordering and local token consumption
 * are separate transactions. Generation fences reject stale work but do not prove compute cleanup.
 * See sdd/spec/operators.md and documentation/lanes/operators.md for acceptance boundaries.
 */
import type { InitialData } from '../../scripts/operator-package/dispatcher';
import { createHash } from 'node:crypto';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { createDispatcherCapture, captureCounts, type StagedCapture } from './dispatcher-capture';
import { archiveStagedCapture, createRawCapture, createOwnerRawCaptureStorage, captureRawInteraction, type RawCapture } from './raw-capture-storage';
import { requireOwnerRawReader, parseOwnerRawReadRequest, readOwnerRawCapturePage, ownerRawReadUnavailable,
  type OwnerRawReadCredential, type OwnerRawReadRequest } from './raw-capture-read';
import { receiptCorrelation } from './dispatcher-public-diagnostics';
import { measuredStep, piToolHandoff, toolCallDigest, type StepObserver } from './dispatcher-diagnosis';
import { projectDispatcherOperationEvidence } from './dispatcher-runtime-diagnostics';
import { discoverDispatcherOwnerProfile, type ConfiguredDispatcherInference } from './dispatcher-owner-inference';
import { captureError, childResponseFailure, hashDiagnostic, recordActivityRpcCheckpoint, hostSource, sourceFailureSchema, type ChildFailure, type SourceFailure,
  type JournalFailure, type Boundary, type ReasonCode, type Correlation, type DiagnosticBinding, type ErrorMetadata, type DiagnosticPreparation } from './dispatcher-diagnostics-wire';
import { appendDiagnostic, initializeDiagnostics,
  type FailureObservation, type FenceReason, type EventObservation, type DiagnosticCapsule } from './dispatcher-diagnostics-store';
import { readActivityDiagnostics, DiagnosticReadError, type DiagnosticReadOptions, type DiagnosticReadState,
  type OperationRecord } from './dispatcher-diagnostics-read';
import { Agent } from 'agents';
import { abortAssessment, assessmentRefused, dispatchAssessment, prepareAssessment, readAssessment, verifyAssessmentIntent,
  type AssessmentReceipt, type PreparedAssessment } from './dispatcher-assessment';
import { assessmentOutcome, validDelivery, verifiedDeliveries } from './dispatcher-result';
import type { Env as AppEnv } from '../types';
import { parseDispatcherApplication, parsePinnedOperatorManifest, matchesDispatcherData, type DispatcherApplication } from './distribution';
import { invokeDispatcherChild } from './dispatcher-child';
import type { AssessmentBinding } from './dispatcher-agent-services';
import type { TranscriptContext } from '@earendil-works/pi-ai';
import { currentModel, generateModel, modelTranscript, type ModelInput } from './dispatcher-model';
import { modelEventResponse } from './dispatcher-model-stream';
import type { DispatcherFunctionalFailure, SdkServiceFailure } from './dispatcher-diagnostics-wire';
import { DEFAULT_SOURCE_RESPONSE_BYTES, sourceResponseBytes } from './dispatcher-source-limits';
import { DispatcherRefusal, dispatcherRefusal, dispatcherRefusalBody, dispatcherRefusalReasons, type DispatcherRefusalReason } from './dispatcher-refusal';
import { submissionAttemptLimit } from './dispatcher-submission-limits';
import { inferenceRequestBytes } from './dispatcher-inference-limits';
import { dispatcherCapacities } from './dispatcher-capacity-limits';
import { DEFAULT_DISPATCHER_OPERATION_LIMIT, dispatcherOperationLimit } from './dispatcher-operation-limits';
import { prepareDispatcherStorage } from './dispatcher-storage';
import { catalogReviewRequest } from './catalog-review';
import { loadDispatcherRoutes } from '../lib/operator-identity';
import { DispatcherAuthorityUnavailable, authorizeDispatcherDestination, authorizeDispatcherPlan, createDispatcherOperation, parseDispatcherOperation, prepareDispatcherPortal,
  readDispatcherBody, dispatcherGithubApiOrigin, dispatcherWireRules, parseRetainedDispatcherSource,
  type DispatcherBodyOverflowObservation } from './operator-runtime-capability';
import { z } from 'zod';
import { hasApplicationWorkflow, parseApplicationDecision, sameApplicationValue,
  type ApplicationWorkflow, type RuntimeApplicationStateBinding,
  type ApplicationCoordinationAuthority, type ApplicationCoordinationFacts, type ApplicationExecutionAuthority, type ApplicationExecutionRequest, type ApplicationExecutionFacts, type ApplicationExecutionRetirement } from './application-workflow';
import type { ApplicationStateRequest } from './application-state';
import { sdkUnavailable, operationsUnavailable, type DispatcherActivityDiagnostics,
  type DispatcherOperationDiagnostics } from './dispatcher-runtime-diagnostics';
import type { OperatorAdmissionRequest, OperatorAdmissionReceipt,
  ManagementAdmissionReceipt } from './registry';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import { AppError } from '../lib/error-types';
import { createLogger } from '../lib/logger';
import { inferenceDiagnostic, inferenceResponseObservation, type InferenceDiagnosticContext } from '../lib/inference-diagnostics';
import { inferenceArchiveCapability, type InferenceArchiveBinding, type InferenceArchiveFactory } from '../lib/inference-archive-capability';
import { emitRaw, captureRawValue } from '../../host/src/operator-raw-logging';
import { canInvokeOperator, operatorAccessSessionCurrent, requireOperatorHumanContext, resolveOperatorGroupIdentity, resolveBucketName } from '../lib/access';
import { openOperatorExecutionAccess, projectOperatorExecution, reauthenticateOperatorExecution,
  authorizeDispatcherStep, type DispatcherStep, type OperatorExecutionContext, type OperatorExecutionProjection } from './execution-context';
import { operatorOwnerKey, parseOperatorResultSummary, type OperatorBrowserSummary } from './browser-activity';
import { parseOperatorContainerProfile } from '../container/operator-context';
import type { OwnedOperatorSessionState } from './owned-session';
import { parseOperatorPackageResourceProjection, type OperatorPackageResourceProjection } from './package-resources';
import { parseOperatorAttachmentProjection, projectOperatorAttachments } from './attachments';
import { parseNativeOperatorInference, type NativeOperatorInference } from './inference-selection';
import { safePiAuthFailure, type SafePiAuthFailure } from './pi-auth-failure';

/** Parent-authorized admission intent; raw capabilities/credentials are not stored. */
export type OperatorActivityPreparation = (OperatorAdmissionRequest | {
  operatorId: string; installationId: string; activityId: string; intentDigest: string;
  expectedRevision: number; expectedInstallationRevision: number; expectedControlsRevision: number; deadline: number;
}) & { startVerifier: string; startExpiresAt: number };

export type ActivityAdmissionResult = { ok: true; phase: 'prepared' | 'queued' } | {
  ok: false;
  reason: 'already-prepared' | 'not-prepared' | 'invalid-capability' | 'capability-expired'
    | 'authority-expired' | 'already-started' | 'admission-denied' | 'admission-uncertain';
};

export interface ActivityAdmissionProjection {
  activityId: string;
  phase: 'prepared' | 'admitting' | 'queued' | 'cancelled';
  receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt | null;
}

interface OperatorDriveState {
  generation: number;
  status: 'running' | 'waiting' | 'completed' | 'failed' | 'cancel-requested' | 'unknown';
  checkpoint: unknown;
  result: unknown;
}

export type OperatorDriveResult = { ok: true; state: OperatorDriveState } | {
  ok: false;
  reason: 'not-admitted' | 'authority-expired' | 'drive-active' | 'drive-settled' | 'stale-drive' | 'invalid-update';
};

// Only needed if a verified SDK read cannot be consumed (for example a lost
// external response). This is not a delivery proof and can never authorize work.
type FencedSettlement = { submissionDigest: string; outcome: 'answered' | 'model_error' | 'faulted' | 'interrupted' | 'reset' };
interface DispatcherLease {
  generation: number; artifactDigest: string; inputDigest: string; expiresAt: number;
  hosting: 'application'; status: 'running' | 'settled' | 'unknown';
  application: ApplicationWorkflow;
  assessment?: PreparedAssessment & { attempts: number; binding: string };
  applicationCall?: string;
  receipt?: AssessmentReceipt;
  terminalAt?: number;
  aborted?: true;
  fencedSettlement?: FencedSettlement;
  /** Exact receipt whose last status observation was interrupted, not a failed delivery. */
  statusReadGap?: string | null;
  configuredSelection?: ConfiguredDispatcherInference;
  functionalFailure?: DispatcherFunctionalFailure;
  lastHandoff?: NonNullable<DispatcherFunctionalFailure['previousSuccess']>;
}
function assessmentScope(lease: DispatcherLease): Correlation {
  const { assessment, receipt } = lease;
  const deliveryDigest = hashDiagnostic(lease.application.delivery.token);
  if (receipt && assessment?.id === receipt.id && assessment.requestId === receipt.requestId
    && receipt.requestId === lease.application.delivery.token && Number.isSafeInteger(receipt.submissionId) && receipt.submissionId > 0) {
    return receiptCorrelation(receipt, { id: assessment.id, requestId: assessment.requestId, submissionId: receipt.submissionId });
  }
  return { deliveryDigest, ...(assessment?.id ? { rootDigest: hashDiagnostic(assessment.id) } : {}) };
}
const assessmentBinding = (id: string, app: ApplicationWorkflow) =>
  hashDiagnostic(JSON.stringify([id, app.delivery, app.checkpointDigest, app.context]));
// Application operations consume the previous assessment while the next delivery
// token scopes the child. Never pair that token with the previous submission.
function operationScope(lease: DispatcherLease): Correlation {
  const { receipt } = lease;
  if (lease.application.settlement && receipt && deliveryReceiptSchema.safeParse(receipt).success) {
    return receiptCorrelation(receipt, receipt);
  }
  return assessmentScope(lease);
}
const deliveryReceiptSchema = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}\.[a-f0-9]{64}$/),
  requestId: z.string().min(1).max(128), submissionId: z.number().int().positive().safe() });
/** Recovery retains only journal proof, never historical request/response bodies. */
function applicationOperationProof(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as DispatcherOperationRecord;
  if ('sdkHttp' in record || 'inference' in record || 'native' in record || 'response' in record) return null;
  const { generation, requestDigest, phase, ordinal, responseDigest, terminalOutcome, step, publisher, modelSend, model, consumed } = record;
  return { generation, requestDigest, phase, ordinal, responseDigest, terminalOutcome, step, publisher, modelSend, model, consumed,
    ...(record.request ? { request: { method: record.request.method, url: record.request.url } } : {}) };
}
type OriginalExecutionProof = Pick<ApplicationExecutionAuthority, 'original' | 'ledger'> & {
  current: Pick<ApplicationExecutionAuthority['current'], 'deadline'>;
};
interface ApplicationExecutionSnapshot {
  state: AdmissionState | undefined;
  retirement: string | undefined;
  ownedSession: unknown;
  entries: Map<string, unknown>;
  captureFingerprint?: string;
}
// Scoped to one uninterrupted continuation. Only compact operation and response
// proofs survive between its transactions; no bodies, grants or cross-wake trust.
type VerifiedReplies = { previous?: Map<string, unknown> };
function responseProof(value: unknown) {
  const response = value as DispatcherOperationRecord['response'];
  return typeof response?.body === 'string' ? { status: response.status,
    contentType: response.contentType, sha256: hashDiagnostic(response.body) } : null;
}

/** A ':' prefix ends immediately before ';'. Exclude only the recorder namespace
 * from execution. Cold and final audits enumerate even orphan response keys.
 * Historical capture keeps the original unfiltered, one-value-at-a-time order. */
async function* executionPages(tx: Pick<DurableObjectTransaction, 'list'>, active: boolean, reuse: boolean) {
  const ranges: { start?: string; end?: string }[] = !active ? [{}] : [
    { end: 'dispatcher:diagnostics:' },
    { start: 'dispatcher:diagnostics;', end: 'dispatcher:response:' },
    { start: reuse ? 'dispatcher:response;' : 'dispatcher:response:' },
  ];
  for (const { start, end } of ranges) {
    let startAfter: string | undefined;
    // Only batch compact metadata. A single response may use the full payload allowance.
    const limit = active && end ? 32 : 1;
    for (;;) {
      const page = await tx.list({ prefix: 'dispatcher:', limit, noCache: true, end, ...(startAfter ? { startAfter } : { start }) });
      if (!page.size) break;
      yield page;
      for (const key of page.keys()) startAfter = key;
    }
  }
}

type ScopedDispatcherStep = DispatcherStep & { call?: string; toolCallDigest?: string };
type ToolReads = { operations: DiagnosticCapsule['affectedOperations']; omitted: number | null };
type ActiveTool = { step: DispatcherStep; confirmed?: Correlation; replayed?: boolean;
  refusal?: DispatcherFunctionalFailure; reads?: ToolReads };
/** Track only the operations this live grant actually reached. A replay of an
 * omitted operation may overlap another hit; never guess its distinct count. */
function observeToolRead(reads: ToolReads, id: string, cached: boolean) {
  const operationDigest = hashDiagnostic(id);
  const existing = reads.operations.find(row => row.operationDigest === operationDigest);
  if (existing) return existing;
  if (reads.operations.length >= 8) {
    if (reads.omitted !== null) reads.omitted = cached && reads.omitted > 0 ? null : reads.omitted + 1;
    return;
  }
  const read: ToolReads['operations'][number] = { operationDigest, effect: 'read', status: 'unknown' };
  reads.operations.push(read);
  return read;
}
/** Already retained at the application-plan boundary; the outer catch only fences. */
class ApplicationResponseError extends Error {
  constructor(message: string, readonly transportStatus: number) { super(message); }
}
// The lifetime of one child invocation is not the logical identity of a retried Pi task.
function sameOperationStep(left?: ScopedDispatcherStep, right?: ScopedDispatcherStep) {
  return !left || !right ? left === right : authorizeDispatcherStep(left, right, 'read');
}
interface DispatcherOperationRecord {
  generation: number; requestDigest: string; phase: 'reserved' | 'completed' | 'unknown';
  request?: { method: 'GET' | 'POST' | 'PUT'; url: string };
  step?: ScopedDispatcherStep;
  publisher?: true;
  cause?: SourceFailure;
  consumed?: Pick<Correlation, 'deliveryDigest' | 'rootDigest' | 'submissionDigest'>;
  model?: { assessmentId: string; delivery: string; profileDigest: string; turn: number };
  /** Claimed atomically by the final transport immediately before external I/O. */
  modelSend?: 'native' | 'rest' | 'compat' | 'fallback';
  /** Proven zero-send retirement, not a vendor response or receipt. */
  terminalOutcome?: 'not-sent';
  responseDigest?: string;
  ordinal?: number;
  resolution?: { readbacks: Array<{ operationId: string; requestDigest: string; responseDigest: string }> };
  response?: { status: number; contentType: string; body: string };
}
class DispatcherJournalUnaccounted extends Error {
  constructor(readonly detail: JournalFailure) { super('Unaccounted Dispatcher operation'); }
}
const DISPATCHER_PROFILE_LEASE = 'dispatcher:profile-lease';
const DISPATCHER_LEASE = 'dispatcher:lease';
const DISPATCHER_OPERATIONS = 'dispatcher:operations';
const DISPATCHER_JOURNAL = 'dispatcher:journal';
const APPLICATION_DELIVERY_PREFIX = 'dispatcher:application-delivery:';
const applicationDeliveryKey = (generation: number, digest: string) => `${APPLICATION_DELIVERY_PREFIX}${generation}:${digest}`;
const applicationDeliveryProofSchema = z.strictObject({ version: z.literal(1), activityId: z.string().min(1).max(128),
  ownerKey: z.string().regex(/^[a-f0-9]{64}$/), generation: z.number().int().positive().safe(),
  artifactDigest: z.string().regex(/^[a-f0-9]{64}$/), inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  receipt: deliveryReceiptSchema,
  delivery: z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/), ordinal: z.number().int().positive().safe() }),
  terminalAt: z.number().int().positive().safe(), outcome: z.enum(['completed', 'failed']),
  reason: z.enum(['model_error', 'faulted']).optional(), noExternalWrites: z.boolean() });
interface DispatcherJournal { generation: number; count: number; nextOrdinal: number; unresolved: number }
interface RetiredEffectItem {
  ordinal: number; operationDigest: string; requestDigest?: string; responseDigest?: string;
  journalPhase: 'reserved' | 'completed' | 'unknown'; binding: 'verified' | 'unresolved';
  method: 'POST' | 'PUT'; effect: 'comment' | 'merge'; phaseIndex?: number;
  submissionDigest?: string; deliveryDigest?: string;
  target?: { repository: string; pullRequest: number; headSha: string };
  observedResponse?: { kind: 'comment'; status: 201; commentId: number; responseBodyDigest: string }
    | { kind: 'merge'; status: 200; merged: true; mergeSha: string };
}
export interface RetiredEffectReceipts {
  version: 1; activityId: string; generation?: number; inputDigest?: string; artifactDigest?: string; admissionDigest?: string;
  scan: 'complete' | 'partial' | 'unavailable'; pageStatus: 'complete' | 'more' | 'partial' | 'unavailable';
  journalCount: number | null; inspectedEntries: number; unresolvedJournalEntries: number | null;
  unclassifiedEntries: number; nextAfterOrdinal: number | null; items: RetiredEffectItem[];
}
type DispatcherJournalTx = Pick<DurableObjectTransaction, 'get' | 'put'>;
const dispatcherEntryKey = (journal: DispatcherJournal, operationId: string) =>
  `dispatcher:operation:${journal.generation}:${operationId}`;

const modelSlotId = (assessmentId: string, turn: number) => `model-${hashDiagnostic(JSON.stringify([assessmentId, turn]))}`;
function sentModel(entry: DispatcherOperationRecord, selection: ConfiguredDispatcherInference | undefined): boolean {
  if (!entry.model || !selection || entry.model.profileDigest !== selection.profileDigest) return false;
  return selection.source === 'pi-native' ? entry.modelSend === 'native'
    : selection.source === 'managed' && (entry.modelSend === 'rest' || entry.modelSend === 'compat' || entry.modelSend === 'fallback');
}
function validResponse(entry: DispatcherOperationRecord, value: DispatcherOperationRecord['response']):
  value is NonNullable<DispatcherOperationRecord['response']> {
  return entry.phase === 'completed' && entry.terminalOutcome === undefined && value?.contentType === 'application/json'
    && (value.status === 200 || !entry.model && value.status === 422)
    && typeof value.body === 'string' && entry.responseDigest === hashDiagnostic(value.body);
}
function journalValid(journal: DispatcherJournal | undefined, generation: number): journal is DispatcherJournal {
  return !!journal && journal.generation === generation && Number.isSafeInteger(journal.count) && journal.count >= 0
    && journal.nextOrdinal === journal.count && Number.isSafeInteger(journal.unresolved)
    && journal.unresolved >= 0 && journal.unresolved <= journal.count;
}

/** Each logical operation consumes exactly one ordinal. Recovery and settlement
 * check the same facts, without retaining response bodies or reconstructing SDK retries. */
function applicationJournalAccounting(entries: Map<string, unknown>, generation: number, activityId: string, delivery: string | undefined, ownerKey: string | undefined, allowReadback = false):
  { ok: true; noExternalWrites: boolean; generationHasWrites: boolean; attention: boolean;
    evidence: { operationId: string; taskId: number }[] } | { ok: false; reason: string } {
  const fail = (reason: string) => ({ ok: false as const, reason });
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const journal = entries.get(DISPATCHER_JOURNAL) as DispatcherJournal | undefined;
  if (!journalValid(journal, generation)) return fail('journal-header-malformed');
  if (journal.unresolved && (!allowReadback || journal.unresolved !== 1)) return fail('journal-unresolved');
  let pendingReadback = false;
  const lease = entries.get(DISPATCHER_LEASE) as DispatcherLease | undefined;
  const prefix = `dispatcher:operation:${generation}:`;
  const ordinals = new Set<number>();
  const allowed = new Set<string>([DISPATCHER_LEASE, DISPATCHER_JOURNAL]);
  if (!ownerKey || lease?.hosting !== 'application' || lease.generation !== generation || !lease.application) return fail('lease-binding-mismatch');
  const app = lease.application;
  if (app.version !== 1 || !app.delivery?.token || !Number.isSafeInteger(app.delivery.ordinal) || app.delivery.ordinal < 1) {
    return fail('delivery-proof-malformed');
  }
  const proofs: z.infer<typeof applicationDeliveryProofSchema>[] = [];
  const writes = new Set<string>();
  for (const [key, value] of entries) {
    if (key.startsWith(prefix)) {
      const entry = value as DispatcherOperationRecord | null;
      if (entry?.request && entry.request.method !== 'GET' && typeof entry.step?.delivery === 'string') {
        writes.add(hashDiagnostic(entry.step.delivery));
      }
    }
    if (!key.startsWith(APPLICATION_DELIVERY_PREFIX)) continue;
    const parsed = applicationDeliveryProofSchema.safeParse(value);
    if (!parsed.success || key !== applicationDeliveryKey(generation, parsed.data.delivery.digest)) return fail('delivery-proof-malformed');
    proofs.push(parsed.data);
    allowed.add(key);
  }
  const count = app.delivery.ordinal - 1;
  let coverage: ReturnType<typeof verifiedDeliveries>;
  try { coverage = verifiedDeliveries({ activityId, generation, ownerKey, inputDigest: lease.inputDigest,
    artifactDigest: lease.artifactDigest }, count, proofs, { steps: writes,
    current: hashDiagnostic(app.delivery.token), pending: !!app.settlement }); }
  catch { return fail('delivery-proof-malformed'); }
  const active = app.delivery.token;
  if (coverage.assessments.has(hashDiagnostic(active))) return fail('delivery-proof-malformed');
  const assessmentFor = (token: string) => token === active ? lease.assessment?.id : coverage.assessments.get(hashDiagnostic(token));
  const last = proofs.find(proof => proof.delivery.ordinal === count);
  if (lease.assessment) {
    if (app.settlement || app.settlementDigest || app.completed || proofs.some(proof => proof.receipt.id === lease.assessment!.id
      || proof.receipt.requestId === lease.assessment!.requestId)) return fail('delivery-proof-malformed');
  } else {
    if (!sameApplicationValue(lease.receipt, last?.receipt)) return fail('delivery-proof-malformed');
    if (last && !app.completed) {
      const outcome = app.settlement;
      if (!outcome || app.settlementDigest !== hashDiagnostic(JSON.stringify(outcome))
        || (last.outcome === 'failed' ? outcome.status !== 'failed' || outcome.reason !== last.reason
          : outcome.status !== 'answered' || !outcome.assessment || Array.isArray(outcome.assessment)
            || typeof outcome.assessment !== 'object')) return fail('delivery-proof-malformed');
    } else if (app.settlement || app.settlementDigest) return fail('delivery-proof-malformed');
  }
  const noExternalWrites = delivery ? !writes.has(hashDiagnostic(delivery)) : !writes.size;
  const evidence: { operationId: string; taskId: number; ordinal: number }[] = [];
  for (const [key, raw] of entries) {
    if (!key.startsWith('dispatcher:operation:')) continue;
    if (!key.startsWith(prefix)) return fail('journal-operation-generation');
    const id = key.slice(prefix.length);
    const operation = raw as DispatcherOperationRecord | null;
    if (!operation || !id || operation.generation !== generation || !digest(operation.requestDigest)) return fail('unknown-operation');

    const { ordinal, model, step, request, publisher, terminalOutcome } = operation;
    if (ordinal === undefined || !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= journal.count
      || ordinals.has(ordinal)) return fail('journal-ordinal-coverage');
    ordinals.add(ordinal);
    allowed.add(key);
    if (model) {
      if (request || step || publisher !== undefined || !Number.isSafeInteger(model.turn) || model.turn < 0
        || typeof model.assessmentId !== 'string' || !model.assessmentId.startsWith(`${activityId}.`)
        || !digest(model.assessmentId.slice(activityId.length + 1)) || model.assessmentId !== assessmentFor(model.delivery)
        || !model.delivery || !digest(model.profileDigest)
        || model.profileDigest !== lease.configuredSelection?.profileDigest || id !== modelSlotId(model.assessmentId, model.turn)) {
        return fail('journal-model-binding');
      }
    } else {
      if (operation.modelSend !== undefined || !request || !step || step.generation !== generation || step.activityId !== activityId
        || step.artifactDigest !== lease.artifactDigest || step.inputDigest !== lease.inputDigest
        || !step.delivery || step.delivery !== active && !assessmentFor(step.delivery)
        || !['GET', 'POST', 'PUT'].includes(request.method)) return fail('unknown-operation');
      let url: URL;
      try { url = new URL(request.url); } catch { return fail('unknown-operation'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) return fail('unknown-operation');
      if (step.scope === 'tool') {
        if (request.method !== 'GET' || publisher !== undefined || !Number.isSafeInteger(step.taskId) || step.taskId < 1
          || !digest(step.toolDigest) || !step.assessmentId || step.assessmentId !== assessmentFor(step.delivery)) return fail('journal-tool-binding');
      } else if (step.scope !== 'application' || publisher !== undefined && (publisher !== true
        || request.method !== 'GET' || url.pathname !== '/user')) return fail('unknown-operation');
    }
    const responseKey = `dispatcher:response:${id}`;
    if (operation.phase !== 'completed') {
      // Only a positively bound unknown mutation can resume its *own* consuming step.
      // Never repair a reservation, missing model reply or unrelated delivery here.
      if (!allowReadback || pendingReadback || operation.phase !== 'unknown' || model || terminalOutcome
        || !request || request.method === 'GET' || step?.scope !== 'application' || step.delivery !== active
        || app.settlement?.status !== 'answered' || !sameApplicationValue(operation.consumed, operationScope(lease))
        || entries.has(responseKey) || operation.responseDigest !== undefined) return fail('journal-operation-unsettled');
      pendingReadback = true;
      continue;
    }
    if (terminalOutcome !== undefined) {
      if (!model || operation.modelSend !== undefined || terminalOutcome !== 'not-sent' || operation.responseDigest !== undefined || entries.has(responseKey)) {
        return fail('journal-terminal-binding');
      }
      continue;
    }
    const response = entries.get(responseKey) as { sha256?: string; status?: number; contentType?: string } | undefined;
    if (model && !sentModel(operation, lease?.configuredSelection) || !digest(operation.responseDigest) || !response || response.sha256 !== operation.responseDigest
      || response.contentType !== 'application/json' || response.status !== 200 && (model || response.status !== 422)) {
      return fail('unbound-response-cache');
    }
    if (step?.scope === 'tool' && step.assessmentId === lease.receipt?.id
      && app.settlement?.status === 'answered' && response.status === 200) {
      evidence.push({ operationId: id, taskId: step.taskId, ordinal });
    }
    allowed.add(responseKey);
  }
  if (Number(pendingReadback) !== journal.unresolved) return fail('journal-unresolved');
  if (ordinals.size !== journal.count) return fail('journal-ordinal-coverage');
  for (const key of entries.keys()) {
    if (!allowed.has(key)) return fail(key.startsWith('dispatcher:response:') ? 'unbound-response-cache' : 'unsupported-runtime-state');
  }
  // Journal keys sort by digest. Restore original read order, not transport
  // completion order, and expose neither stored bodies nor SDK coordinates.
  return { ok: true, noExternalWrites, generationHasWrites: writes.size > 0, attention: coverage.attention,
    evidence: evidence.sort((a, b) => a.ordinal - b.ordinal).map(({ operationId, taskId }) => ({ operationId, taskId })) };
}

/** Only admission can initialize the journal. Missing, stale or mixed evidence
 * must never be treated as an empty budget, including after an isolate restart. */
async function loadDispatcherJournal(tx: DispatcherJournalTx, generation: number): Promise<DispatcherJournal> {
  const current = await tx.get<DispatcherJournal>(DISPATCHER_JOURNAL);
  if (!journalValid(current, generation) || await tx.get(DISPATCHER_OPERATIONS) !== undefined) {
    throw new Error('Dispatcher journal unavailable');
  }
  return current;
}

/** Entry, capacity and unresolved-state changes belong to the caller's fenced transaction. */
async function putDispatcherEntry(tx: DispatcherJournalTx, journal: DispatcherJournal, id: string,
  prior: DispatcherOperationRecord | undefined, next: DispatcherOperationRecord): Promise<void> {
  await tx.put(dispatcherEntryKey(journal, id), next);
  await tx.put(DISPATCHER_JOURNAL, { ...journal,
    count: journal.count + (prior ? 0 : 1), nextOrdinal: journal.nextOrdinal + (prior ? 0 : 1),
    unresolved: journal.unresolved + (next.phase === 'completed' ? 0 : 1) - (prior && prior.phase !== 'completed' ? 1 : 0),
  });
}
/** One atomic claim for all externally visible work. A second caller cannot
 * convert a reservation to an unknown, retry it, or release a corrupt reply. */
async function reserveDispatcherOperation(tx: DispatcherJournalTx, lease: DispatcherLease, activityId: string,
  id: string, operationLimit: number, entry: Omit<DispatcherOperationRecord, 'generation' | 'phase' | 'ordinal'>) {
  const { generation } = lease;
  const journal = await loadDispatcherJournal(tx, generation);
  const prior = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, id));
  const operationCount = journal.count;
  if (prior) {
    const existing = { ordinal: prior.ordinal, operationCount };
    if (prior.generation !== generation || prior.ordinal === undefined || !Number.isSafeInteger(prior.ordinal)
      || prior.ordinal < 0 || prior.ordinal >= operationCount || prior.requestDigest !== entry.requestDigest
      || !sameApplicationValue(prior.request ?? null, entry.request ?? null) || !sameOperationStep(prior.step, entry.step)
      || !sameApplicationValue(prior.model ?? null, entry.model ?? null) || prior.publisher !== entry.publisher
      || !sameApplicationValue(prior.consumed, entry.consumed)) {
      return { kind: 'conflict', ...existing } as const;
    }
    if (prior.phase === 'reserved') return { kind: 'pending', ...existing } as const;
    if (prior.phase === 'completed') {
      const response = await tx.get<NonNullable<DispatcherOperationRecord['response']>>(`dispatcher:response:${id}`);
      if (prior.model && prior.modelSend === undefined && prior.terminalOutcome === 'not-sent' && prior.responseDigest === undefined && response === undefined) {
        return { kind: 'conflict', ...existing } as const;
      }
      if ((prior.model ? sentModel(prior, lease.configuredSelection) : prior.modelSend === undefined)
        && validResponse(prior, response)) {
        if (prior.step?.scope === 'tool' && response.status === 200) {
          const correlation = { ...assessmentScope(lease), taskId: prior.step.taskId, toolCallDigest: prior.step.toolCallDigest,
            requestDigest: prior.requestDigest,
            logicalOrdinal: prior.ordinal, responseDigest: prior.responseDigest };
          await tx.put(DISPATCHER_LEASE, { ...lease, lastHandoff: { boundary: 'effect', correlation, replayed: true } });
        }
        return { kind: 'completed', response, responseDigest: prior.responseDigest, cause: prior.cause, ...existing } as const;
      }
      await putDispatcherEntry(tx, journal, id, prior, { ...prior, phase: 'unknown' });
    }
    return { kind: 'unknown', ...existing } as const;
  }
  if (journal.unresolved && entry.request && entry.request.method !== 'GET') return { kind: 'unknown', operationCount } as const;
  if (await tx.get(`dispatcher:response:${id}`) !== undefined) throw new Error('Unbound Dispatcher response');
  if (operationCount >= operationLimit) return { kind: 'denied', reason: 'operation-limit', activityId, lease, operationCount } as const;
  await putDispatcherEntry(tx, journal, id, undefined, { ...entry, generation, phase: 'reserved', ordinal: journal.nextOrdinal });
  return { kind: 'reserved', lease, ordinal: journal.nextOrdinal, operationCount: operationCount + 1 } as const;
}

const APPLICATION_RETIREMENT = 'application:retirement';
// Presence alone fences mixed state. Never decode retired authority or assume an old write failed.
async function applicationFenced(storage: Pick<DurableObjectStorage, 'get'>): Promise<boolean> {
  return await storage.get('prospective-admission') !== undefined
    || await storage.get('prospective-retirement') !== undefined
    || await storage.get('renovate:publication') !== undefined;
}
const dispatcherLog = createLogger('dispatcher-settlement');
interface ApprovedPacketRecord {
  preparationId: string; lane: string;
  attachment: { name: string; mediaType: string; size: number; sha256: string; locator: string };
  claim: { contextDigest: string; runId: number; runAttempt: number; head: string; base: string;
    mergeBase: string; workflowSha: string; sessionGeneration: number };
}

function sameApprovedPacketAttachment(a: ApprovedPacketRecord['attachment'], b: ApprovedPacketRecord['attachment']): boolean {
  return a.name === b.name && a.mediaType === b.mediaType && a.locator === b.locator
    && a.size === b.size && a.sha256 === b.sha256;
}

interface OperatorSyncState {
  operationId: string;
  sessionId: string;
  requestDigest: string;
  policyDigest: string;
  prefix: string;
  keys: string[];
  deadline: number;
  phase: 'prepared' | 'uploaded' | 'verified';
  manifestDigest: string | null;
  evidence: { filesVerified: number; bytesVerified: number } | null;
}

export type OperatorSyncResult = { ok: true; phase: OperatorSyncState['phase'] } | { ok: false; reason:
  'not-admitted' | 'invalid-scope' | 'conflict' | 'operation-limit' | 'authority-expired'
    | 'not-prepared' | 'sealed' | 'evidence-mismatch' };
export type WebhookStartResult = { ok: true; phase: 'queued'; readCapability: string } | AdmissionFailure;
export type WebhookReadResult = { ok: true; terminal: boolean; status: string; generation: number; result?: unknown } | {
  ok: false; reason: 'invalid-capability' | 'capability-expired' | 'not-ready' | 'consumed' | 'not-prepared' };
export type WebhookContinueResult = { ok: true; phase: 'queued' }
  | Extract<WebhookReadResult, { ok: false }>
  | { ok: false; reason: 'stale-publication' | 'stale-generation' | 'already-started' };

export interface OperatorRuntimePlan {
  activityId: string;
  deadline: number;
  invocationJson: string;
  receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt;
  executionContext: OperatorExecutionContext;
  inferenceSelection?: NativeOperatorInference;
  configuredSelection?: ConfiguredDispatcherInference;
  authFailure?: SafePiAuthFailure;
}

export interface OperatorReviewState {
  generation: number;
  repositoryId: number;
  pullRequest: number;
  head: string;
  releaseDigest: string;
  packageDigest: string;
  resourceDigest: string;
  packetDigest: string;
  requiredLanes: string[];
  lanes: Record<string, { resultDigest: string }>;
  sealedSyncOperationId: string | null;
  publication: null | {
    operationId: string;
    requestDigest: string;
    phase: 'reserved' | 'completed' | 'unknown';
    receipt?: { checkId: number; recordId: number };
  };
}

export type OperatorReviewResult = { ok: true; state: OperatorReviewState } | { ok: false; reason:
  'not-admitted' | 'invalid' | 'conflict' | 'stale-generation' | 'incomplete' | 'not-verified' | 'unknown' };

export interface BoundaryActivityBinding {
  repositoryId: number; pullRequest: number; contextDigest: string;
  session: { bucket: string; sessionId: string; generation: number };
}

const boundaryBindingSchema = z.strictObject({
  repositoryId: z.number().int().positive().safe(), pullRequest: z.number().int().positive().safe(),
  contextDigest: z.string().regex(/^[0-9a-f]{64}$/),
  session: z.strictObject({ bucket: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
    sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), generation: z.number().int().positive().safe() }),
});

interface AdmissionState {
  intent: OperatorActivityPreparation;
  boundary?: BoundaryActivityBinding;
  phase: ActivityAdmissionProjection['phase'];
  receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt | null;
  executionContext?: OperatorExecutionContext;
  invocationJson?: string;
  inferenceSelection?: NativeOperatorInference;
  configuredSelection?: ConfiguredDispatcherInference;
  authFailure?: SafePiAuthFailure;
  diagnosticsVersion?: 1;
  diagnosticBinding?: DiagnosticBinding;
  diagnosticFence?: FenceReason;
  diagnosticRecorderUnavailable?: boolean;
  drive?: OperatorDriveState;
  syncOperations?: Record<string, OperatorSyncState>;
  approvedPackets?: Record<string, ApprovedPacketRecord>;
  review?: OperatorReviewState;
  webhook?: { readVerifier: string; expiresAt: number; consumed: boolean; continuedGeneration?: number };
  ownerKey?: string;
  browserCollectionConsumed?: boolean;
  updatedAt?: number;
}

const syncIdentity = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const syncDigest = z.string().regex(/^[0-9a-f]{64}$/);
const approvedPacketSchema = z.strictObject({
  preparationId: syncIdentity, driveGeneration: z.number().int().positive().safe(),
  lane: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  mediaType: z.string().regex(/^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/),
  locator: syncIdentity, size: z.number().int().positive().max(8 * 1024 * 1024), sha256: syncDigest,
  bytes: z.instanceof(Uint8Array),
});
const syncPreparationSchema = z.strictObject({
  operationId: syncIdentity, sessionId: syncIdentity, requestDigest: syncDigest, policyDigest: syncDigest,
  prefix: z.string().min(2).max(2048),
  keys: z.array(z.string().min(1).max(4096)).min(1).max(128),
  deadline: z.number().finite().positive(),
});

function canonicalSyncPrefix(value: string, operationId: string): boolean {
  return value.endsWith(`/${operationId}/`) && !/[\\%\x00-\x1f\x7f]/.test(value)
    && value.slice(0, -1).split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
function canonicalSyncKey(value: string): boolean {
  return value.length > 0 && value.length <= 4096 && !/[\\%\x00-\x1f\x7f]/.test(value)
    && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

const reviewLaneIdentity = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const reviewPreparationStateSchema = z.strictObject({
  generation: z.number().int().positive().safe(), repositoryId: z.number().int().positive().safe(),
  pullRequest: z.number().int().positive().safe(), head: z.string().regex(/^[0-9a-f]{40}$/),
  releaseDigest: syncDigest, packageDigest: syncDigest, resourceDigest: syncDigest, packetDigest: syncDigest,
  requiredLanes: z.array(reviewLaneIdentity).min(1).max(64),
});

const driveUpdateSchema = z.strictObject({
  schemaVersion: z.literal(1),
  status: z.enum(['waiting', 'completed', 'failed']),
  checkpoint: z.json(),
  result: z.json().optional(),
});

type AdmissionFailure = Extract<ActivityAdmissionResult, { ok: false }>;

function isManagementReceipt(receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt): receipt is ManagementAdmissionReceipt {
  return 'selection' in receipt;
}

/** The atomic fence of generation zero proves this Dispatcher never reserved compute.
 * Absence of an SDK lease alone is not shutdown evidence for any begun/unknown drive.
 */
function neverStartedDispatcherCancellation(state: AdmissionState, lease?: DispatcherLease): boolean {
  return !lease && state.phase === 'queued' && !!state.receipt && isManagementReceipt(state.receipt)
    && state.receipt.selection.operator.profile === 'dispatcher'
    && state.receipt.selection.installation.policy.resourceProfileId === null
    && state.drive?.status === 'cancel-requested' && state.drive.generation === 1
    && state.drive.checkpoint === null && state.drive.result === null
    && state.diagnosticFence?.generation === 0 && state.diagnosticFence.boundary === 'fence'
    && state.diagnosticFence.code === 'cancelled' && state.diagnosticFence.uncertain === false;
}

function executionLoggingEnabled(receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt | null | undefined): boolean {
  return !receipt || !isManagementReceipt(receipt) || receipt.selection.operator.policy.loggingEnabled !== false;
}

/** Local-only identity. Never persist an admission, credential, or Pi view in a pending callback. */
function capturePin(generation: number, { receipt, executionContext }: Pick<AdmissionState, 'receipt' | 'executionContext'>) {
  try {
    if (!receipt || !executionContext || !isManagementReceipt(receipt) || receipt.selection.operator.profile !== 'dispatcher'
      || !Number.isSafeInteger(generation) || generation < 1) return;
    const { loggingEnabled } = receipt.selection.operator.policy;
    if (loggingEnabled !== undefined && loggingEnabled !== true) return;
    return hashDiagnostic(JSON.stringify([executionContext.activityId, generation, executionContext.owner,
      executionContext.artifactDigest, receipt]));
  } catch { return undefined; }
}

async function sha256(value: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function capabilityVerifier(capability: string): Promise<string> {
  return sha256(capability);
}

/** Bind the exact persisted invocation semantics to its server-generated activity identity. */
export async function createOperatorIntentDigest(operatorId: string, activityId: string,
  invocationJson: string): Promise<string> {
  const invocation = JSON.parse(invocationJson) as unknown;
  if (!z.json().safeParse(invocation).success) throw new Error('Invalid invocation');
  return sha256(JSON.stringify({ schemaVersion: 1, operatorId, activityId, invocation }));
}
function randomCapability(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function checkStart(state: AdmissionState, verifier: string): AdmissionFailure | null {
  if (state.phase === 'cancelled') return { ok: false, reason: 'admission-denied' };
  if (state.phase === 'queued') return { ok: false, reason: 'already-started' };
  if (state.intent.startVerifier !== verifier) return { ok: false, reason: 'invalid-capability' };
  const now = Date.now();
  if (!Number.isFinite(state.intent.deadline) || state.intent.deadline <= now) {
    return { ok: false, reason: 'authority-expired' };
  }
  if (!Number.isFinite(state.intent.startExpiresAt) || state.intent.startExpiresAt <= now) {
    return { ok: false, reason: 'capability-expired' };
  }
  return null;
}

/**
 * REQ-OPERATOR-016/017: Activity-owned admission and drive state. The authorized parent prepares
 * validated intent and a SHA-256 start verifier, with deadlines bounded by the
 * actual human authority. Neither raw capabilities nor human credentials enter
 * this ordering record. This binding must never be exposed to child Workers.
 * Registry RPC is outside local transactions. An uncertain response preserves
 * pending intent for same-ID reconciliation; it never creates a new execution.
 * Queued state is the durable execution intent, not proof that work has run.
 */
export class OperatorActivity extends Agent {
  #appEnv: AppEnv & { OPERATOR_REGISTRY: NonNullable<AppEnv['OPERATOR_REGISTRY']> };
  #reconciling?: Promise<void>;
  #modelControllers = new Set<AbortController>();
  #checkedJournalGeneration?: number;

  /** A missing keyed operation on a cold wake must not look like a new request.
   * Check the index once per generation/isolate, without loading response bodies.
   * This is not an authorization cache: each reservation still checks its live scope. */
  async #checkJournalAfterWake(generation: number) {
    if (this.#checkedJournalGeneration === generation) return;
    await this.ctx.storage.transaction(async tx => {
      const journal = await loadDispatcherJournal(tx, generation);
      const prefix = 'dispatcher:operation:';
      const ordinals = new Set<number>();
      let unresolved = 0;
      let startAfter: string | undefined;
      for (;;) {
        const page = await tx.list<DispatcherOperationRecord>({ prefix, startAfter, limit: 64 });
        for (const [key, record] of page) {
          const ordinal = record?.ordinal;
          if (!key.startsWith(`${prefix}${generation}:`) || record?.generation !== generation || ordinal === undefined
            || !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= journal.count || ordinals.has(ordinal)
            || !['completed', 'reserved', 'unknown'].includes(record.phase)) throw new Error('Damaged Dispatcher operation');
          if (record.model && (record.request || record.step || !Number.isSafeInteger(record.model.turn) || record.model.turn < 0
            || key !== dispatcherEntryKey(journal, modelSlotId(record.model.assessmentId, record.model.turn)))) {
            throw new Error('Misplaced Dispatcher generation');
          }
          ordinals.add(ordinal);
          if (record.phase !== 'completed') unresolved++;
          startAfter = key;
        }
        if (page.size < 64) break;
      }
      if (ordinals.size !== journal.count || unresolved !== journal.unresolved) throw new Error('Incomplete Dispatcher journal');
    });
    this.#checkedJournalGeneration = generation;
  }
  #diagnosticQueue: Promise<void> = Promise.resolve();
  readonly #capture: ReturnType<typeof createDispatcherCapture>;

  constructor(ctx: DurableObjectState, env: AppEnv) {
    recordActivityRpcCheckpoint(ctx, 'constructor-migration');
    super(ctx, env as unknown as Env);
    this.#appEnv = env as AppEnv & { OPERATOR_REGISTRY: NonNullable<AppEnv['OPERATOR_REGISTRY']> };
    this.#capture = createDispatcherCapture({ storage: ctx.storage, encryptionKey: () => this.#appEnv.ENCRYPTION_KEY,
      schedule: work => ctx.waitUntil(work), upload: item => this.#uploadCapture(item) });
    recordActivityRpcCheckpoint(ctx, 'agent-initialized');
  }

  /** Optional recorder work is isolated from every execution outcome and authorization. */
  #enqueueDiagnostic(run: () => Promise<void>): void {
    const next = this.#diagnosticQueue.then(run).catch(async () => {
      try {
        await this.ctx.storage.transaction(async tx => {
          const state = await tx.get<AdmissionState>('admission');
          if (state?.diagnosticsVersion === 1 && !state.diagnosticRecorderUnavailable) {
            await tx.put('admission', { ...state, diagnosticRecorderUnavailable: true });
          }
        });
      } catch { /* Recorder failure cannot replace execution, even if loss-marker persistence fails. */ }
    });
    this.#diagnosticQueue = next;
    this.ctx.waitUntil(next);
  }

  #observeSteps(generation: number, boundary: Boundary, correlation: Correlation): StepObserver {
    return (step, outcome) => this.#recordDiagnostic(generation, boundary, outcome,
      outcome === 'completed' ? 'none' : step.name.startsWith('settings-') ? 'profile-unavailable'
        : boundary === 'artifact' ? 'artifact-unavailable' : boundary === 'admission' ? 'authority-denied' : boundary === 'continuation'
        ? 'continuation-not-ready' : boundary === 'tool' ? 'tool-failed' : 'provider-failed',
      undefined, { ...correlation }, 'host', undefined, undefined, undefined, 'originating', undefined, step);
  }

  /** A closed refusal survives disabled optional logging. Never relabel a newer delivery. */
  async #assessmentFailure(lease: DispatcherLease, failure: DispatcherFunctionalFailure) {
    await this.ctx.storage.transaction(async tx => {
      const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (!live || live.functionalFailure || live.status !== 'running' || live.generation !== lease.generation || live.generation !== failure.generation
        || live.assessment?.id !== lease.assessment?.id || live.application.delivery.token !== lease.application.delivery.token) return;
      await tx.put(DISPATCHER_LEASE, { ...live, functionalFailure: { previousSuccess: live.lastHandoff, ...failure } });
    }).catch(() => undefined); // A recorder failure must not mask the refusal.
  }

  #recordDiagnostic(generation: number, boundary: Boundary, outcome: EventObservation['outcome'], code: ReasonCode = 'none',
    error?: unknown, correlation: Correlation = {}, owner: EventObservation['owner'] = 'host', terminalGeneration?: number,
    capturedError?: ErrorMetadata, affectedOperations?: DiagnosticCapsule['affectedOperations'],
    capturedErrorOrigin: EventObservation['origin'] = 'catching', preparation?: DiagnosticPreparation,
    step?: EventObservation['step']): void {
    // Capture the original value now, before any transformation/await. It never enters the queued closure.
    const metadata = capturedError ?? (error === undefined ? undefined : captureError(error));
    const observation: EventObservation = { timestamp: Date.now(), boundary, outcome, code, owner,
      evidence: 'observed', origin: metadata || step ? capturedErrorOrigin : 'state-transition', source: hostSource(boundary),
      correlation, ...(step ? { step } : {}), ...(metadata ? { error: metadata } : {}), ...(preparation ? { preparation } : {}) };
    this.#retainDiagnostic(generation, observation, affectedOperations, terminalGeneration);
  }

  #retainDiagnostic(generation: number, observation: EventObservation,
    affectedOperations?: DiagnosticCapsule['affectedOperations'], terminalGeneration?: number, affectedOperationsOmitted: number | null = null): void {
    const { preparation, correlation } = observation;
    this.#enqueueDiagnostic(async () => {
      await this.ctx.storage.transaction(async tx => {
        const state = await tx.get<AdmissionState>('admission');
        const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        const binding = lease ?? state?.diagnosticBinding;
        if (!state || !binding || binding.generation !== generation || state.diagnosticsVersion !== 1
          || !executionLoggingEnabled(state.receipt)) return;
        let affected = affectedOperations;
        let omitted = observation.error?.journal
          ? Math.max(0, observation.error.journal.unresolved - (affected?.length ?? 0)) : affectedOperationsOmitted;
        if (terminalGeneration !== undefined && !affected) {
          affected = [];
          const prefix = `dispatcher:operation:${generation}:`;
          const entries = await tx.list<DispatcherOperationRecord>({ prefix, limit: 32 });
          for (const [key, entry] of entries) {
            if (entry.generation !== generation || entry.phase === 'completed' || affected.length >= 8) continue;
            affected.push({ operationDigest: hashDiagnostic(key.slice(prefix.length)),
              effect: entry.request?.method === 'GET' ? 'read' : entry.request ? 'write'
                : entry.model ? 'none' : 'unknown',
              status: 'unknown' });
          }
          const journal = await tx.get<DispatcherJournal>(DISPATCHER_JOURNAL);
          if (journalValid(journal, generation) && journal.unresolved >= affected.length) {
            omitted = journal.unresolved - affected.length;
          }
        }
        // Preparation can finish after phase advancement. Compare only captured digests;
        // never borrow the successor's coordinates or retain a raw delivery token.
        let retained = observation;
        if (preparation && (lease?.application || correlation.deliveryDigest || correlation.submissionDigest)) {
          const scope = lease && operationScope(lease);
          if (!this.#leaseMatches(state, lease, generation) || !scope || !lease || lease.status !== 'running'
            || scope.deliveryDigest !== correlation.deliveryDigest || scope.rootDigest !== correlation.rootDigest
            || scope.submissionDigest !== correlation.submissionDigest) {
            retained = { ...observation, correlation: {} };
          }
        }
        await appendDiagnostic(tx, binding, retained, { ...(terminalGeneration === undefined ? {} : { terminalGeneration }),
          ...(affected ? { affectedOperations: affected, affectedOperationsOmitted: omitted } : {}) });
      });
    });
  }

  /** Store only parent-authorized input and the optional validated boundary. */
  async prepareAuthorized(intent: OperatorActivityPreparation,
    executionContext: OperatorExecutionContext, invocationJson = 'null',
    boundary?: BoundaryActivityBinding): Promise<ActivityAdmissionResult> {
    if (boundary && !boundaryBindingSchema.safeParse(boundary).success) {
      return { ok: false, reason: 'admission-denied' };
    }
    if (intent.activityId !== executionContext.activityId || intent.operatorId !== executionContext.operatorId) {
      return { ok: false, reason: 'admission-denied' };
    }
    try {
      if (new TextEncoder().encode(invocationJson).byteLength > 64 * 1024
        || intent.intentDigest !== await createOperatorIntentDigest(intent.operatorId, intent.activityId, invocationJson)) {
        return { ok: false, reason: 'admission-denied' };
      }
    } catch { return { ok: false, reason: 'admission-denied' }; }
    if (!Number.isFinite(intent.deadline) || intent.deadline > executionContext.expiresAt * 1000
      || intent.deadline <= Date.now()) return { ok: false, reason: 'authority-expired' };
    const ownerKey = await operatorOwnerKey(executionContext.owner);
    return this.ctx.storage.transaction<ActivityAdmissionResult>(async tx => {
      if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)) {
        return { ok: false, reason: 'admission-denied' };
      }
      if (await tx.get('admission')) return { ok: false, reason: 'already-prepared' };
      await tx.put<AdmissionState>('admission', { intent, phase: 'prepared', receipt: null, executionContext,
        invocationJson, ownerKey, ...(boundary ? { boundary: structuredClone(boundary) } : {}), updatedAt: Date.now() });
      return { ok: true, phase: 'prepared' };
    });
  }

  /** Parent-only read for a stopping session; contains no human or start credentials. */
  async getBoundaryStartBinding(activityId: string): Promise<BoundaryActivityBinding | null> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    return state?.intent.activityId === activityId && state.boundary
      ? structuredClone(state.boundary) : null;
  }

  /** Parent-only non-driving terminal metadata; no result bytes, JWT or capability leaves this read. */
  async getBoundaryPublicationState(activityId: string): Promise<{ binding: BoundaryActivityBinding;
    generation: number; status: 'completed' | 'failed'; collected: boolean } | null> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (state?.intent.activityId !== activityId || !state.boundary || !state.drive
      || state.drive.generation < 1 || state.phase !== 'queued'
      || (state.drive.status !== 'completed' && state.drive.status !== 'failed')) return null;
    return { binding: structuredClone(state.boundary), generation: state.drive.generation,
      status: state.drive.status, collected: state.webhook?.consumed === true };
  }

  /** Parent-only frozen publication inputs; never expose result bytes or execution credentials. */
  async getBoundaryPublicationEvidence(activityId: string): Promise<{
    inputDigest: string; packageDigest: string; policyDigest: string; acknowledgedHead: string | null;
    invocationJson: string;
    context: { repositoryId: number; pullRequest: number; head: string; base: string; mergeBase: string };
    resultDigest: string; packets: Array<{ lane: string; name: string; mediaType: string;
      size: number; sha256: string; locator: string }>;
  } | null> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (!state?.boundary || state.intent.activityId !== activityId || state.phase !== 'queued'
      || !state.webhook?.consumed || !state.drive || !['completed', 'failed'].includes(state.drive.status)
      || !state.receipt || !state.executionContext || !state.invocationJson) return null;
    try {
      const invocation = JSON.parse(state.invocationJson) as { inputDigest: string;
        input: { context: { repositoryId: number; pullRequest: number; head: string; base: string; mergeBase: string };
          acknowledgedHead: string | null } };
      const context = invocation.input.context;
      if (!syncDigest.safeParse(invocation.inputDigest).success
        || context.repositoryId !== state.boundary.repositoryId || context.pullRequest !== state.boundary.pullRequest
        || ![context.head, context.base, context.mergeBase].every(value => /^[0-9a-f]{40}$/.test(value))
        || !(invocation.input.acknowledgedHead === null
          || /^[0-9a-f]{40}$/.test(invocation.input.acknowledgedHead))) return null;
      if (!await this.approvedPacketClaimsCurrent(state)) return null;
      return { inputDigest: invocation.inputDigest, invocationJson: state.invocationJson,
        context: structuredClone(context),
        acknowledgedHead: invocation.input.acknowledgedHead,
        packageDigest: state.executionContext.artifactDigest, policyDigest: state.executionContext.policyDigest,
        resultDigest: await sha256(JSON.stringify(state.drive.result)),
        packets: Object.values(state.approvedPackets ?? {}).map(record => ({ lane: record.lane,
          ...structuredClone(record.attachment) })) };
    } catch { return null; }
  }

  /** Stop's exact binding wins durably over prepared, admitting and queued starts. */
  async cancelBoundaryStart(binding: BoundaryActivityBinding): Promise<{ ok: boolean }> {
    if (!boundaryBindingSchema.safeParse(binding).success) return { ok: false };
    const result = await this.ctx.storage.transaction(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      if (!state?.boundary || JSON.stringify(state.boundary) !== JSON.stringify(binding)) return { ok: false };
      if (state.phase === 'cancelled') return { ok: true };
      const drive = state.drive && (state.drive.status === 'running' || state.drive.status === 'waiting')
        ? { ...state.drive, generation: state.drive.generation + 1, status: 'cancel-requested' as const } : state.drive;
      await tx.put<AdmissionState>('admission', { ...state, phase: 'cancelled', drive,
        intent: { ...state.intent, startVerifier: '' }, updatedAt: Date.now() });
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (lease && lease.status !== 'settled') await tx.put(DISPATCHER_LEASE, { ...lease, status: 'unknown' });
      return { ok: true };
    });
    if (result.ok) {
      for (const controller of this.#modelControllers) controller.abort();
      await this.publishBrowserSummary().catch(() => {});
    }
    return result;
  }

  private async boundaryClaimCurrent(state: AdmissionState): Promise<boolean> {
    if (!state.boundary) return true;
    try {
      const guard = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').getBoundaryStartGuard(state.intent.activityId);
      return !!guard?.claimed && guard.repositoryId === state.boundary.repositoryId
        && guard.pullRequest === state.boundary.pullRequest
        && 'contextDigest' in guard && guard.contextDigest === state.boundary.contextDigest
        && JSON.stringify(guard.session) === JSON.stringify(state.boundary.session);
    } catch { return false; }
  }

  private async boundaryCurrent(state: AdmissionState): Promise<boolean> {
    if (!state.boundary) return true;
    if (state.phase === 'cancelled' || !state.executionContext || state.intent.deadline <= Date.now()
      || state.executionContext.expiresAt * 1000 <= Date.now() || !this.#appEnv.USAGE_DB) return false;
    try {
      const { D1SessionRepository } = await import('../lib/session-repository');
      if (!await new D1SessionRepository(this.#appEnv.USAGE_DB).isBoundaryActionStartCurrent(
        state.boundary.session.bucket, state.boundary.session.sessionId, state.boundary.session.generation,
        state.intent.activityId)) return false;
      if (!await this.boundaryClaimCurrent(state)) return false;
      const sealed = await openOperatorExecutionAccess(state.executionContext, this.#appEnv);
      if (sealed.accessJwt === undefined) return false;
      const current = await requireOperatorHumanContext(new Request('https://codeflare.invalid/', {
        headers: { 'cf-access-jwt-assertion': sealed.accessJwt },
      }), this.#appEnv, sealed.human.email);
      if (current.human.subject !== sealed.human.subject || current.human.issuer !== sealed.human.issuer
        || current.human.email.toLowerCase() !== sealed.human.email.toLowerCase()
        || JSON.stringify(current.human.audiences) !== JSON.stringify(sealed.human.audiences)
        || await operatorOwnerKey(current.human) !== state.ownerKey) return false;
      if (!('installationId' in state.intent)) return false;
      const selection = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry')
        .resolveManagementExecution(state.intent.installationId, state.ownerKey);
      return selection.ok && canInvokeOperator(current.human, selection.value.operator);
    } catch { return false; }
  }

  /** Replace protected authority only through same-owner reauthentication. */
  async reauthenticate(human: VerifiedHumanAccessClaims, accessJwt: string): Promise<OperatorExecutionProjection> {
    const record = await this.ctx.storage.get<AdmissionState>('admission');
    if (!record?.executionContext) throw new AppError('NOT_FOUND', 404, 'Operator execution context not found');
    const previous = record.executionContext;
    const currentHuman = await resolveOperatorGroupIdentity(human, accessJwt);
    const replacement = await reauthenticateOperatorExecution(previous, currentHuman, accessJwt, this.#appEnv);
    await this.ctx.storage.transaction(async tx => {
      const current = await tx.get<AdmissionState>('admission');
      if (!current?.executionContext) throw new AppError('NOT_FOUND', 404, 'Operator execution context not found');
      if (current.executionContext.protectedAccessCiphertext !== previous.protectedAccessCiphertext) {
        throw new AppError('CONFLICT', 409, 'Operator authority changed; refresh before retrying');
      }
      await tx.put<AdmissionState>('admission', { ...current, intent: {
        ...current.intent, deadline: Math.min(current.intent.deadline, replacement.expiresAt * 1000),
      }, executionContext: replacement });
    });
    return projectOperatorExecution(replacement);
  }

  /** A corrected build may not sidestep a live, uncertain or externally effective run. */
  async agentTestRepairable(ownerKey: string, installationId: string): Promise<boolean> {
    return this.ctx.storage.transaction(async tx => {
      const { state, entries } = await this.#applicationExecutionSnapshot(tx);
      if (!state?.drive || state.drive.status !== 'failed' || state.ownerKey !== ownerKey || !state.receipt
        || !isManagementReceipt(state.receipt) || state.receipt.installationId !== installationId
        || state.receipt.selection.installation.personalOwnerKey !== ownerKey
        || state.receipt.selection.release.requestedCapabilities.some(name => name.startsWith('mcp:'))) return false;
      const accounting = applicationJournalAccounting(entries, state.drive.generation, state.intent.activityId, undefined, ownerKey);
      return accounting.ok && accounting.noExternalWrites && !accounting.attention;
    });
  }

  /** Authorize the pre-index start gap from the durable owner binding, without exposing prepared state. */
  async ownsPrepared(ownerKey: string): Promise<boolean> {
    if (!syncDigest.safeParse(ownerKey).success) return false;
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    return state?.ownerKey === ownerKey && (state.phase === 'prepared' || state.phase === 'admitting');
  }

  /** Local-only historical/runtime facts. This method deliberately does not resume
   * an Activity, resolve Registry authority, publish a summary, or contact an SDK. */
  async readApplicationExecutionFacts(input: ApplicationExecutionAuthority): Promise<ApplicationExecutionFacts> {
    let capture: RawCapture | undefined;
    let observedFingerprint: string | undefined, atomicFingerprint: string | undefined;
    try {
      const authority = structuredClone(input);
      await this.#validateApplicationExecutionAuthority(authority);
      if (authority.original.delivery) return await this.#readApplicationDelivery(authority);
      const observation = await this.#applicationExecutionCapture(authority);
      capture = observation.capture; observedFingerprint = observation.fingerprint;
      return await this.ctx.storage.transaction<ApplicationExecutionFacts>(async tx => {
        const snapshot = await this.#applicationExecutionSnapshot(tx, undefined, !!capture);
        atomicFingerprint = snapshot.captureFingerprint;
        if (!await this.#applicationExecutionBinding(authority, snapshot)) return { status: 'unavailable' };
        if (await this.#applicationNeverStarted(authority, snapshot)) {
          const proofVersion = await this.#applicationExecutionVersion(authority, snapshot);
          return authority.current.deadline <= Date.now() ? { status: 'unavailable' } : {
            status: 'never-started', activityId: authority.original.activityId, proofVersion,
            retired: snapshot.retirement === authority.original.activityId };
        }
        return await this.#applicationCompletedExecution(authority, snapshot);
      });
    } catch (error) {
      capture?.record('application-execution-error', () => error);
      return { status: 'unavailable' };
    } finally {
      await this.#correlateApplicationCapture(capture, observedFingerprint, atomicFingerprint);
      try { await capture?.finish('complete'); } catch { /* Observation never changes proof or retirement. */ }
    }
  }

  /** Registry-only metadata inspection. Never captures or returns historical payloads. */
  async readApplicationCoordinationFacts(input: ApplicationCoordinationAuthority): Promise<ApplicationCoordinationFacts> {
    try {
      const authority = structuredClone(input);
      const state = await this.ctx.storage.get<AdmissionState>('admission');
      const owner = authority.original.owner ?? state?.executionContext?.owner;
      if (!owner || authority.original.ownerKey !== await operatorOwnerKey(owner)) return { status: 'unavailable' };
      const bound: ApplicationExecutionAuthority = { ...authority, original: { ...authority.original, owner } };
      await this.#validateApplicationExecutionAuthority(bound, true);
      if (bound.original.delivery) {
        const facts = await this.#readApplicationDelivery(bound);
        if (facts.status !== 'delivery') return { status: 'held', reason: 'delivery-unproven' };
        return facts.noExternalWrites ? { status: 'safe', outcome: facts.outcome,
          terminalAt: facts.terminalAt, fenced: true, noExternalWrites: true }
          : { status: 'held', reason: 'source-write' };
      }
      const facts = await this.readRecoveryFacts({ human: authority.current.human,
        deadline: authority.current.deadline, original: bound.original, ledger: authority.ledger });
      if (!facts.resettable) return { status: 'held', reason: facts.reason };
      // Abandonment proof closes authority, not the unknown SDK outcome.
      if (facts.reason !== 'never-started') return { status: 'held', reason: 'explicit-recovery-required' };
      const terminalAt = facts.origin.terminalAt;
      if (!Number.isSafeInteger(terminalAt) || terminalAt! <= 0 || terminalAt! > Date.now()) {
        return { status: 'held', reason: 'closure-time-unavailable' };
      }
      return { status: 'safe', outcome: 'never-started',
        terminalAt: terminalAt!, fenced: true, noExternalWrites: true };
    } catch { return { status: 'unavailable' }; }
  }

  /** Compact private proof is sufficient after its delivery is retired. Later
   * deliveries/journals/results are deliberately not prerequisites for this read. */
  async #readApplicationDelivery(authority: OriginalExecutionProof): Promise<ApplicationExecutionFacts> {
    return this.ctx.storage.transaction<ApplicationExecutionFacts>(async tx => {
      const snapshot: ApplicationExecutionSnapshot = { state: await tx.get<AdmissionState>('admission'),
        retirement: await tx.get<string>(APPLICATION_RETIREMENT),
        ownedSession: await tx.get<unknown>('ownedSession'), entries: new Map() };
      if (await applicationFenced(tx) || !authority.ledger.ok || !authority.ledger.receipt || !authority.original.pins
        || !await this.#applicationExecutionBinding(authority, snapshot)) return { status: 'unavailable' };
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      const generation = authority.original.generation ?? lease?.generation;
      const origin = authority.original.delivery!;
      if (!Number.isSafeInteger(generation) || generation! < 1) return { status: 'unavailable' };
      const parsed = applicationDeliveryProofSchema.safeParse(await tx.get(applicationDeliveryKey(generation!, origin.deliveryDigest)));
      if (!parsed.success) return { status: 'unavailable' };
      const proof = parsed.data, state = snapshot.state!;
      if (proof.activityId !== authority.original.activityId || proof.ownerKey !== authority.original.ownerKey
        || proof.generation !== generation || proof.artifactDigest !== authority.original.pins.bundleDigest
        || proof.artifactDigest !== state.executionContext?.artifactDigest || proof.inputDigest !== state.receipt?.intentDigest
        || proof.delivery.digest !== origin.deliveryDigest || !validDelivery(proof)) return { status: 'unavailable' };
      if (!lease || lease.hosting !== 'application' || lease.generation !== proof.generation
        || lease.artifactDigest !== proof.artifactDigest || lease.inputDigest !== proof.inputDigest
        || lease.expiresAt !== state.receipt?.deadline || lease.application.delivery.ordinal <= proof.delivery.ordinal
        // A settled reply is not a retired business step. The fresh consumer may
        // still publish, so do not release its claim until that decision commits.
        || lease.application.delivery.ordinal === proof.delivery.ordinal + 1 && !lease.application.completed && !lease.assessment
        || hashDiagnostic(lease.application.delivery.token) === origin.deliveryDigest || authority.current.deadline <= Date.now()) {
        return { status: 'unavailable' };
      }
      return { status: 'delivery', activityId: proof.activityId, generation: proof.generation,
        releaseDigest: proof.artifactDigest, inputDigest: proof.inputDigest, terminalAt: proof.terminalAt,
        settled: true, fenced: true,
        outcome: proof.outcome, noExternalWrites: proof.noExternalWrites };
    });
  }

  /** Explicit owner recovery is read-only: no resume, SDK observation, retirement,
   * lease change or fabricated active execution. The original ledger and local
   * owner binding, not application payloads, select the inspected Activity. */
  async readRecoveryFacts(input: import('./application-recovery').RecoveryFactsRequest): Promise<import('./application-recovery').RecoveryFacts> {
    try {
      const request = structuredClone(input);
      const { human } = request;
      const stored = await this.ctx.storage.get<AdmissionState>('admission');
      const owner = request.original.owner ?? stored?.executionContext?.owner;
      if (!owner) return { resettable: false, reason: 'original-owner-binding-missing' };
      const original = { ...request.original, owner };
      if (request.deadline <= Date.now() || human.expiresAt * 1000 < request.deadline) return { resettable: false, reason: 'authority-expired' };
      if (original.ownerKey !== await operatorOwnerKey(original.owner)) return { resettable: false, reason: 'original-owner-binding-mismatch' };
      if (!syncIdentity.safeParse(original.activityId).success || !this.#appEnv.OPERATOR_ACTIVITY
        || this.#appEnv.OPERATOR_ACTIVITY.idFromName(original.activityId).toString() !== this.ctx.id.toString()) {
        return { resettable: false, reason: 'original-activity-mismatch' };
      }
      if (!request.ledger.ok || request.ledger.receipt === undefined) return { resettable: false, reason: 'ledger-unavailable' };
      if (original.delivery) {
        const proof: OriginalExecutionProof = { original, ledger: request.ledger, current: { deadline: request.deadline } };
        const facts = await this.#readApplicationDelivery(proof);
        if (facts.status !== 'delivery') return { resettable: false, reason: 'delivery-unproven' };
        if (!facts.noExternalWrites) return { resettable: false, reason: 'source-write' };
        if (!stored || request.deadline <= Date.now()) return { resettable: false, reason: 'authority-expired' };
        return { resettable: true, reason: 'fenced-no-write',
          proofDigest: await sha256(JSON.stringify([original, request.ledger, facts])),
          origin: { generation: facts.generation, deadline: stored.intent.deadline, terminalAt: facts.terminalAt } };
      }
      return await this.ctx.storage.transaction<import('./application-recovery').RecoveryFacts>(async tx => {
        const snapshot = await this.#applicationExecutionSnapshot(tx);
        // These existing local predicates only read original/ledger and the
        // authority deadline. No runtime binding or active Activity is invented.
        const proof: OriginalExecutionProof = { original, ledger: request.ledger, current: { deadline: request.deadline } };
        if (snapshot.state && snapshot.state.ownerKey !== original.ownerKey) return { resettable: false, reason: 'original-stored-owner-mismatch' };
        if (snapshot.ownedSession !== undefined) return { resettable: false, reason: 'owned-session-present' };
        if (request.ledger.ok && request.ledger.receipt === null && snapshot.state?.phase === 'queued') {
          return { resettable: false, reason: 'ledger-missing' };
        }
        if (request.ledger.ok && request.ledger.receipt) {
          if (request.ledger.receipt.activityId !== original.activityId) return { resettable: false, reason: 'ledger-activity-mismatch' };
          if (request.ledger.receipt.installationId !== original.installationId) return { resettable: false, reason: 'ledger-installation-mismatch' };
          if (!sameApplicationValue(snapshot.state?.receipt, request.ledger.receipt)) return { resettable: false, reason: 'ledger-local-receipt-mismatch' };
        }
        if (!await this.#applicationExecutionBinding(proof, snapshot)) return { resettable: false, reason: 'original-binding-mismatch' };
        const state = snapshot.state;
        const success = async (reason: string, generation: number): Promise<import('./application-recovery').RecoveryFacts> => ({
          resettable: true, reason, proofDigest: await this.#applicationExecutionVersion(proof, snapshot),
          origin: { generation, deadline: state?.intent.deadline ?? request.deadline,
            ...(Number.isSafeInteger(state?.diagnosticFence?.timestamp) && state!.diagnosticFence!.timestamp > 0
              && state!.diagnosticFence!.timestamp <= Date.now() ? { terminalAt: state!.diagnosticFence!.timestamp } : {}) },
          ...(original.ownerKey !== await operatorOwnerKey(human) || state?.invocationJson === undefined
            ? {} : { invocation: JSON.parse(state.invocationJson) }),
        });
        const neverStarted = await this.#applicationNeverStarted(proof, snapshot);
        // The old retirement transaction already proved non-start. A missing
        // admission by itself is never equivalent to this persisted fence.
        if (neverStarted && snapshot.retirement === original.activityId) {
          return success('never-started', state?.diagnosticBinding?.generation ?? state?.drive?.generation ?? 1);
        }
        if (!original.pins) return { resettable: false, reason: 'original-pins-missing' };
        if (!request.ledger.ok || !request.ledger.receipt) return { resettable: false, reason: 'ledger-missing' };
        if (neverStarted && state?.drive?.status === 'unknown'
          && state.drive.generation > (state.diagnosticBinding?.generation ?? Number.MAX_SAFE_INTEGER)) {
          return success('never-started', state.diagnosticBinding!.generation);
        }
        const entries = snapshot.entries;
        const journal = entries.get(DISPATCHER_JOURNAL) as DispatcherJournal | undefined;
        if (!state?.receipt || !isManagementReceipt(state.receipt) || !state.executionContext) return { resettable: false, reason: 'original-admission-missing' };
        const lease = entries.get(DISPATCHER_LEASE) as DispatcherLease | undefined;
        if (!journal) return { resettable: false, reason: 'journal-missing' };
        const generation = journal.generation;
        if (!Number.isSafeInteger(generation) || generation < 1) return { resettable: false, reason: 'journal-header-malformed' };
        const accounting = applicationJournalAccounting(entries, generation, original.activityId, undefined, state.ownerKey);
        if (!accounting.ok) return { resettable: false, reason: accounting.reason };
        if (!state.drive) return { resettable: false, reason: 'drive-missing' };
        if (!Number.isSafeInteger(state.drive.generation) || state.drive.generation < 1) return { resettable: false, reason: 'drive-generation-malformed' };
        if (state.drive.generation <= generation!) return { resettable: false, reason: 'drive-generation-current' };
        if (!['unknown', 'cancel-requested'].includes(state.drive.status)) return { resettable: false, reason: 'drive-status-unfenced' };
        if (!state.diagnosticFence) return { resettable: false, reason: 'generation-fence-missing' };
        if (!Number.isSafeInteger(state.diagnosticFence.generation) || state.diagnosticFence.generation < 0) return { resettable: false, reason: 'generation-fence-malformed' };
        if (state.diagnosticFence.generation < generation!) return { resettable: false, reason: 'generation-fence-stale' };
        if (!lease || lease.generation !== generation || lease.artifactDigest !== state.executionContext.artifactDigest
          || lease.inputDigest !== state.receipt.intentDigest || lease.expiresAt !== state.receipt.deadline) {
          return { resettable: false, reason: 'lease-binding-mismatch' };
        }
        if (!accounting.noExternalWrites) return { resettable: false, reason: 'source-write' };
        if (request.deadline <= Date.now()) return { resettable: false, reason: 'authority-expired' };
        return success('fenced-no-write', generation!);
      });
    } catch { return { resettable: false, reason: 'facts-unavailable' }; }
  }

  /** Recheck the same complete snapshot and fence in the prepare/start/drive
   * transaction order. No caller-supplied eligibility or safe-to-retry flags. */
  async retireApplicationExecution(input: ApplicationExecutionAuthority): Promise<ApplicationExecutionRetirement> {
    let capture: RawCapture | undefined;
    let observedFingerprint: string | undefined, atomicFingerprint: string | undefined;
    try {
      const authority = structuredClone(input);
      await this.#validateApplicationExecutionAuthority(authority);
      if (!syncDigest.safeParse(authority.proofVersion).success) return { status: 'conflict' };
      const observation = await this.#applicationExecutionCapture(authority);
      capture = observation.capture; observedFingerprint = observation.fingerprint;
      return await this.ctx.storage.transaction<ApplicationExecutionRetirement>(async tx => {
        const snapshot = await this.#applicationExecutionSnapshot(tx, undefined, !!capture);
        atomicFingerprint = snapshot.captureFingerprint;
        if (!await this.#applicationExecutionBinding(authority, snapshot)
          || !await this.#applicationNeverStarted(authority, snapshot)) return { status: 'unavailable' };
        const proofVersion = await this.#applicationExecutionVersion(authority, snapshot);
        if (authority.current.deadline <= Date.now()) return { status: 'unavailable' };
        // Exact stored retirement is an idempotent acknowledgement, not new work.
        if (snapshot.retirement === authority.original.activityId) return {
          status: 'retired', activityId: authority.original.activityId, proofVersion };
        if (proofVersion !== authority.proofVersion) return { status: 'conflict' };
        if (authority.current.deadline <= Date.now()) return { status: 'unavailable' };
        const state = snapshot.state;
        // Keep the original storage fence. It also rejects a delayed preparation
        // when the independently verified ledger and local Activity were absent.
        await tx.put(APPLICATION_RETIREMENT, authority.original.activityId);
        if (state && !state.drive) {
          const now = Date.now();
          if (state.phase !== 'queued') {
            await tx.put<AdmissionState>('admission', { ...state, phase: 'cancelled',
              intent: { ...state.intent, startVerifier: '' }, updatedAt: now });
          } else {
            await tx.put<AdmissionState>('admission', { ...state,
              drive: { generation: 1, status: 'cancel-requested', checkpoint: null, result: null },
              diagnosticFence: { generation: 0, timestamp: now, boundary: 'fence', code: 'cancelled', uncertain: false },
              diagnosticsVersion: 1, diagnosticBinding: { generation: 0,
                artifactDigest: state.executionContext!.artifactDigest, inputDigest: state.receipt!.intentDigest }, updatedAt: now });
          }
        }
        if (authority.current.deadline <= Date.now()) throw new Error('Application execution authority expired');
        return { status: 'retired', activityId: authority.original.activityId, proofVersion };
      });
    } catch (error) {
      capture?.record('application-execution-error', () => error);
      return { status: 'unavailable' };
    } finally {
      await this.#correlateApplicationCapture(capture, observedFingerprint, atomicFingerprint);
      try { await capture?.finish('complete'); } catch { /* Observation never changes proof or retirement. */ }
    }
  }

  async #validateApplicationExecutionAuthority(authority: ApplicationExecutionAuthority, coordination = false): Promise<void> {
    const owner = z.object({ subject: z.string().min(1).max(512), email: z.string().email().max(320),
      issuer: z.string().min(1).max(2048), audiences: z.array(z.string().min(1).max(512)).min(1).max(16) });
    const sourceIdentity = z.union([z.number().int().positive().safe(), z.string().regex(/^local-[a-f0-9]{64}$/)]);
    z.object({ version: z.literal(1), current: z.object({ principal: z.literal('operator'), ownerKey: syncDigest,
      sourceId: z.string(), sourceRepositoryId: sourceIdentity, operatorId: syncIdentity,
      installationId: syncIdentity, activityId: syncIdentity, generation: z.number().int().positive().safe(),
      deadline: z.number().int().positive().safe(), human: owner.extend({ expiresAt: z.number().int().positive() }) }),
    original: z.strictObject({ activityId: syncIdentity, installationId: syncIdentity, operatorId: syncIdentity,
      sourceRepositoryId: sourceIdentity, ownerKey: syncDigest, owner,
      invocationJson: z.string().optional(),
      delivery: z.strictObject({ deliveryDigest: syncDigest }).optional(), generation: z.number().int().positive().safe().optional(), pins: z.strictObject({
        operatorRevision: z.number().int().positive().safe(), installationRevision: z.number().int().positive().safe(),
        controlsRevision: z.number().int().nonnegative().safe(), releaseId: syncIdentity, bundleDigest: syncDigest }) }),
    ledger: z.union([z.strictObject({ ok: z.literal(false) }),
      z.strictObject({ ok: z.literal(true), receipt: z.unknown() })]),
    observationLoggingEnabled: z.boolean().optional(), proofVersion: syncDigest.optional(),
    }).parse(authority);
    const { current, original } = authority;
    if (current.deadline <= Date.now() || current.human.expiresAt * 1000 < current.deadline
      || (!coordination && current.ownerKey !== original.ownerKey) || current.ownerKey !== await operatorOwnerKey(current.human)
      || coordination && current.operatorId !== original.operatorId
      || original.ownerKey !== await operatorOwnerKey({ ...original.owner, audiences: [...original.owner.audiences] })
      || current.sourceId !== String(original.sourceRepositoryId)
      || current.sourceRepositoryId !== original.sourceRepositoryId
      || authority.ledger.ok !== true || !this.#appEnv.OPERATOR_ACTIVITY
      || this.#appEnv.OPERATOR_ACTIVITY.idFromName(original.activityId).toString() !== this.ctx.id.toString()
      || original.invocationJson !== undefined && (new TextEncoder().encode(original.invocationJson).byteLength > 64 * 1024
        || !z.json().safeParse(JSON.parse(original.invocationJson)).success)) throw new Error('Application execution authority unavailable');
    // Current and original installation IDs may differ only after Registry has
    // independently established their same source/owner scope. Neither is chosen
    // by the target Activity or read from an application checkpoint.
  }

  async #correlateApplicationCapture(capture: RawCapture | undefined, observed: string | undefined, atomic: string | undefined) {
    if (!capture || observed && observed === atomic) return;
    capture.record('application-execution-correlation', () => ({ status: 'incomplete' }));
    try { await capture.flush?.(); } catch { /* Failed archival is already incomplete. */ }
    capture.defer?.(async () => { throw new Error('Atomic execution snapshot differs from captured observation'); });
  }

  async #applicationExecutionCapture(authority: ApplicationExecutionAuthority): Promise<{ capture?: RawCapture; fingerprint?: string }> {
    if (authority.observationLoggingEnabled !== true) return {};
    let capture: RawCapture | undefined;
    try {
      const state = await this.ctx.storage.get<AdmissionState>('admission');
      if (await applicationFenced(this.ctx.storage)) return {};
      const retirement = await this.ctx.storage.get<string>(APPLICATION_RETIREMENT);
      // Ownership and immutable admission policy authorize capture independently
      // of execution safety, so raw evidence survives an unsafe-record refusal.
      if (state?.receipt && isManagementReceipt(state.receipt)
        && executionLoggingEnabled(state.receipt)
        && (state.receipt.selection.operator.policy.loggingEnabled === undefined
          || typeof state.receipt.selection.operator.policy.loggingEnabled === 'boolean')
        && await this.#applicationExecutionBinding(authority,
          { state, retirement, ownedSession: undefined, entries: new Map() })) {
        capture = createRawCapture({ enabled: true, binding: {
          ownerKey: authority.original.ownerKey, installationId: authority.original.installationId,
          releaseId: state.receipt.selection.release.id, captureId: crypto.randomUUID(),
          scope: { kind: 'activity', activityId: authority.original.activityId, generation: state.drive?.generation || 1 } },
        storage: () => createOwnerRawCaptureStorage(this.#appEnv, this.ctx.storage, async () => {
          const current = await this.ctx.storage.get<AdmissionState>('admission');
          if (!current || current.ownerKey !== state.ownerKey
            || !sameApplicationValue(current.executionContext?.owner, state.executionContext?.owner)
            || !sameApplicationValue(current.receipt, state.receipt)) throw new Error('Raw capture unavailable');
        }), schedule: work => this.ctx.waitUntil(work) });
        capture.record('application-execution-ledger', () => authority.ledger);
        await capture.flush?.();
        // Archival I/O runs outside the business transaction and drains each
        // record. Atomic revalidation below retains only compact fingerprints.
        const observed = await this.#applicationExecutionSnapshot(this.ctx.storage, capture, true);
        return { capture, fingerprint: observed.captureFingerprint };
      }
    } catch (error) {
      capture?.record('application-execution-error', () => error);
      // Optional observation failure cannot change execution proof.
    }
    return { capture };
  }

  async #applicationExecutionSnapshot(tx: Pick<DurableObjectTransaction, 'get' | 'list'>,
    capture?: RawCapture, fingerprint = false, active?: VerifiedReplies): Promise<ApplicationExecutionSnapshot> {
    let hash = fingerprint ? createHash('sha256') : undefined;
    const observe = async (stage: string, value: unknown) => {
      try { hash?.update(JSON.stringify(captureRawValue({ stage, value }))); }
      catch { hash = undefined; } // Unprovable capture correlation cannot change execution eligibility.
      try { capture?.record(stage, () => value); await capture?.flush?.(); }
      catch { /* Failed optional archival is already incomplete; keep the proof independent. */ }
    };
    const state = await tx.get<AdmissionState>('admission');
    if (await applicationFenced(tx)) throw new Error('Unsupported application state');
    const retirement = await tx.get<string>(APPLICATION_RETIREMENT);
    await observe('application-execution-original', { state, retirement });
    try {
      const ownedSession = await tx.get<unknown>('ownedSession');
      await observe('application-execution-local', { ownedSession });
      const entries = new Map<string, unknown>();
      const previous = active?.previous;
      const operationPrefix = `dispatcher:operation:${state?.drive?.generation}:`;
      for await (const page of executionPages(tx, !!active, !!previous)) {
        for (const [key, value] of page) {
          if (capture || fingerprint) await observe('application-execution-runtime', [[key, value]]);
          // Diagnostics are not execution/effect evidence and may arrive after a fence.
          if (key.startsWith('dispatcher:diagnostics:')) continue;
          if (key.startsWith('dispatcher:operation:')) {
            const proof = applicationOperationProof(value);
            entries.set(key, proof);
            if (previous && key.startsWith(operationPrefix)) {
              const responseKey = `dispatcher:response:${key.slice(operationPrefix.length)}`;
              // The journal and all operation bindings are read afresh in this
              // transaction. Only an unchanged completed slot can reuse its digest.
              if (previous.has(responseKey) && sameApplicationValue(previous.get(key), proof)) {
                entries.set(responseKey, previous.get(responseKey));
              } else {
                const reply = await tx.get(responseKey, { noCache: true });
                if (reply !== undefined) entries.set(responseKey, responseProof(reply));
              }
            }
          } else if (key === DISPATCHER_LEASE || key === DISPATCHER_PROFILE_LEASE || key === DISPATCHER_JOURNAL
            || key === `dispatcher:result:${state?.drive?.generation}`) entries.set(key, value);
          else if (key.startsWith(APPLICATION_DELIVERY_PREFIX)) {
            const proof = applicationDeliveryProofSchema.safeParse(value);
            entries.set(key, proof.success ? proof.data : null);
          } else if (key.startsWith('dispatcher:response:')) {
            entries.set(key, responseProof(value));
          } else if (/^dispatcher:result:[1-9][0-9]*$/.test(key)) {
            entries.set(key, true);
          } else entries.set('unexpected-runtime-state', true); // One presence bit fences work; payloads and their keys add no proof.
        }
      }
      return { state, retirement, ownedSession, entries,
        ...(hash ? { captureFingerprint: hash.digest('hex') } : {}) };
    } catch (error) {
      capture?.record('application-execution-error', () => error);
      throw error;
    }
  }

  async #applicationExecutionBinding(authority: OriginalExecutionProof,
    snapshot: ApplicationExecutionSnapshot): Promise<boolean> {
    const { original, ledger } = authority;
    if (!ledger.ok || ledger.receipt === undefined || !original.pins
      || snapshot.retirement !== undefined && snapshot.retirement !== original.activityId) return false;
    const state = snapshot.state;
    if (state === undefined) return ledger.receipt === null;
    if (!state || typeof state !== 'object' || Array.isArray(state) || !('receipt' in state)
      || snapshot.ownedSession !== undefined) return false;
    if (!z.object({ phase: z.enum(['prepared', 'admitting', 'queued', 'cancelled']), ownerKey: syncDigest,
      invocationJson: z.string(), receipt: z.unknown(), intent: z.object({ activityId: syncIdentity,
        operatorId: syncIdentity, installationId: syncIdentity, intentDigest: syncDigest,
        deadline: z.number().int().positive().safe(), expectedRevision: z.number().int().positive().safe(),
        expectedInstallationRevision: z.number().int().positive().safe(), expectedControlsRevision: z.number().int().nonnegative().safe() }),
      executionContext: z.object({ schemaVersion: z.literal(1), principal: z.literal('operator'),
        activityId: syncIdentity, operatorId: syncIdentity, artifactDigest: syncDigest, policyDigest: syncDigest,
        expiresAt: z.number().int().positive(), protectedAccessCiphertext: z.string().min(1) }),
    }).safeParse(state).success) return false;
    if (state.boundary || state.review || state.webhook || Object.keys(state.syncOperations ?? {}).length
      || Object.keys(state.approvedPackets ?? {}).length) return false;
    if (!state.executionContext || !('installationId' in state.intent)
      || state.intent.activityId !== original.activityId || state.ownerKey !== original.ownerKey
      || state.intent.installationId !== original.installationId || state.intent.operatorId !== original.operatorId
      || state.executionContext.activityId !== original.activityId || state.executionContext.operatorId !== original.operatorId
      || original.invocationJson !== undefined && state.invocationJson !== original.invocationJson
      || state.invocationJson === undefined || new TextEncoder().encode(state.invocationJson).byteLength > 64 * 1024
      || !z.json().safeParse(JSON.parse(state.invocationJson)).success
      || state.intent.intentDigest !== await createOperatorIntentDigest(original.operatorId, original.activityId, state.invocationJson)
      || state.executionContext.owner.subject !== original.owner.subject
      || state.executionContext.owner.issuer !== original.owner.issuer
      || state.executionContext.owner.email.toLowerCase() !== original.owner.email.toLowerCase()
      || !sameApplicationValue([...state.executionContext.owner.audiences].sort(), [...original.owner.audiences].sort())) return false;
    const pins = original.pins;
    if (state.intent.expectedRevision !== pins.operatorRevision
      || state.intent.expectedInstallationRevision !== pins.installationRevision
      || state.intent.expectedControlsRevision !== pins.controlsRevision
      || state.executionContext.artifactDigest !== pins.bundleDigest) return false;
    if (state.phase !== 'queued') return ledger.receipt === null && state.receipt === null;
    const receipt = ledger.receipt;
    if (!receipt || !state.receipt || !isManagementReceipt(state.receipt)
      || !sameApplicationValue(state.receipt, receipt)
      || receipt.activityId !== original.activityId || receipt.installationId !== original.installationId
      || receipt.intentDigest !== state.intent.intentDigest || receipt.deadline !== state.intent.deadline
      || receipt.expectedInstallationRevision !== state.intent.expectedInstallationRevision
      || receipt.expectedOperatorRevision !== state.intent.expectedRevision
      || receipt.expectedControlsRevision !== state.intent.expectedControlsRevision) return false;
    const { selection } = receipt;
    return selection.operator.profile === 'dispatcher' && selection.installation.policy.resourceProfileId === null
      && selection.installation.id === original.installationId && selection.operator.operatorId === original.operatorId
      && selection.installation.operatorId === original.operatorId && selection.operator.repositoryId === original.sourceRepositoryId
      && selection.release.operatorId === original.operatorId
      && selection.installation.revision === state.intent.expectedInstallationRevision
      && selection.operator.revision === state.intent.expectedRevision && selection.controlsRevision === state.intent.expectedControlsRevision
      && selection.release.bundleDigest === state.executionContext.artifactDigest
      && await sha256(JSON.stringify(selection.installation.policy)) === state.executionContext.policyDigest
      && selection.release.applicationVersion === 3 && selection.release.id === pins.releaseId;
  }

  async #applicationNeverStarted(authority: OriginalExecutionProof,
    snapshot: ApplicationExecutionSnapshot): Promise<boolean> {
    const { state, entries } = snapshot;
    const ledger = authority.ledger.ok ? authority.ledger.receipt : undefined;
    if (ledger === undefined || snapshot.ownedSession !== undefined) return false;
    const lease = entries.get(DISPATCHER_LEASE) as DispatcherLease | undefined;
    const binding = state?.diagnosticBinding;
    // 5a4c2eaf: the durable generation-1 diagnostic fence, not absence of a
    // lease, positively proves a first-drive pre-runtime failure.
    const firstPreLeaseFence = state?.phase === 'queued' && state.ownerKey === authority.original.ownerKey
      && state.diagnosticsVersion === 1 && state.drive?.status === 'unknown' && state.drive.generation === 2
      && state.drive.checkpoint === null && state.drive.result === null && !state.browserCollectionConsumed
      && state.diagnosticFence?.uncertain === true && state.diagnosticFence.generation === 1
      && binding?.generation === 1 && !!state.executionContext && !!state.receipt
      && binding.artifactDigest === state.executionContext.artifactDigest && binding.inputDigest === state.receipt.intentDigest;
    const neverLeased = firstPreLeaseFence && !entries.has(DISPATCHER_LEASE);
    if (state?.diagnosticFence?.uncertain && !neverLeased) return false;
    if (state?.browserCollectionConsumed && !neverStartedDispatcherCancellation(state, lease)) return false;
    if (state?.phase === 'queued') {
      if (state.drive && !neverStartedDispatcherCancellation(state, lease) && !neverLeased) return false;
    } else if (state && (ledger !== null || state.receipt || state.drive
      || state.phase !== 'prepared' && !(state.phase === 'cancelled' && snapshot.retirement === authority.original.activityId))) return false;
    return entries.size === 0 && authority.current.deadline > Date.now();
  }

  async #applicationExecutionVersion(authority: OriginalExecutionProof, snapshot: ApplicationExecutionSnapshot): Promise<string> {
    return sha256(JSON.stringify([authority.original, authority.ledger, snapshot.state,
      snapshot.retirement, snapshot.ownedSession, [...snapshot.entries]]));
  }

  async #applicationCompletedExecution(authority: ApplicationExecutionAuthority,
    snapshot: ApplicationExecutionSnapshot): Promise<ApplicationExecutionFacts> {
    const { state, entries } = snapshot;
    const lease = entries.get(DISPATCHER_LEASE) as DispatcherLease | undefined;
    if (!state?.receipt || !isManagementReceipt(state.receipt) || !state.browserCollectionConsumed
      || state.drive?.status !== 'completed' || !lease || lease.status !== 'settled'
      || !Number.isSafeInteger(lease.generation) || lease.generation < 1 || lease.generation !== state.drive.generation
      || state.diagnosticFence?.uncertain && state.diagnosticFence.generation >= lease.generation
      || !Number.isSafeInteger(lease.terminalAt) || lease.terminalAt! <= 0 || lease.terminalAt! > Date.now()
      || lease.inputDigest !== state.receipt.intentDigest || lease.artifactDigest !== state.executionContext?.artifactDigest
      || lease.hosting !== 'application' || !lease.application.completed || lease.assessment || lease.applicationCall
      || lease.expiresAt !== state.receipt.deadline
      || lease.application.resultDigest !== hashDiagnostic(JSON.stringify(state.drive.result))
      || lease.application.checkpointDigest !== hashDiagnostic(JSON.stringify(state.drive.checkpoint))) return { status: 'unavailable' };
    const accounting = applicationJournalAccounting(entries, lease.generation, authority.original.activityId, undefined, state.ownerKey);
    if (!accounting.ok || accounting.attention !== lease.application.attention || authority.current.deadline <= Date.now()) {
      return { status: 'unavailable' };
    }
    return { status: 'value', activityId: authority.original.activityId, generation: lease.generation,
      releaseDigest: lease.artifactDigest, inputDigest: lease.inputDigest, terminalAt: lease.terminalAt!,
      collected: true, settled: true, unknownEffects: false,
      result: z.json().parse(state.drive.result), checkpoint: z.json().parse(state.drive.checkpoint) };
  }

  /** Parent-safe discriminator used to require live installation authorization at start. */
  async getPreparedInstallationId(): Promise<string | null> {
    const intent = (await this.ctx.storage.get<AdmissionState>('admission'))?.intent;
    return intent && 'installationId' in intent ? intent.installationId : null;
  }

  /** Parent-safe activity identity read; no credential ciphertext or token. */
  async getExecutionContext(): Promise<OperatorExecutionProjection | null> {
    const context = (await this.ctx.storage.get<AdmissionState>('admission'))?.executionContext;
    return context ? projectOperatorExecution(context) : null;
  }

  /** Parent-only runtime input; never returned by browser, webhook, or child capabilities. */
  async getRuntimePlan(): Promise<OperatorRuntimePlan | null> {
    return this.#readRuntimePlan();
  }

  /** SDK authorization observes authority without starting its caller's recovery. */
  async #readRuntimePlan(): Promise<OperatorRuntimePlan | null> {
    recordActivityRpcCheckpoint(this.ctx, 'plan-entered');
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    recordActivityRpcCheckpoint(this.ctx, 'admission-read-completed');
    if (!state?.executionContext || !state.receipt || state.phase !== 'queued'
      || !await this.boundaryCurrent(state)) return null;
    if (await applicationFenced(this.ctx.storage)) return null;
    return { activityId: state.intent.activityId, deadline: state.intent.deadline,
      invocationJson: state.invocationJson ?? 'null', receipt: structuredClone(state.receipt),
      executionContext: structuredClone(state.executionContext),
      ...(state.inferenceSelection ? { inferenceSelection: structuredClone(state.inferenceSelection) } : {}),
      ...(state.configuredSelection ? { configuredSelection: structuredClone(state.configuredSelection) } : {}),
      ...(state.authFailure ? { authFailure: structuredClone(state.authFailure) } : {}) };
  }

  /** Persist only the projection derived from the exact admitted bundle digest. */
  async savePackageResources(input: unknown): Promise<void> {
    const projection = parseOperatorPackageResourceProjection(input);
    const plan = await this.getRuntimePlan();
    if (!plan) throw new Error('Package resource digest mismatch');
    const digest = isManagementReceipt(plan.receipt)
      ? plan.receipt.selection.release.bundleDigest : plan.receipt.artifactDigest;
    if (projection.artifactDigest !== digest) throw new Error('Package resource digest mismatch');
    await this.ctx.storage.put('packageResources', projection);
  }

  async getPackageResources(): Promise<OperatorPackageResourceProjection | null> {
    const value = await this.ctx.storage.get<unknown>('packageResources');
    return value == null ? null : structuredClone(parseOperatorPackageResourceProjection(value));
  }

  private async approvedPacketClaimsCurrent(state: AdmissionState): Promise<boolean> {
    if (!state.boundary) return false;
    const records = Object.values(state.approvedPackets ?? {});
    if (!records.length) return true;
    try {
      const guard = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').getBoundaryStartGuard(state.intent.activityId);
      if (!guard?.claimed || !guard.workflowSha) return false;
      const claim = { contextDigest: guard.contextDigest, runId: guard.runId,
        runAttempt: guard.runAttempt, head: guard.head, base: guard.base,
        mergeBase: guard.mergeBase, workflowSha: guard.workflowSha, sessionGeneration: guard.generation };
      return records.every(record => JSON.stringify(record.claim) === JSON.stringify(claim));
    } catch { return false; }
  }

  /** Parent-only accepted packet identity; no candidate bytes are stored in Activity state. */
  async saveApprovedPacketAttachment(input: unknown): Promise<{ ok: true; preparationId: string;
    attachment: ApprovedPacketRecord['attachment'] } | { ok: false }> {
    const parsed = approvedPacketSchema.safeParse(input);
    if (!parsed.success || parsed.data.bytes.byteLength !== parsed.data.size) return { ok: false };
    const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(parsed.data.bytes))))
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== parsed.data.sha256) return { ok: false };
    const before = await this.ctx.storage.get<AdmissionState>('admission');
    if (!before?.boundary || before.drive?.generation !== parsed.data.driveGeneration
      || !await this.operatorGenerationCurrent(parsed.data.driveGeneration)) return { ok: false };
    const guard = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').getBoundaryStartGuard(before.intent.activityId);
    if (!guard?.claimed || !guard.workflowSha || guard.contextDigest !== before.boundary.contextDigest
      || JSON.stringify(guard.session) !== JSON.stringify(before.boundary.session)) return { ok: false };
    const claim = { contextDigest: guard.contextDigest, runId: guard.runId, runAttempt: guard.runAttempt,
      head: guard.head, base: guard.base, mergeBase: guard.mergeBase,
      workflowSha: guard.workflowSha, sessionGeneration: guard.generation };
    const { preparationId, lane, name, mediaType, locator, size, sha256 } = parsed.data;
    const attachment = { name, mediaType, locator, size, sha256 };
    return this.ctx.storage.transaction(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      if (!state?.boundary || state.phase !== 'queued' || state.intent.activityId !== before.intent.activityId
        || state.drive?.status !== 'running' || state.drive.generation !== before.drive?.generation
        || state.intent.deadline <= Date.now()
        || state.boundary.contextDigest !== guard.contextDigest) return { ok: false } as const;
      const existing = state.approvedPackets ?? {};
      const prior = existing[lane];
      if (!prior && await tx.get('ownedSession')) return { ok: false } as const;
      if (prior) return prior.preparationId === preparationId
        && sameApprovedPacketAttachment(prior.attachment, attachment)
        && JSON.stringify(prior.claim) === JSON.stringify(claim)
        ? { ok: true as const, preparationId, attachment: structuredClone(prior.attachment) }
        : { ok: false as const };
      if (Object.values(existing).some(record => record.preparationId === preparationId
        || record.attachment.locator === locator || record.attachment.name === name)
        || Object.keys(existing).length >= 16
        || Object.values(existing).reduce((total, record) => total + record.attachment.size, size) > 8 * 1024 * 1024) {
        return { ok: false } as const;
      }
      await tx.put<AdmissionState>('admission', { ...state,
        approvedPackets: { ...existing, [lane]: { preparationId, lane, attachment, claim } } });
      return { ok: true as const, preparationId, attachment };
    });
  }

  /** The container receives only descriptors accepted for this still-current boundary. */
  async readApprovedPacketAttachments(): Promise<{ schemaVersion: 1; activityId: string;
    files: ApprovedPacketRecord['attachment'][] }> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (!state) return { schemaVersion: 1, activityId: '', files: [] };
    if (!state.boundary || !await this.boundaryCurrent(state) || !await this.approvedPacketClaimsCurrent(state)) {
      return { schemaVersion: 1, activityId: state.intent.activityId, files: [] };
    }
    return { schemaVersion: 1, activityId: state.intent.activityId,
      files: Object.values(state.approvedPackets ?? {}).map(record => structuredClone(record.attachment)) };
  }

  /** Activity-owned session state; immutable identity and profile, monotonic finite transitions. */
  async saveOwnedSession(input: unknown): Promise<{ ok: true } | { ok: false; reason: 'invalid' | 'conflict' }> {
    const value = input as Partial<OwnedOperatorSessionState>;
    const statuses = ['reserved', 'configuring', 'configured', 'starting', 'ready', 'stopping', 'stopped', 'unknown'];
    let profile;
    try {
      const encoded = JSON.stringify(input);
      if (!encoded || new TextEncoder().encode(encoded).byteLength > 64 * 1024) return { ok: false, reason: 'invalid' };
      profile = parseOperatorContainerProfile(value.profile);
    } catch { return { ok: false, reason: 'invalid' }; }
    if (value.schemaVersion !== 1 || !syncIdentity.safeParse(value.requestId).success
      || !syncDigest.safeParse(value.requestDigest).success || !syncIdentity.safeParse(value.activityId).success
      || !syncIdentity.safeParse(value.sessionId).success || typeof value.ownerBucket !== 'string'
      || !/^[A-Za-z0-9._-]{1,128}$/.test(value.ownerBucket) || !statuses.includes(value.status ?? '')
      || profile.activityId !== value.activityId || profile.sessionId !== value.sessionId
      || profile.ownerBucket !== value.ownerBucket) return { ok: false, reason: 'invalid' };
    const candidate = { ...value, profile } as OwnedOperatorSessionState;
    const transitions: Record<OwnedOperatorSessionState['status'], readonly OwnedOperatorSessionState['status'][]> = {
      reserved: ['reserved', 'configuring', 'stopping'],
      configuring: ['configuring', 'configured', 'stopping', 'unknown'],
      configured: ['configured', 'starting', 'stopping'],
      starting: ['starting', 'ready', 'stopping', 'unknown'],
      ready: ['ready', 'stopping'], stopping: ['stopping', 'stopped', 'unknown'],
      stopped: ['stopped'], unknown: ['unknown', 'stopping'],
    };
    const teardown = ['stopping', 'stopped', 'unknown'].includes(candidate.status);
    const before = await this.ctx.storage.get<AdmissionState>('admission');
    if (before?.boundary && !teardown
      && (!await this.boundaryCurrent(before) || !await this.approvedPacketClaimsCurrent(before))) {
      return { ok: false, reason: 'invalid' };
    }
    const saved = await this.ctx.storage.transaction(async tx => {
      const admission = await tx.get<AdmissionState>('admission');
      if (!admission || admission.intent.activityId !== candidate.activityId
        || (admission.phase !== 'queued'
          && !(admission.phase === 'cancelled' && ['stopping', 'stopped', 'unknown'].includes(candidate.status)))) {
        return { ok: false, reason: 'invalid' } as const;
      }
      if (admission.boundary) {
        if (!admission.invocationJson) return { ok: false, reason: 'invalid' } as const;
        if (!teardown && (!before?.boundary || admission.boundary.contextDigest !== before.boundary.contextDigest
          || admission.drive?.generation !== before.drive?.generation
          || admission.drive?.status !== before.drive?.status)) return { ok: false, reason: 'invalid' } as const;
        try {
          const initial = projectOperatorAttachments(JSON.parse(admission.invocationJson));
          const attachments = parseOperatorAttachmentProjection({ schemaVersion: 1,
            activityId: candidate.activityId, files: [...initial.files,
              ...Object.values(admission.approvedPackets ?? {}).map(record => record.attachment)] });
          const initialization = candidate.profile.piProfile.initialization;
          if (Object.keys(admission.approvedPackets ?? {}).length > 0) {
            const checkpoint = admission.drive?.checkpoint as { initialization?: unknown } | null;
            const declared = new Set(initialization?.inputs.filter(item => item.kind === 'attachment')
              .map(item => item.reference) ?? []);
            if (!initialization || !checkpoint
              || JSON.stringify(initialization) !== JSON.stringify(checkpoint.initialization)
              || attachments.files.length !== declared.size
              || attachments.files.some(file => !declared.has(file.name))) {
              return { ok: false, reason: 'conflict' } as const;
            }
          }
          const expected = await sha256(JSON.stringify({ invocationJson: admission.invocationJson, attachments,
            ...(initialization ? { initialization } : {}) }));
          if (candidate.requestDigest !== expected) return { ok: false, reason: 'conflict' } as const;
        } catch { return { ok: false, reason: 'invalid' } as const; }
      }
      const existing = await tx.get<OwnedOperatorSessionState>('ownedSession');
      if (existing) {
        const same = existing.requestId === candidate.requestId && existing.requestDigest === candidate.requestDigest
          && existing.activityId === candidate.activityId && existing.ownerBucket === candidate.ownerBucket
          && existing.sessionId === candidate.sessionId && JSON.stringify(existing.profile) === JSON.stringify(candidate.profile);
        if (!same || !transitions[existing.status].includes(candidate.status)) return { ok: false, reason: 'conflict' } as const;
      } else if (candidate.status !== 'reserved') return { ok: false, reason: 'conflict' } as const;
      await tx.put('ownedSession', candidate);
      return { ok: true } as const;
    });
    if (saved.ok && before?.boundary && !teardown) {
      const after = await this.ctx.storage.get<AdmissionState>('admission');
      if (!after || !await this.boundaryCurrent(after) || !await this.approvedPacketClaimsCurrent(after)) {
        return { ok: false, reason: 'invalid' };
      }
    }
    return saved;
  }

  async getOwnedSession(): Promise<OwnedOperatorSessionState | null> {
    const state = await this.ctx.storage.get<OwnedOperatorSessionState>('ownedSession');
    return state ? structuredClone(state) : null;
  }

  async prepare(intent: OperatorActivityPreparation): Promise<ActivityAdmissionResult> {
    return this.ctx.storage.transaction<ActivityAdmissionResult>(async tx => {
      if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)) {
        return { ok: false, reason: 'admission-denied' };
      }
      if (await tx.get('admission')) return { ok: false, reason: 'already-prepared' };
      await tx.put<AdmissionState>('admission', { intent, phase: 'prepared', receipt: null });
      return { ok: true, phase: 'prepared' };
    });
  }

  /** Validate before registry I/O; consume and queue together only after receipt. */
  async start(capability: string): Promise<ActivityAdmissionResult> {
    return this.consumeStart(capability, false);
  }

  /** External start winner receives a distinct read capability exactly once. */
  async startWebhook(capability: string): Promise<WebhookStartResult> {
    return this.consumeStart(capability, true) as Promise<WebhookStartResult>;
  }

  private async consumeStart(capability: string, issueRead: boolean): Promise<ActivityAdmissionResult | WebhookStartResult> {
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(capability)) return { ok: false, reason: 'invalid-capability' };
    const verifier = await capabilityVerifier(capability);
    const pending = await this.ctx.storage.transaction<AdmissionFailure | { ok: true; intent: OperatorActivityPreparation; ownerKey?: string }>(async tx => {
      if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)) {
        return { ok: false, reason: 'admission-denied' };
      }
      const state = await tx.get<AdmissionState>('admission');
      if (!state) return { ok: false, reason: 'not-prepared' };
      const denied = checkStart(state, verifier);
      if (denied) return denied;
      if (state.boundary && !issueRead) return { ok: false, reason: 'admission-denied' };
      if (state.boundary) {
        if (!await this.boundaryClaimCurrent(state) || !await this.boundaryCurrent(state)) {
          return { ok: false, reason: 'admission-denied' };
        }
      }
      await tx.put<AdmissionState>('admission', { ...state, phase: 'admitting' });
      return { ok: true, intent: state.intent, ownerKey: state.ownerKey };
    });
    if (!pending.ok) return pending;
    const { activityId, operatorId, intentDigest, expectedRevision, deadline } = pending.intent;
    let receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt;
    try {
      const admitted = 'installationId' in pending.intent
        ? await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').admitManagement({
          installationId: pending.intent.installationId, activityId, intentDigest,
          expectedInstallationRevision: pending.intent.expectedInstallationRevision,
          expectedOperatorRevision: expectedRevision,
          expectedControlsRevision: pending.intent.expectedControlsRevision, deadline,
        }, pending.ownerKey)
        : await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').admit({
          activityId, operatorId, intentDigest, expectedRevision, deadline,
        });
      if (!admitted.ok) return { ok: false, reason: 'admission-denied' };
      receipt = admitted.value;
    } catch {
      return { ok: false, reason: 'admission-uncertain' };
    }
    const managementReceipt = isManagementReceipt(receipt) ? receipt : null;
    const legacyReceipt = isManagementReceipt(receipt) ? null : receipt;
    const receiptPolicyJson = legacyReceipt?.policyJson ?? null;
    const receiptPolicyDigest = receiptPolicyJson
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(receiptPolicyJson))))
        .map(byte => byte.toString(16).padStart(2, '0')).join('')
      : null;
    const readCapability = issueRead ? randomCapability() : null;
    const readVerifier = readCapability ? await capabilityVerifier(readCapability) : null;
    const queued = await this.ctx.storage.transaction<ActivityAdmissionResult | WebhookStartResult>(async tx => {
      if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)) {
        return { ok: false, reason: 'admission-denied' };
      }
      const state = await tx.get<AdmissionState>('admission');
      if (!state) return { ok: false, reason: 'not-prepared' };
      const denied = checkStart(state, verifier);
      if (denied) return denied;
      if (state.boundary && (!issueRead || !await this.boundaryClaimCurrent(state)
        || !await this.boundaryCurrent(state))) return { ok: false, reason: 'admission-denied' };
      const intent = state.intent;
      const managementValid = 'installationId' in intent && managementReceipt !== null
        && managementReceipt.installationId === intent.installationId
        && (managementReceipt.selection.installation.personalOwnerKey === undefined
          || managementReceipt.selection.installation.personalOwnerKey === state.ownerKey)
        && managementReceipt.expectedInstallationRevision === intent.expectedInstallationRevision
        && managementReceipt.expectedOperatorRevision === intent.expectedRevision
        && managementReceipt.expectedControlsRevision === intent.expectedControlsRevision
        && managementReceipt.selection.operator.operatorId === intent.operatorId
        && (!state.executionContext || (managementReceipt.selection.release.bundleDigest === state.executionContext.artifactDigest
          && await sha256(JSON.stringify(managementReceipt.selection.installation.policy)) === state.executionContext.policyDigest));
      const legacyValid = !('installationId' in intent) && legacyReceipt !== null
        && legacyReceipt.operatorId === intent.operatorId && legacyReceipt.expectedRevision === intent.expectedRevision
        && (!state.executionContext || (legacyReceipt.artifactDigest === state.executionContext.artifactDigest
          && receiptPolicyDigest === state.executionContext.policyDigest));
      if (receipt.activityId !== intent.activityId || receipt.intentDigest !== intent.intentDigest
        || receipt.deadline !== intent.deadline || (!managementValid && !legacyValid)) {
        return { ok: false, reason: 'admission-denied' };
      }
      let inferenceSelection: NativeOperatorInference | undefined;
      if (managementReceipt?.selection.operator.profile === 'conductor') {
        try {
          const inference = JSON.parse(state.invocationJson ?? 'null')?.resources?.inference;
          if (inference?.source === 'pi-native') inferenceSelection = parseNativeOperatorInference(inference);
        } catch { return { ok: false, reason: 'admission-denied' }; }
      }
      await tx.put<AdmissionState>('admission', {
        ...state, intent: { ...intent, startVerifier: '' }, phase: 'queued', receipt,
        ...(inferenceSelection ? { inferenceSelection } : {}),
        ...(readVerifier ? { webhook: { readVerifier, expiresAt: intent.deadline + 2 * 60 * 60 * 1000,
          consumed: false } } : {}), updatedAt: Date.now(),
      });
      return readCapability ? { ok: true, phase: 'queued', readCapability } : { ok: true, phase: 'queued' };
    });
    if (queued.ok) await this.publishBrowserSummary();
    return queued;
  }

  /** Non-consuming status validates the read capability even after execution authority expiry. */
  async getWebhookStatus(capability: string): Promise<WebhookReadResult> {
    const checked = await this.readWebhook(capability);
    if (!checked.ok) return checked;
    return { ok: true, terminal: checked.terminal, status: checked.status, generation: checked.generation,
      ...(checked.terminal ? { result: checked.result } : {}) };
  }

  /** Claim one observed waiting generation; a read or delayed callback never drives a later one. */
  async continueWebhook(capability: string, expectedGeneration: number): Promise<WebhookContinueResult> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(capability)) return { ok: false, reason: 'invalid-capability' };
    if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) {
      return { ok: false, reason: 'stale-generation' };
    }
    const verifier = await capabilityVerifier(capability);
    return this.ctx.storage.transaction<WebhookContinueResult>(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      const checked = this.checkWebhookRead(state, verifier);
      if (!checked.ok) return checked;
      if (checked.terminal || state?.drive?.status !== 'waiting') return { ok: false, reason: 'not-ready' };
      if (state.drive.generation !== expectedGeneration) return { ok: false, reason: 'stale-generation' };
      if (state.webhook!.continuedGeneration === expectedGeneration) return { ok: false, reason: 'already-started' };
      await tx.put<AdmissionState>('admission', { ...state, webhook: { ...state.webhook!,
        continuedGeneration: expectedGeneration } });
      return { ok: true, phase: 'queued' };
    });
  }

  /** A not-ready read is non-consuming; one terminal transaction wins before delivery. */
  async redeemWebhookResult(capability: string): Promise<WebhookReadResult> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(capability)) return { ok: false, reason: 'invalid-capability' };
    const verifier = await capabilityVerifier(capability);
    return this.ctx.storage.transaction<WebhookReadResult>(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      // Redemption alone may reread its immutable terminal bytes after lost delivery.
      // Status and continuation retain their single-use consumed fence.
      if (state?.webhook?.readVerifier !== verifier) return { ok: false, reason: state?.webhook
        ? 'invalid-capability' : 'not-prepared' };
      if (Math.min(state.webhook.expiresAt, state.intent.deadline + 2 * 60 * 60 * 1000) <= Date.now()) {
        return { ok: false, reason: 'capability-expired' };
      }
      const checked = this.checkWebhookRead(state.webhook.consumed
        ? { ...state, webhook: { ...state.webhook, consumed: false } } : state, verifier);
      if (!checked.ok) return checked;
      if (!checked.terminal) return { ok: false, reason: 'not-ready' };
      if (!state.webhook.consumed) await tx.put<AdmissionState>('admission', { ...state,
        webhook: { ...state.webhook, consumed: true } });
      return checked;
    });
  }

  private async readWebhook(capability: string): Promise<WebhookReadResult> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(capability)) return { ok: false, reason: 'invalid-capability' };
    return this.checkWebhookRead(await this.ctx.storage.get<AdmissionState>('admission'),
      await capabilityVerifier(capability));
  }

  private checkWebhookRead(state: AdmissionState | undefined, verifier: string): WebhookReadResult {
    if (!state?.webhook) return { ok: false, reason: 'not-prepared' };
    if (state.webhook.readVerifier !== verifier) return { ok: false, reason: 'invalid-capability' };
    if (state.webhook.consumed) return { ok: false, reason: 'consumed' };
    if (Math.min(state.webhook.expiresAt, state.intent.deadline + 2 * 60 * 60 * 1000) <= Date.now()) {
      return { ok: false, reason: 'capability-expired' };
    }
    const driveStatus = state.drive?.status;
    const expired = state.intent.deadline <= Date.now();
    const terminal = expired || driveStatus === 'completed' || driveStatus === 'failed'
      || driveStatus === 'cancel-requested' || driveStatus === 'unknown';
    const status = expired && !driveStatus ? 'expired' : (driveStatus ?? 'queued');
    return { ok: true, terminal, status, generation: state.drive?.generation ?? 0,
      ...(terminal ? { result: state.drive?.result ?? null } : {}) };
  }

  /** Persist a stable parent-authorized upload scope before host-side effects. */
  async prepareSync(input: unknown): Promise<OperatorSyncResult> {
    const parsed = syncPreparationSchema.safeParse(input);
    if (!parsed.success || !canonicalSyncPrefix(parsed.data.prefix, parsed.data.operationId)
      || new Set(parsed.data.keys).size !== parsed.data.keys.length
      || parsed.data.keys.some(key => !canonicalSyncKey(key) || key.startsWith(parsed.data.prefix))) {
      return { ok: false, reason: 'invalid-scope' };
    }
    const scope = parsed.data;
    return this.ctx.storage.transaction<OperatorSyncResult>(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      if (!record || record.phase !== 'queued' || !record.executionContext) return { ok: false, reason: 'not-admitted' };
      if (scope.policyDigest !== record.executionContext.policyDigest
        || scope.deadline > record.intent.deadline) return { ok: false, reason: 'invalid-scope' };
      if (scope.deadline <= Date.now()) return { ok: false, reason: 'authority-expired' };
      const operations = record.syncOperations ?? {};
      const existing = operations[scope.operationId];
      if (existing) {
        const same = existing.sessionId === scope.sessionId && existing.requestDigest === scope.requestDigest
          && existing.policyDigest === scope.policyDigest && existing.prefix === scope.prefix
          && JSON.stringify(existing.keys) === JSON.stringify(scope.keys) && existing.deadline === scope.deadline;
        return same ? { ok: true, phase: existing.phase } : { ok: false, reason: 'conflict' };
      }
      if (Object.keys(operations).length >= 1024) return { ok: false, reason: 'operation-limit' };
      const next: OperatorSyncState = { ...scope, phase: 'prepared', manifestDigest: null, evidence: null };
      await tx.put<AdmissionState>('admission', { ...record,
        syncOperations: { ...operations, [scope.operationId]: next } });
      return { ok: true, phase: 'prepared' };
    });
  }

  /** The R2 interceptor calls this before each write; uploaded/verified is sealed. */
  async authorizeSyncWrite(operationId: string, key: string): Promise<{ ok: true } | { ok: false; reason: 'not-prepared' | 'sealed' | 'authority-expired' | 'invalid-scope' }> {
    const record = await this.ctx.storage.get<AdmissionState>('admission');
    const operation = record?.syncOperations?.[operationId];
    if (!record || !operation) return { ok: false, reason: 'not-prepared' };
    if (operation.phase !== 'prepared') return { ok: false, reason: 'sealed' };
    if (Math.min(operation.deadline, record.intent.deadline) <= Date.now()) return { ok: false, reason: 'authority-expired' };
    const privateKey = key.startsWith(operation.prefix) && key !== operation.prefix;
    if ((!privateKey && !operation.keys.includes(key)) || !canonicalSyncPrefix(operation.prefix, operationId)
      || !canonicalSyncKey(key)) return { ok: false, reason: 'invalid-scope' };
    return { ok: true };
  }

  /** Read only independently verified objects declared by this activity. */
  async authorizeSyncRead(key: string, maxBytes: number): Promise<{ ok: true } | { ok: false }> {
    if (!canonicalSyncKey(key) || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 8 * 1024 * 1024) {
      return { ok: false };
    }
    const record = await this.ctx.storage.get<AdmissionState>('admission');
    if (!record || record.phase !== 'queued' || record.intent.deadline <= Date.now()
      || !await this.boundaryCurrent(record)) return { ok: false };
    const allowed = Object.values(record.syncOperations ?? {}).some(operation => operation.phase === 'verified'
      && (key === `${operation.prefix}manifest.json` || operation.keys.includes(key)));
    return allowed ? { ok: true } : { ok: false };
  }

  /** Recording uploaded bytes seals the namespace before independent reads. */
  async recordSyncUploaded(operationId: string, manifestDigest: string): Promise<OperatorSyncResult> {
    if (!syncIdentity.safeParse(operationId).success || !syncDigest.safeParse(manifestDigest).success) {
      return { ok: false, reason: 'invalid-scope' };
    }
    return this.ctx.storage.transaction<OperatorSyncResult>(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      const operation = record?.syncOperations?.[operationId];
      if (!record || !operation) return { ok: false, reason: 'not-prepared' };
      if (operation.phase !== 'prepared') {
        return operation.manifestDigest === manifestDigest
          ? { ok: true, phase: operation.phase } : { ok: false, reason: 'conflict' };
      }
      if (Math.min(operation.deadline, record.intent.deadline) <= Date.now()) return { ok: false, reason: 'authority-expired' };
      const uploaded: OperatorSyncState = { ...operation, phase: 'uploaded', manifestDigest };
      await tx.put<AdmissionState>('admission', { ...record,
        syncOperations: { ...record.syncOperations, [operationId]: uploaded } });
      return { ok: true, phase: 'uploaded' };
    });
  }

  /** Commit only evidence matching the already sealed manifest identity. */
  async recordSyncVerified(operationId: string,
    evidence: { manifestDigest: string; filesVerified: number; bytesVerified: number }): Promise<OperatorSyncResult> {
    if (!syncIdentity.safeParse(operationId).success || !syncDigest.safeParse(evidence?.manifestDigest).success
      || !Number.isSafeInteger(evidence?.filesVerified) || evidence.filesVerified < 0 || evidence.filesVerified > 128
      || !Number.isSafeInteger(evidence?.bytesVerified) || evidence.bytesVerified < 0
      || evidence.bytesVerified > 8 * 1024 * 1024) return { ok: false, reason: 'evidence-mismatch' };
    return this.ctx.storage.transaction<OperatorSyncResult>(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      const operation = record?.syncOperations?.[operationId];
      if (!record || !operation) return { ok: false, reason: 'not-prepared' };
      if (operation.manifestDigest !== evidence.manifestDigest) return { ok: false, reason: 'evidence-mismatch' };
      if (operation.phase === 'verified') return { ok: true, phase: 'verified' };
      if (operation.phase !== 'uploaded') return { ok: false, reason: 'not-prepared' };
      const verified: OperatorSyncState = { ...operation, phase: 'verified',
        evidence: { filesVerified: evidence.filesVerified, bytesVerified: evidence.bytesVerified } };
      await tx.put<AdmissionState>('admission', { ...record,
        syncOperations: { ...record.syncOperations, [operationId]: verified } });
      return { ok: true, phase: 'verified' };
    });
  }

  /** Parent-safe durable receipt projection; contains no authority or bucket credentials. */
  async getSync(operationId: string): Promise<OperatorSyncState | null> {
    if (!syncIdentity.safeParse(operationId).success) return null;
    const operation = (await this.ctx.storage.get<AdmissionState>('admission'))?.syncOperations?.[operationId];
    return operation ? structuredClone(operation) : null;
  }

  /** Bind one admitted Review generation to immutable source, package and packet identities. */
  async prepareReviewState(input: unknown): Promise<OperatorReviewResult> {
    const parsed = reviewPreparationStateSchema.safeParse(input);
    if (!parsed.success || new Set(parsed.data.requiredLanes).size !== parsed.data.requiredLanes.length) {
      return { ok: false, reason: 'invalid' };
    }
    const candidate: OperatorReviewState = { ...parsed.data, requiredLanes: [...parsed.data.requiredLanes],
      lanes: {}, sealedSyncOperationId: null, publication: null };
    return this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      if (!record?.executionContext || record.phase !== 'queued') return { ok: false, reason: 'not-admitted' } as const;
      if (!await this.boundaryCurrent(record) || record.drive?.status !== 'running'
        || record.drive.generation !== candidate.generation) {
        return { ok: false, reason: 'stale-generation' } as const;
      }
      if (record.executionContext.artifactDigest !== candidate.releaseDigest) return { ok: false, reason: 'invalid' } as const;
      if (record.review) return JSON.stringify(record.review) === JSON.stringify(candidate)
        ? { ok: true, state: structuredClone(record.review) } as const : { ok: false, reason: 'conflict' } as const;
      await tx.put<AdmissionState>('admission', { ...record, review: candidate });
      return { ok: true, state: structuredClone(candidate) } as const;
    });
  }

  /** Accept only a package-declared lane result for the exact current generation and head. */
  async recordReviewLane(generation: number, head: string, lane: string, resultDigest: string): Promise<OperatorReviewResult> {
    if (!reviewLaneIdentity.safeParse(lane).success || !syncDigest.safeParse(resultDigest).success) {
      return { ok: false, reason: 'invalid' };
    }
    return this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission'); const review = record?.review;
      if (!record || !review) return { ok: false, reason: 'not-admitted' } as const;
      if (record.drive?.status !== 'running' || record.drive.generation !== generation
        || review.generation !== generation || review.head !== head) return { ok: false, reason: 'stale-generation' } as const;
      if (!review.requiredLanes.includes(lane)) return { ok: false, reason: 'invalid' } as const;
      const prior = review.lanes[lane];
      if (prior && prior.resultDigest !== resultDigest) return { ok: false, reason: 'conflict' } as const;
      const next = { ...review, lanes: { ...review.lanes, [lane]: { resultDigest } } };
      await tx.put<AdmissionState>('admission', { ...record, review: next });
      return { ok: true, state: structuredClone(next) } as const;
    });
  }

  /** Seal Review only after every declared lane and the existing sync operation are verified. */
  async sealReview(generation: number, head: string, operationId: string): Promise<OperatorReviewResult> {
    if (!syncIdentity.safeParse(operationId).success) return { ok: false, reason: 'invalid' };
    return this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission'); const review = record?.review;
      if (!record || !review) return { ok: false, reason: 'not-admitted' } as const;
      if (record.drive?.status !== 'running' || record.drive.generation !== generation
        || review.generation !== generation || review.head !== head) return { ok: false, reason: 'stale-generation' } as const;
      if (review.requiredLanes.some(lane => !review.lanes[lane])) return { ok: false, reason: 'incomplete' } as const;
      if (record.syncOperations?.[operationId]?.phase !== 'verified') return { ok: false, reason: 'not-verified' } as const;
      if (review.sealedSyncOperationId && review.sealedSyncOperationId !== operationId) return { ok: false, reason: 'conflict' } as const;
      const next = { ...review, sealedSyncOperationId: operationId };
      await tx.put<AdmissionState>('admission', { ...record, review: next });
      return { ok: true, state: structuredClone(next) } as const;
    });
  }

  /** Reserve publication before GitHub I/O; changed payloads conflict and unknown work cannot be replayed. */
  async reserveReviewPublication(generation: number, head: string, operationId: string,
    requestDigest: string): Promise<OperatorReviewResult> {
    if (!syncIdentity.safeParse(operationId).success || !syncDigest.safeParse(requestDigest).success) {
      return { ok: false, reason: 'invalid' };
    }
    return this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission'); const review = record?.review;
      if (!record || !review) return { ok: false, reason: 'not-admitted' } as const;
      if (record.drive?.status !== 'running' || record.drive.generation !== generation
        || review.generation !== generation || review.head !== head) return { ok: false, reason: 'stale-generation' } as const;
      if (!review.sealedSyncOperationId) return { ok: false, reason: 'incomplete' } as const;
      const existing = review.publication;
      if (existing) {
        if (existing.operationId !== operationId || existing.requestDigest !== requestDigest) return { ok: false, reason: 'conflict' } as const;
        if (existing.phase === 'unknown') return { ok: false, reason: 'unknown' } as const;
        return { ok: true, state: structuredClone(review) } as const;
      }
      const next = { ...review, publication: { operationId, requestDigest, phase: 'reserved' as const } };
      await tx.put<AdmissionState>('admission', { ...record, review: next });
      return { ok: true, state: structuredClone(next) } as const;
    });
  }

  async markReviewPublicationUnknown(generation: number, head: string, operationId: string,
    requestDigest: string): Promise<OperatorReviewResult> {
    return this.updateReviewPublication(generation, head, operationId, requestDigest, 'unknown');
  }

  async completeReviewPublication(generation: number, head: string, operationId: string,
    requestDigest: string, receipt: { checkId: number; recordId: number }): Promise<OperatorReviewResult> {
    if (!Number.isSafeInteger(receipt?.checkId) || receipt.checkId < 1
      || !Number.isSafeInteger(receipt?.recordId) || receipt.recordId < 1) return { ok: false, reason: 'invalid' };
    return this.updateReviewPublication(generation, head, operationId, requestDigest, 'completed', receipt, false);
  }

  /** Complete an unknown write only from an exact external reconciliation receipt. */
  async reconcileReviewPublication(generation: number, head: string, operationId: string,
    requestDigest: string, receipt: { checkId: number; recordId: number }): Promise<OperatorReviewResult> {
    if (!Number.isSafeInteger(receipt?.checkId) || receipt.checkId < 1
      || !Number.isSafeInteger(receipt?.recordId) || receipt.recordId < 1) return { ok: false, reason: 'invalid' };
    return this.updateReviewPublication(generation, head, operationId, requestDigest, 'completed', receipt, true);
  }

  private async updateReviewPublication(generation: number, head: string, operationId: string, requestDigest: string,
    phase: 'completed' | 'unknown', receipt?: { checkId: number; recordId: number }, reconcileUnknown = false): Promise<OperatorReviewResult> {
    return this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission'); const review = record?.review; const publication = review?.publication;
      if (!record || !review || !publication) return { ok: false, reason: 'not-admitted' } as const;
      if (record.drive?.status !== 'running' || record.drive.generation !== generation
        || review.generation !== generation || review.head !== head) return { ok: false, reason: 'stale-generation' } as const;
      if (publication.operationId !== operationId || publication.requestDigest !== requestDigest) return { ok: false, reason: 'conflict' } as const;
      if (publication.phase === 'unknown' && !reconcileUnknown) return { ok: false, reason: 'unknown' } as const;
      if (publication.phase === 'completed') {
        return receipt && publication.receipt?.checkId === receipt.checkId && publication.receipt.recordId === receipt.recordId
          ? { ok: true, state: structuredClone(review) } as const : { ok: false, reason: 'conflict' } as const;
      }
      const next = { ...review, publication: { ...publication, phase, ...(receipt ? { receipt } : {}) } };
      await tx.put<AdmissionState>('admission', { ...record, review: next });
      return { ok: true, state: structuredClone(next) } as const;
    });
  }

  async getReviewState(): Promise<OperatorReviewState | null> {
    const review = (await this.ctx.storage.get<AdmissionState>('admission'))?.review;
    return review ? structuredClone(review) : null;
  }

  /**
   * Reserve one durable generation before loading a child. Only waiting work may
   * resume; a running/unknown drive is never replayed based on isolate loss.
   * The parent binds the returned generation to its child capabilities.
   */
  async beginDrive(expectedGeneration?: number): Promise<OperatorDriveResult> {
    const result = await this.ctx.storage.transaction<OperatorDriveResult>(async tx => {
      if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)) {
        return { ok: false, reason: 'drive-settled' };
      }
      const record = await tx.get<AdmissionState>('admission');
      if (!record || record.phase !== 'queued') return { ok: false, reason: 'not-admitted' };
      if (!Number.isFinite(record.intent.deadline) || record.intent.deadline <= Date.now()
        || !await this.boundaryCurrent(record)) {
        return { ok: false, reason: 'authority-expired' };
      }
      if (record.drive?.status === 'waiting') this.#recordDiagnostic(record.drive.generation, 'continuation', 'started');
      if (expectedGeneration !== undefined && (!Number.isSafeInteger(expectedGeneration)
        || expectedGeneration < 1 || record.drive?.status !== 'waiting'
        || record.drive.generation !== expectedGeneration
        || record.webhook?.continuedGeneration !== expectedGeneration)) {
        return { ok: false, reason: 'stale-drive' };
      }
      if (record.drive?.status === 'running') return { ok: false, reason: 'drive-active' };
      if (record.drive && record.drive.status !== 'waiting') return { ok: false, reason: 'drive-settled' };
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (lease) return { ok: false, reason: 'drive-active' };
      const state: OperatorDriveState = {
        generation: (record.drive?.generation ?? 0) + 1, status: 'running',
        checkpoint: record.drive?.checkpoint ?? null, result: null,
      };
      await tx.put<AdmissionState>('admission', { ...record, drive: state, updatedAt: Date.now() });
      return { ok: true, state };
    });
    if (result.ok) await this.publishBrowserSummary();
    return result;
  }

  /** Generic child-effect fence for the exact admitted, live generation. */
  async operatorGenerationCurrent(generation: number): Promise<boolean> {
    return this.#readOperatorGeneration(generation);
  }

  async #readOperatorGeneration(generation: number): Promise<boolean> {
    if (!Number.isSafeInteger(generation) || generation < 1) return false;
    const record = await this.ctx.storage.get<AdmissionState>('admission');
    return !!record && record.phase === 'queued' && record.intent.deadline > Date.now()
      && record.drive?.status === 'running' && record.drive.generation === generation
      && await this.boundaryCurrent(record);
  }

  /** Parent-only Conductor recovery metadata; does not settle work or revoke owned cleanup. */
  async recordConductorPiAuthFailure(generation: number, profileDigest: string, value: unknown): Promise<boolean> {
    const failure = safePiAuthFailure(value);
    if (!failure || !Number.isSafeInteger(generation) || generation < 1) return false;
    const recorded = await this.ctx.storage.transaction(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      if (!state || state.phase !== 'queued' || state.intent.deadline <= Date.now()
        || state.drive?.status !== 'running' || state.drive.generation !== generation
        || !state.receipt || !isManagementReceipt(state.receipt)
        || state.receipt.selection.operator.profile !== 'conductor'
        || !state.inferenceSelection || state.inferenceSelection.profileDigest !== profileDigest
        || state.inferenceSelection.provider !== failure.provider || !await this.boundaryCurrent(state)) return false;
      if (state.authFailure) return JSON.stringify(state.authFailure) === JSON.stringify(failure);
      await tx.put<AdmissionState>('admission', { ...state, authFailure: failure, updatedAt: Date.now() });
      return true;
    });
    if (recorded) await this.publishBrowserSummary();
    return recorded;
  }

  /** Parent-only checkpoint read for the live generation; browser projections do not grant execution authority. */
  async getCurrentDriveCheckpointJson(generation: number): Promise<string | null> {
    if (!await this.operatorGenerationCurrent(generation)) return null;
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (state?.drive?.status !== 'running' || state.drive.generation !== generation
      || state.drive.checkpoint === null) return null;
    const encoded = JSON.stringify(state.drive.checkpoint);
    return typeof encoded === 'string' ? encoded : null;
  }

  /** Validate bounded child output before committing the current generation only. */
  async commitDrive(generation: number, update: unknown): Promise<OperatorDriveResult> {
    let parsed: z.infer<typeof driveUpdateSchema>;
    try {
      const admission = await this.ctx.storage.get<AdmissionState>('admission');
      const receipt = admission?.receipt;
      const dispatcher = receipt && isManagementReceipt(receipt) && receipt.selection.operator.profile === 'dispatcher';
      if (dispatcher) return { ok: false, reason: 'invalid-update' };
      const result = driveUpdateSchema.safeParse(update);
      if (!result.success) return { ok: false, reason: 'invalid-update' };
      parsed = result.data;
      if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > 64 * 1024) {
        return { ok: false, reason: 'invalid-update' };
      }
    } catch {
      return { ok: false, reason: 'invalid-update' };
    }
    const committed = await this.ctx.storage.transaction<OperatorDriveResult>(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      if (!record || record.phase !== 'queued') return { ok: false, reason: 'not-admitted' };
      if (!Number.isFinite(record.intent.deadline) || record.intent.deadline <= Date.now()
        || !await this.boundaryCurrent(record)) {
        return { ok: false, reason: 'authority-expired' };
      }
      if (record.drive?.status !== 'running' || record.drive.generation !== generation) {
        return { ok: false, reason: 'stale-drive' };
      }
      if (await tx.get(DISPATCHER_LEASE)) return { ok: false, reason: 'invalid-update' };
      const state: OperatorDriveState = {
        generation, status: parsed.status, checkpoint: parsed.checkpoint, result: parsed.result ?? null,
      };
      await tx.put<AdmissionState>('admission', { ...record, drive: state, updatedAt: Date.now() });
      return { ok: true, state };
    });
    if (committed.ok) {
      await this.publishBrowserSummary();
    }
    return committed;
  }

  /** Fence the drive first. A late acknowledgement can withdraw only its own admission. */
  async cancelDrive(): Promise<OperatorDriveResult> { return this.#cancelDrive(); }

  async #cancelDrive(): Promise<OperatorDriveResult> {
    const result = await this.fenceDrive('cancel-requested');
    const lease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
    if (lease?.status === 'unknown') {
      if (!lease.aborted) await this.#stopAssessment(lease);
      await this.#retireDispatcherWakes(lease.generation);
    }
    if (result.ok) await this.publishBrowserSummary();
    return result;
  }

  /** Parent reports an interrupted drive; its uncertain effects cannot be replayed. */
  async interruptDrive(generation: number, failure?: FailureObservation): Promise<OperatorDriveResult> {
    const result = await this.fenceDrive('unknown', generation, false, failure);
    if (result.ok) {
      await this.publishBrowserSummary();
    }
    return result;
  }

  /** Fence runtime failure; parent handoff failures may retire only an admission with no drive. */
  async fenceRuntimeFailure(expectedGeneration?: number, failure?: FailureObservation,
    options?: { onlyBeforeDrive: true }): Promise<OperatorDriveResult> {
    const result = await this.fenceDrive('unknown', expectedGeneration, true,
      failure ?? { boundary: 'artifact', code: 'artifact-unavailable' }, options?.onlyBeforeDrive);
    if (result.ok) {
      await this.publishBrowserSummary();
    }
    return result;
  }

  private async fenceDrive(status: 'cancel-requested' | 'unknown', generation?: number,
    allowWaiting = false, failure?: FailureObservation,
    onlyBeforeDrive = false, observed?: FencedSettlement): Promise<OperatorDriveResult> {
    let originalGeneration: number | undefined;
    let reason: FenceReason | undefined;
    const result = await this.ctx.storage.transaction<OperatorDriveResult>(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      if (!record || record.phase !== 'queued') return { ok: false, reason: 'not-admitted' };
      // Share the transaction with beginDrive: a delayed parent refusal cannot interrupt its winner.
      if (onlyBeforeDrive && record.drive) return { ok: false, reason: 'stale-drive' };
      if (generation !== undefined && (record.drive?.generation !== generation
        || (record.drive.status !== 'running' && !(allowWaiting && record.drive.status === 'waiting')))) {
        return { ok: false, reason: 'stale-drive' };
      }
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (status === 'cancel-requested' && neverStartedDispatcherCancellation(record, lease)) {
        return { ok: true, state: structuredClone(record.drive!) };
      }
      if (record.drive && record.drive.status !== 'running' && record.drive.status !== 'waiting') {
        return { ok: false, reason: 'drive-settled' };
      }
      const state: OperatorDriveState = {
        generation: (record.drive?.generation ?? 0) + 1, status,
        checkpoint: record.drive?.checkpoint ?? null, result: record.drive?.result ?? null,
      };
      originalGeneration = lease?.generation ?? record.drive?.generation ?? 0;
      const expired = record.intent.deadline <= Date.now() || !!lease && lease.expiresAt <= Date.now();
      reason = { generation: originalGeneration, timestamp: Date.now(), boundary: status === 'cancel-requested' || expired ? 'fence'
        : failure?.boundary ?? 'platform', code: status === 'cancel-requested' ? 'cancelled' : expired ? 'deadline-expired'
          : failure?.code ?? 'platform-evidence-required', uncertain: status === 'unknown' };
      // Essential reason shares the authoritative fence transaction, independent of logging/optional ledger.
      const preLeaseBinding = !lease && record.receipt && isManagementReceipt(record.receipt)
        && record.receipt.selection.operator.profile === 'dispatcher' && record.executionContext
        ? { generation: originalGeneration, artifactDigest: record.executionContext.artifactDigest, inputDigest: record.receipt.intentDigest } : undefined;
      await tx.put<AdmissionState>('admission', { ...record, drive: state, diagnosticFence: reason,
        ...(preLeaseBinding ? { diagnosticsVersion: 1, diagnosticBinding: preLeaseBinding } : {}), updatedAt: Date.now() });
      if (lease && lease.status !== 'settled') {
        const functionalFailure = lease.functionalFailure ?? (failure && reason.code !== 'platform-evidence-required'
          ? { generation: originalGeneration, boundary: reason.boundary, code: reason.code,
            correlation: failure.correlation ?? assessmentScope(lease), previousSuccess: lease.lastHandoff,
            ...(failure.error?.transportStatus ? { transportStatus: failure.error.transportStatus } : {}) } : undefined);
        const fencedSettlement = observed && observed.submissionDigest === assessmentScope(lease).submissionDigest ? observed : undefined;
        await tx.put(DISPATCHER_LEASE, { ...lease, status: 'unknown', functionalFailure, fencedSettlement });
      }
      return { ok: true, state };
    });
    if (result.ok) {
      for (const controller of this.#modelControllers) controller.abort();
      if (originalGeneration !== undefined && reason) {
        this.#enqueueDiagnostic(async () => {
          await this.ctx.storage.transaction(async tx => {
            const record = await tx.get<AdmissionState>('admission');
            if (record?.diagnosticBinding && !await tx.get(DISPATCHER_LEASE)) await initializeDiagnostics(tx, record.diagnosticBinding);
          });
        });
        if (failure?.error) this.#recordDiagnostic(originalGeneration, failure.boundary, 'failed', failure.code,
          undefined, failure.correlation ?? {}, 'host', undefined, failure.error, failure.affectedOperations, failure.origin);
        this.#recordDiagnostic(originalGeneration, reason.boundary, 'unknown', reason.code, undefined, {}, 'host', reason.generation);
      }
    }
    return result;
  }

  /** The drive owns business progress; only the named Flue instance owns a conversation. */
  async admitDispatcher(generation: number, bundle: DispatcherApplication, artifactDigest: string,
    invocation: unknown): Promise<OperatorDriveResult> {
    try {
      if (await this.ctx.storage.get(APPLICATION_RETIREMENT) !== undefined) return { ok: false, reason: 'drive-settled' };
      if (!await this.#readOperatorGeneration(generation)) throw new Error('Inactive Dispatcher drive');
      const plan = await this.#readRuntimePlan();
      if (!plan || !isManagementReceipt(plan.receipt) || plan.receipt.selection.operator.profile !== 'dispatcher'
        || !hasApplicationWorkflow(plan.receipt.selection.manifestJson)
        || bundle.schemaVersion !== 3 || bundle.sourceCommit !== plan.receipt.selection.release.sourceCommit
        || artifactDigest !== plan.receipt.selection.release.bundleDigest || JSON.stringify(invocation) !== plan.invocationJson
        || artifactDigest !== plan.executionContext.artifactDigest
        || await createOperatorIntentDigest(plan.executionContext.operatorId, plan.activityId, plan.invocationJson) !== plan.receipt.intentDigest) {
        throw new Error('Dispatcher pin mismatch');
      }
      await authorizeDispatcherPlan(plan, this.#appEnv);
      if (!await this.#readOperatorGeneration(generation)) throw new Error('Inactive Dispatcher drive');
      const lease: DispatcherLease = { generation, artifactDigest, inputDigest: plan.receipt.intentDigest,
        expiresAt: plan.deadline, hosting: 'application', status: 'running', application: {
          version: 1, delivery: { token: crypto.randomUUID(), ordinal: 1 }, context: null, checkpointDigest: hashDiagnostic('null'),
        } };
      lease.lastHandoff = { boundary: 'admission', correlation: assessmentScope(lease) };
      // A wake is only a continuation opportunity. It cannot grant work or renew the deadline.
      await this.schedule(new Date(lease.expiresAt), 'reconcileDispatcherLease', { generation }, { idempotent: true });
      await this.ctx.storage.transaction(async tx => {
        const record = await tx.get<AdmissionState>('admission');
        if (await tx.get(APPLICATION_RETIREMENT) !== undefined || await applicationFenced(tx)
          || !record?.ownerKey || !this.#leaseMatches(record, lease, generation) || record.drive?.checkpoint !== null
          || !sameApplicationValue(record.receipt, plan.receipt) || (await tx.list({ prefix: 'dispatcher:', limit: 1 })).size) {
          throw new Error('Dispatcher admission unavailable');
        }
        await tx.put(DISPATCHER_LEASE, lease);
        await tx.put<DispatcherJournal>(DISPATCHER_JOURNAL, { generation, count: 0, nextOrdinal: 0, unresolved: 0 });
        await tx.put('admission', { ...record, diagnosticsVersion: 1 });
      });
      this.#enqueueDiagnostic(() => this.ctx.storage.transaction(tx => initializeDiagnostics(tx, lease)));
      const scope = assessmentScope(lease);
      this.#observeSteps(generation, 'admission', scope)({ name: 'trigger' }, 'completed');
      this.#recordDiagnostic(generation, 'admission', 'accepted', 'none', undefined, scope);
      await this.reconcileDispatcherLease({ generation });
      const state = (await this.ctx.storage.get<AdmissionState>('admission'))?.drive;
      return state?.generation === generation ? { ok: true, state } : { ok: false, reason: 'stale-drive' };
    } catch (error) {
      return this.interruptDrive(generation, { boundary: 'admission', code: 'admission-denied', error: captureError(error) });
    }
  }

  /** One writer per Activity. Eviction loses only the waiter, never the input, receipt or delivery. */
  async reconcileDispatcherLease(expected?: { generation: number }): Promise<void> {
    if (this.#reconciling) return this.#reconciling;
    const work = this.#advanceApplication(expected?.generation);
    this.#reconciling = work;
    try { await work; } finally { this.#reconciling = undefined; }
  }

  async #currentApplication(lease: DispatcherLease) {
    const plan = await this.#readRuntimePlan();
    if (!plan || !isManagementReceipt(plan.receipt) || plan.deadline !== lease.expiresAt
      || plan.executionContext.artifactDigest !== lease.artifactDigest || plan.receipt.intentDigest !== lease.inputDigest
      || !hasApplicationWorkflow(plan.receipt.selection.manifestJson)
      || await createOperatorIntentDigest(plan.executionContext.operatorId, plan.activityId, plan.invocationJson) !== lease.inputDigest
      || !sameApplicationValue(plan.configuredSelection, lease.configuredSelection)) throw new Error('Application authority changed');
    const { agentScope } = await authorizeDispatcherPlan(plan, this.#appEnv);
    const state = await this.ctx.storage.transaction(tx => this.#applicationFence(tx, lease));
    return { plan, state, selection: plan.receipt.selection, delegatedTest: !!agentScope };
  }

  async #applicationFence(tx: DurableObjectTransaction, lease: DispatcherLease) {
    const record = await tx.get<AdmissionState>('admission');
    const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
    if (!record?.ownerKey || !record.drive || !live?.application || !this.#leaseMatches(record, live, lease.generation)
      || live.application.version !== 1 || live.application.completed || live.expiresAt !== lease.expiresAt
      || live.artifactDigest !== lease.artifactDigest || live.inputDigest !== lease.inputDigest
      || !sameApplicationValue(record.configuredSelection, live.configuredSelection)
      || live.application.checkpointDigest !== hashDiagnostic(JSON.stringify(record.drive.checkpoint))
      || !sameApplicationValue(live.application, lease.application) || !sameApplicationValue(live.assessment, lease.assessment)
      || !sameApplicationValue(live.receipt, lease.receipt) || !sameApplicationValue(live.configuredSelection, lease.configuredSelection)
      || live.applicationCall !== lease.applicationCall) throw new Error('Stale application delivery');
    return { record, live };
  }

  // A transient read error neither changes the receipt nor schedules another
  // submission. Clear the gap only for an observation of that exact receipt.
  async #statusReadGap(lease: DispatcherLease, gap?: string) {
    if (lease.statusReadGap === gap || !gap && !lease.statusReadGap) return;
    await this.ctx.storage.transaction(async tx => {
      const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (live?.generation !== lease.generation || live.status !== 'running' || !lease.receipt
        || !sameApplicationValue(live.receipt, lease.receipt) || live.statusReadGap !== lease.statusReadGap) return;
      await tx.put(DISPATCHER_LEASE, { ...live, statusReadGap: gap ?? null });
    }).catch(() => undefined); // Observation loss cannot replace the original outcome.
  }

  async #advanceApplication(expected?: number) {
    const initial = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
    if (!initial || initial.hosting !== 'application' || initial.status !== 'running'
      || expected !== undefined && expected !== initial.generation) {
      if (expected !== undefined) await this.#retireDispatcherWakes(expected);
      return;
    }
    const replies: VerifiedReplies = {};
    let lease: DispatcherLease = initial;
    const { generation } = initial;
    let boundary: Boundary = 'admission';
    let observed: FencedSettlement | undefined;
    try {
      // Arm recovery before calling a child or the SDK. No SDK alarm or fiber is forwarded here.
      await this.#scheduleDispatcherRecheck(lease);
      let resuming = !!lease.configuredSelection;
      for (;;) {
        boundary = 'admission';
        const originalGrant: DispatcherLease = lease;
        const { plan, selection, state } = await measuredStep(this.#observeSteps(generation, boundary, operationScope(lease)),
          'grant-check', () => this.#currentApplication(originalGrant));
        // Reopening an existing delivery never selects a replacement provider.
        if (resuming) {
          await this.#resolveApplicationProfile(lease, plan);
          resuming = false;
        }
        const app = lease.application;
        const capacity = dispatcherCapacities(selection.operator.policy);
        const assessment = lease.assessment;
        if (!assessment) {
          boundary = 'continuation';
          const next = await this.#applicationDecision(lease, plan, selection, state.record.drive!.checkpoint, replies);
          if (!next) return; // A still-unknown write retains the existing wake and original deadline.
          lease = next;
          if (lease.status === 'settled') {
            await this.publishBrowserSummary();
            return;
          }
          continue;
        }
        verifyAssessmentIntent(assessment);
        if (!lease.configuredSelection || app.settlement || assessment.requestId !== app.delivery.token || lease.applicationCall || !Number.isSafeInteger(assessment.attempts)
          || assessment.attempts < 0 || assessment.binding !== assessmentBinding(assessment.id, app)) throw new Error('Invalid assessment');
        const correlation: Correlation & { deliveryDigest: string } = { ...assessmentScope(lease), deliveryDigest: hashDiagnostic(app.delivery.token),
          hostAttemptIndex: lease.receipt ? assessment.attempts - 1 : assessment.attempts };
        const wait = () => AbortSignal.timeout(Math.max(1, Math.min(capacity.driveTimeoutMs, plan.deadline - Date.now())));
        if (!lease.receipt) {
          boundary = 'submission';
          if (assessment.attempts >= submissionAttemptLimit(selection.operator.policy)) throw new Error('Submission capacity exhausted');
          const reserved: DispatcherLease = { ...lease, assessment: { ...assessment, attempts: assessment.attempts + 1 } };
          await this.ctx.storage.transaction(async tx => {
            const { live } = await this.#applicationFence(tx, originalGrant);
            await tx.put(DISPATCHER_LEASE, { ...live, assessment: reserved.assessment });
          });
          let receipt: AssessmentReceipt;
          try { receipt = await dispatchAssessment(assessment, wait()); }
          catch (error) {
            if (assessmentRefused(error)) throw error;
            this.#recordDiagnostic(generation, 'submission', 'unknown', 'submission-failed', error, correlation);
            return; // A lost ACK permits only the same durable intent on the next wake.
          }
          if (receipt.id !== assessment.id || receipt.requestId !== assessment.requestId
            || !Number.isSafeInteger(receipt.submissionId) || receipt.submissionId < 1) throw new Error('Foreign assessment receipt');
          // Admission can finish while cancellation is fencing the generation. Store the
          // exact ACK for withdrawal, without reviving that generation or a tool grant.
          const admitted = await this.ctx.storage.transaction(async tx => {
            const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
            if (!live || live.receipt || !sameApplicationValue(live.assessment, reserved.assessment)
              || !sameApplicationValue(live.application, app) || live.generation !== generation) throw new Error('Assessment changed');
            const next = { ...live, receipt, lastHandoff: { boundary: 'submission' as const,
              correlation: { ...correlation, ...receiptCorrelation(receipt, { id: assessment.id,
                requestId: assessment.requestId, submissionId: receipt.submissionId }) } } };
            await tx.put(DISPATCHER_LEASE, next);
            return next;
          });
          if (admitted.status !== 'running') {
            // Cancellation already published 'stopping' while the receipt was in flight.
            if (await this.#stopAssessment(admitted)) await this.publishBrowserSummary();
            return;
          }
          this.#recordDiagnostic(generation, 'submission', 'accepted', 'none', undefined, admitted.lastHandoff.correlation);
          lease = admitted;
          continue;
        }
        boundary = 'settlement';
        const receipt = lease.receipt;
        if (receipt.id !== assessment.id || receipt.requestId !== assessment.requestId || !assessment.attempts) {
          throw new Error('Crossed assessment');
        }
        let reply: Awaited<ReturnType<typeof readAssessment>>;
        try { reply = await readAssessment(assessment, receipt, wait()); }
        catch (error) {
          if (assessmentRefused(error)) throw error;
          await this.#statusReadGap(lease, correlation.submissionDigest);
          this.#recordDiagnostic(generation, 'settlement', 'unknown', 'continuation-not-ready', error, correlation);
          return; // Losing a read never sends another message.
        }
        if (reply === null) {
          await this.#statusReadGap(lease);
          return; // Pending: retain the receipt and scheduled wake.
        }
        // A confirmed interruption is not an accounted failed row. Preserve its
        // reason through the fence without allowing collection or another send.
        if (reply.requestId === receipt.requestId && reply.submissionId === receipt.submissionId
          && reply.status === 'unanswered' && (reply.reason === 'interrupted' || reply.reason === 'reset')
          && reply.text === '' && reply.data && typeof reply.data === 'object' && !Array.isArray(reply.data) && !Object.keys(reply.data).length) {
          observed = { submissionDigest: correlation.submissionDigest!, outcome: reply.reason };
          throw new Error('Assessment interrupted');
        }
        const outcome = assessmentOutcome(receipt, reply, capacity.assessmentBytes);
        observed = { submissionDigest: correlation.submissionDigest!, outcome: outcome.status === 'answered' ? 'answered' : outcome.reason };
        boundary = 'admission';
        await this.#currentApplication(lease);
        boundary = 'settlement';
        const original = lease;
        lease = await this.ctx.storage.transaction(async tx => {
          const { live, record } = await this.#applicationFence(tx, original);
          await this.#accountApplication(tx, live, record, replies);
          const key = applicationDeliveryKey(generation, correlation.deliveryDigest);
          if (await tx.get(key) !== undefined) throw new Error('Repeated delivery');
          const proof = applicationDeliveryProofSchema.parse({ version: 1, activityId: plan.activityId, ownerKey: record.ownerKey,
            generation, artifactDigest: live.artifactDigest, inputDigest: live.inputDigest, receipt,
            delivery: { ordinal: app.delivery.ordinal, digest: correlation.deliveryDigest }, terminalAt: Date.now(),
            ...(outcome.status === 'answered' ? { outcome: 'completed' } : { outcome: 'failed', reason: outcome.reason }),
            // Research was read-only. The consumer may still publish for this
            // delivery; its proof is unavailable until that decision commits.
            noExternalWrites: true });
          await tx.put(key, proof);
          const next: DispatcherLease = { ...live, assessment: undefined, statusReadGap: undefined,
            ...(outcome.status === 'failed' && !live.functionalFailure ? { functionalFailure: { generation,
              boundary: 'settlement', code: 'settlement-failed', reason: outcome.reason, correlation,
              previousSuccess: live.lastHandoff } } : {}),
            lastHandoff: { boundary: 'settlement', correlation }, application: { ...app, context: null,
            delivery: { token: crypto.randomUUID(), ordinal: app.delivery.ordinal + 1 },
            settlement: outcome, settlementDigest: hashDiagnostic(JSON.stringify(outcome)) } };
          await tx.put(DISPATCHER_LEASE, next);
          return next;
        });
        observed = undefined;
        this.#recordDiagnostic(generation, 'settlement', outcome.status === 'answered' ? 'completed' : 'failed',
          outcome.status === 'answered' ? 'none' : 'settlement-failed', undefined, correlation);
      }
    } catch (error) {
      const journal = error instanceof DispatcherJournalUnaccounted ? error.detail : undefined;
      const fenced = await this.fenceDrive('unknown', generation, false, { boundary: journal ? 'settlement' : boundary, code: journal ? 'journal-unaccounted'
        : boundary === 'submission' ? 'submission-failed' : boundary === 'settlement' ? 'settlement-failed'
          : boundary === 'continuation' ? 'continuation-not-ready' : 'authority-denied',
        correlation: operationScope(lease), error: error instanceof ApplicationResponseError ? undefined
          : { ...captureError(error), ...(journal ? { publicCode: 'journal-unaccounted' as const, journal } : {}) }
      }, false, observed);
      if (fenced.ok) await this.publishBrowserSummary();
    } finally {
      const current = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
      if (current?.generation !== generation || current.status !== 'running') await this.#retireDispatcherWakes(generation);
    }
  }

  async #resolveApplicationProfile(lease: DispatcherLease, plan: OperatorRuntimePlan) {
    const { generation, configuredSelection } = lease;
    const correlation = operationScope(lease);
    const logging = executionLoggingEnabled(plan.receipt);
    const report = logging ? this.#observeSteps(generation, 'model', correlation) : undefined;
    let failedStep: EventObservation['step'];
    try {
      return (await discoverDispatcherOwnerProfile({ generation, plan, env: this.#appEnv,
        observeStep: (step, outcome) => {
          if (outcome === 'failed') failedStep ??= step;
          report?.(step, outcome);
        }, current: async () => this.#readOperatorGeneration(generation) }, configuredSelection)).selection;
    } catch (error) {
      const policy = failedStep?.name === 'policy-check';
      await this.#assessmentFailure(lease, { generation, correlation, boundary: policy ? 'admission' : 'model',
        code: policy ? 'authority-denied' : 'profile-unavailable', step: failedStep });
      throw error;
    }
  }

  async #applicationDecision(lease: DispatcherLease, plan: OperatorRuntimePlan,
    selection: ManagementAdmissionReceipt['selection'], checkpoint: unknown, replies: VerifiedReplies): Promise<DispatcherLease | undefined> {
    const { generation, artifactDigest, inputDigest, application: app } = lease;
    const { activityId } = plan;
    const { installation, release, operator } = selection;
    const loader = this.#appEnv.LOADER;
    const correlation = operationScope(lease);
    const logging = executionLoggingEnabled(plan.receipt);
    const { bundle, manifest } = await measuredStep(logging ? this.#observeSteps(generation, 'artifact', correlation) : undefined,
      'package', async () => {
        const bytes = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').getManagementBundle(artifactDigest);
        if (!loader || !bytes) throw new Error('Application unavailable');
        const bundle = await parseDispatcherApplication(bytes, artifactDigest, release.sourceCommit);
        const manifest = parsePinnedOperatorManifest(selection.manifestJson, operator.repositoryUrl);
        if (!manifest.application || manifest.artifact.sha256 !== artifactDigest || !manifest.outputSchema) throw new Error('Application mismatch');
        return { bundle, manifest };
      }).catch(async error => {
        await this.#assessmentFailure(lease, { generation, boundary: 'artifact', code: 'artifact-unavailable', correlation });
        throw error;
      });
    const capacity = dispatcherCapacities(operator.policy);
    const call = crypto.randomUUID();
    const step: ScopedDispatcherStep = { scope: 'application', generation, artifactDigest, inputDigest, activityId,
      delivery: app.delivery.token, call };
    const initialData: InitialData = { activityId, generation, input: JSON.parse(plan.invocationJson),
      configuration: JSON.parse(installation.configurationJson ?? '{}'),
      run: { inputDigest, releaseDigest: artifactDigest, deadline: new Date(lease.expiresAt).toISOString() },
      settings: { githubApiOrigin: dispatcherGithubApiOrigin(this.#appEnv), sourceResponseBytes: sourceResponseBytes(installation.policy),
        assessmentBytes: capacity.assessmentBytes } };
    const { OperatorDispatcherCapability } = (this.ctx as unknown as { exports: Parameters<typeof createDispatcherOperation>[0]['exports'] }).exports;
    const capability = OperatorDispatcherCapability({ props: { activityId, generation, step } });
    await this.#currentApplication(lease).catch(async error => {
      await this.#assessmentFailure(lease, { generation, boundary: 'admission', code: 'authority-denied', correlation: operationScope(lease) });
      throw error;
    });
    const { granted, evidence } = await this.ctx.storage.transaction(async tx => {
      const { record, live } = await this.#applicationFence(tx, lease);
      const { evidence } = await this.#accountApplication(tx, live, record, replies, true);
      const granted = { ...live, applicationCall: call, lastHandoff: { boundary: 'delivery' as const, correlation: operationScope(live) } };
      await tx.put(DISPATCHER_LEASE, granted);
      return { granted, evidence };
    });
    this.#recordDiagnostic(generation, 'delivery', 'accepted', 'none', undefined, correlation);
    const reportPlan = logging ? this.#observeSteps(generation, 'continuation', correlation) : undefined;
    let failedPlan: EventObservation['step'];
    let childFailure: ChildFailure | undefined;
    const observe: StepObserver = (step, outcome) => {
      if (outcome === 'failed') failedPlan = step;
      if (outcome !== 'failed' || !childFailure) reportPlan?.(step, outcome);
    };
    const refused = async (error: unknown): Promise<never> => {
      const metadata = captureError(error);
      const report = childFailure;
      const timestamp = Date.now();
      await this.#assessmentFailure(granted, { generation, boundary: 'continuation', code: 'continuation-not-ready',
        correlation, step: failedPlan, childFailure: report, transportStatus: report?.status ?? metadata.transportStatus });
      if (logging && report) this.#retainDiagnostic(generation, { timestamp, owner: 'host', boundary: 'continuation',
        outcome: 'failed', code: 'continuation-not-ready', evidence: 'observed', origin: 'catching', source: hostSource('continuation'),
        correlation, step: failedPlan, childFailure: report, error: { ...metadata, transportStatus: report.status } });
      throw error;
    };
    const revoke = (readback: boolean) => this.ctx.storage.transaction(async tx => {
      const { live, record } = await this.#applicationFence(tx, granted);
      if (readback) {
        if (!(await loadDispatcherJournal(tx, generation)).unresolved) throw new ApplicationResponseError('Unbound readback', 409);
        await this.#accountApplication(tx, live, record, replies, true);
      }
      const current = { ...live, applicationCall: undefined };
      await tx.put(DISPATCHER_LEASE, current);
      return current;
    });
    const wire = await measuredStep(observe, 'application-plan', async () => {
      const body = await this.#boundedDispatcher(lease, async () => {
        const started = Date.now();
        const response = await invokeDispatcherChild(loader!, bundle, capability, { kind: app.settlement ? 'settled' : 'prepare',
          initialData, checkpoint, ...(app.settlement ? { settlement: app.settlement, evidence } : {}) });
        if (!response.ok) childFailure = childResponseFailure(response, started);
        if (response.status === 409) {
          void response.body?.cancel().catch(() => undefined);
          return null;
        }
        if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
          void response.body?.cancel().catch(() => undefined);
          if (childFailure) throw new ApplicationResponseError('Application decision unavailable', response.status);
          throw Object.assign(new Error('Application decision unavailable'), { transportStatus: response.status });
        }
        return readDispatcherBody(response, AbortSignal.timeout(Math.max(1, lease.expiresAt - Date.now())), capacity.assessmentBytes + 64 * 1024);
      });
      // A child 409 is a refusal unless the journal proves this delivery owns
      // the uncertain write. Preserve any journal failure as well as the status.
      if (body === null) await revoke(true);
      return body;
    }).catch(refused);
    if (wire === null) return undefined;
    const revoked = await revoke(false);
    const decision = await measuredStep(observe, 'parse', () => parseApplicationDecision(JSON.parse(wire), capacity.assessmentBytes)).catch(refused);
    let configuredSelection = lease.configuredSelection;
    if (decision.kind === 'dispatch') {
      if (decision.tools.length + 1 > capacity.inferenceToolLimit) throw new Error('Too many assessment tools');
      configuredSelection = await this.#resolveApplicationProfile(revoked, plan);
    }
    // Only a parsed terminal decision starts collection: validate, reauthorize, account and commit.
    const collectionStart = decision.kind === 'complete' ? Date.now() : undefined;
    const collectionStep = collectionStart === undefined ? undefined
      : () => ({ name: 'collection' as const, durationMs: Math.max(0, Date.now() - collectionStart) });
    const commit = (invalidResult: boolean, delegatedTest: boolean) => this.ctx.storage.transaction(async tx => {
      const { live, record } = await this.#applicationFence(tx, revoked);
      const accounting = await this.#accountApplication(tx, live, record, decision.kind === 'complete' ? {} : replies);
      if (app.settlement && live.receipt && !accounting.noExternalWrites) {
        // A mutation belongs to the settlement being consumed, not the next
        // assessment. Close its write evidence together with the decision.
        const key = applicationDeliveryKey(generation, hashDiagnostic(live.receipt.requestId));
        const proof = applicationDeliveryProofSchema.parse(await tx.get(key));
        await tx.put(key, { ...proof, noExternalWrites: false });
      }
      if (live.expiresAt <= Date.now()) throw new Error('Application authority expired');
      if (invalidResult) {
        // Only a fully received terminal decision can establish a bad output. Keep the original
        // generation for repair accounting; do not collect the rejected result or checkpoint.
        if (!delegatedTest || accounting.generationHasWrites || accounting.attention || live.functionalFailure) {
          throw new Error('Invalid Dispatcher result');
        }
        const failed: DispatcherLease = { ...live, status: 'settled', terminalAt: Date.now(), functionalFailure: {
          generation, boundary: 'continuation', code: 'response-unusable', step: collectionStep?.(),
          correlation, previousSuccess: live.lastHandoff } };
        await tx.put(DISPATCHER_LEASE, failed);
        await tx.put<AdmissionState>('admission', { ...record, updatedAt: Date.now(),
          drive: { ...record.drive!, status: 'failed', result: null } });
        return failed;
      }
      const application: ApplicationWorkflow = { version: 1, delivery: app.delivery,
        checkpointDigest: hashDiagnostic(JSON.stringify(decision.checkpoint)), context: decision.kind === 'dispatch' ? decision.context : null };
      const drive = { ...record.drive!, checkpoint: decision.checkpoint };
      let next: DispatcherLease;
      if (decision.kind === 'complete') {
        next = { ...live, status: 'settled', terminalAt: Date.now(), application: { ...application,
          completed: true, attention: accounting.attention, resultDigest: hashDiagnostic(JSON.stringify(decision.result)) } };
        await tx.put<AdmissionState>('admission', { ...record, browserCollectionConsumed: true, updatedAt: Date.now(),
          drive: { ...drive, status: 'completed', result: decision.result } });
      } else {
        const prepared = prepareAssessment({ activityId, generation, artifactDigest, inputDigest, model: 'codeflare/owner',
          instructions: decision.instructions, tools: decision.tools }, decision.message, app.delivery.token);
        next = { ...live, application, receipt: undefined, configuredSelection,
          assessment: { ...prepared, attempts: 0, binding: assessmentBinding(prepared.id, application) } };
        await tx.put<AdmissionState>('admission', { ...record, drive, configuredSelection, updatedAt: Date.now() });
      }
      await tx.put(DISPATCHER_LEASE, next);
      return next;
    });
    let collected = false;
    try {
      const invalidResult = decision.kind === 'complete' && !matchesDispatcherData(manifest.outputSchema!, decision.result);
      const { delegatedTest } = await this.#currentApplication(revoked).catch(async error => {
        await this.#assessmentFailure(revoked, { generation, boundary: 'admission', code: 'authority-denied', correlation });
        throw error;
      });
      const next = await commit(invalidResult, delegatedTest);
      collected = next.application.completed === true;
      return next;
    } finally {
      if (collectionStep && reportPlan) {
        try { reportPlan(collectionStep(), collected ? 'completed' : 'failed'); }
        catch { /* Optional timing cannot change the commit or mask its refusal. */ }
      }
    }
  }

  async #accountApplication(tx: DurableObjectTransaction, lease: DispatcherLease, state: AdmissionState,
    replies: VerifiedReplies, allowReadback = false) {
    const { entries } = await this.#applicationExecutionSnapshot(tx, undefined, false, replies);
    const accounting = applicationJournalAccounting(entries, lease.generation, state.intent.activityId,
      lease.application.delivery.token, state.ownerKey, allowReadback);
    if (!accounting.ok) {
      const journal = await loadDispatcherJournal(tx, lease.generation);
      throw new DispatcherJournalUnaccounted({ gate: journal.unresolved ? 'unresolved-count' : 'operation-binding',
        unresolved: journal.unresolved, inspectedUnresolved: journal.unresolved, phase: 'single', phaseIndex: null });
    }
    entries.delete(DISPATCHER_LEASE);
    replies.previous = entries;
    return accounting;
  }

  /** Only the original receipt can be stopped. Withdrawal is not proof of settlement. */
  async #stopAssessment(lease: DispatcherLease) {
    const { assessment, receipt } = lease;
    if (!assessment || !receipt || lease.status !== 'unknown' || lease.hosting !== 'application'
      || assessment.binding !== assessmentBinding(assessment.id, lease.application)) return;
    try {
      const signal = AbortSignal.timeout(5000);
      await abortAssessment(assessment, receipt, signal);
      const reply = await readAssessment(assessment, receipt, signal, 'after-abort');
      if (reply?.status !== 'unanswered' || reply.reason !== 'aborted' || reply.requestId !== receipt.requestId
        || reply.submissionId !== receipt.submissionId || reply.text !== '' || Object.keys(reply.data).length) return;
      const confirmed = await this.ctx.storage.transaction(async tx => {
        const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        if (live?.status !== 'unknown' || live.generation !== lease.generation || !sameApplicationValue(live.receipt, receipt)
          || !sameApplicationValue(live.assessment, assessment)) return false;
        await tx.put(DISPATCHER_LEASE, { ...live, aborted: true });
        return true;
      });
      if (confirmed) this.#observeSteps(lease.generation, 'fence', assessmentScope(lease))({ name: 'cleanup' }, 'completed');
      return confirmed;
    } catch (error) { this.#recordDiagnostic(lease.generation, 'fence', 'unknown', 'cleanup-failed', error, assessmentScope(lease)); }
  }

  /** Derive state scope from the current private application invocation. A tool
   * cannot acquire coordination authority by knowing a key or a previous receipt. */
  async #applicationState(generation: number, request: Request, step: ScopedDispatcherStep, path: string,
    trace?: InferenceDiagnosticContext): Promise<Response> {
    const execution = path === '/v1/dispatcher/execution';
    const review = path === '/v1/dispatcher/catalog-review';
    const noStore = { 'cache-control': 'no-store' };
    const current = async (write = false) => {
      const plan = await this.#readRuntimePlan();
      if (!plan || !isManagementReceipt(plan.receipt)) throw new Error('Application plan unavailable');
      const authorization = await authorizeDispatcherPlan(plan, this.#appEnv, review ? 'catalog-review' : undefined);
      const lease = await this.ctx.storage.transaction(async tx => {
        const record = await tx.get<AdmissionState>('admission');
        const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        if (request.signal.aborted || !this.#operationMatches(record, live, generation, step, write ? 'write' : 'state')
          || write && (await loadDispatcherJournal(tx, generation)).unresolved) {
          throw new Error('Application state authority expired');
        }
        return live!;
      });
      return { plan, authorization, lease };
    };
    const { plan, authorization, lease } = await current();
    if (!isManagementReceipt(plan.receipt)) return dispatcherRefusal('execution-inactive');
    const { installation, operator, release, controlsRevision } = plan.receipt.selection;
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return dispatcherRefusal('request-invalid');
    const value: unknown = JSON.parse(await readDispatcherBody(request, request.signal, review ? 16 * 1024 : 1024 * 1024));
    if (trace && !review) emitRaw(trace, 'dispatcher-application-request', () => ({ path, body: value }));
    const key = z.string().min(1).refine(value => new TextEncoder().encode(value).byteLength <= 1024);
    const executionRequest: ApplicationExecutionRequest | undefined = execution ? z.discriminatedUnion('operation', [
      z.strictObject({ operation: z.literal('read'), key, activityId: syncIdentity, version: syncDigest }),
      z.strictObject({ operation: z.literal('read-delivery'), key, activityId: syncIdentity, version: syncDigest }),
      z.strictObject({ operation: z.literal('retire'), key, activityId: syncIdentity, version: syncDigest }),
      z.strictObject({ operation: z.literal('read-coordination'), key, version: syncDigest }),
      z.strictObject({ operation: z.literal('release-coordination'), key, version: syncDigest }),
    ]).parse(value) : undefined;
    const parsed = !execution && !review ? z.discriminatedUnion('operation', [
      z.strictObject({ operation: z.literal('read'), keys: z.array(key).min(1).max(64) }),
      z.strictObject({ operation: z.literal('compare-exchange'),
        expected: z.array(z.strictObject({ key, version: z.string().regex(/^[a-f0-9]{64}$/).nullable() })).min(1).max(64),
        writes: z.array(z.strictObject({ key, value: z.json(), coordination: z.json().optional() })).min(1).max(64) }),
    ]).parse(value) : undefined;
    const binding: RuntimeApplicationStateBinding = {
      principal: 'operator', human: structuredClone(authorization.authority.human),
      ...(authorization.delegation ? { delegation: structuredClone(authorization.delegation) } : {}),
      sourceId: String(operator.repositoryId), sourceRepositoryId: operator.repositoryId,
      operatorId: operator.id, installationId: installation.id, ownerKey: await operatorOwnerKey(authorization.authority.human),
      activityId: plan.activityId, generation, deadline: lease.expiresAt, releaseId: release.id,
      bundleDigest: release.bundleDigest, installationRevision: installation.revision, operatorRevision: operator.revision,
      controlsRevision, intentDigest: lease.inputDigest, deliveryToken: step.delivery,
      originDelivery: { deliveryDigest: hashDiagnostic(step.delivery) },
    };
    if (review) {
      const command = catalogReviewRequest.safeParse(value);
      if (!command.success) return dispatcherRefusal('request-invalid');
      const input = command.data;
      const deciding = input.operation === 'decide';
      if (deciding && lease.application.settlement?.status !== 'answered') return dispatcherRefusal('policy-denied');
      const routes = deciding && input.decision === 'approve'
        ? (await loadDispatcherRoutes(this.#appEnv, authorization.routingGroups)).routeCatalog : [];
      const fresh = await current(deciding);
      if (!sameApplicationValue(authorization.authority.human, fresh.authorization.authority.human)
        || !sameApplicationValue(authorization.routingGroups, fresh.authorization.routingGroups)) return dispatcherRefusal('authority-unverified');
      const result = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').applyCatalogReview(binding, input, routes);
      await current();
      if ('status' in result && result.status === 'denied') return dispatcherRefusal('policy-denied');
      if ('status' in result && result.status === 'conflict') return dispatcherRefusal('operation-conflict', 409);
      return Response.json(result, { headers: noStore });
    }
    await current();
    const registry: {
      applyApplicationState(binding: RuntimeApplicationStateBinding, request: ApplicationStateRequest): Promise<unknown>;
      applyApplicationExecution(binding: RuntimeApplicationStateBinding, request: ApplicationExecutionRequest): Promise<unknown>;
    } = this.#appEnv.OPERATOR_REGISTRY.getByName('registry');
    const result = executionRequest ? await registry.applyApplicationExecution(binding, executionRequest)
      : await registry.applyApplicationState(binding, parsed!);
    await current();
    // Historical payloads belong only in the original owner's dual-policy archive.
    if (trace && !executionRequest) emitRaw(trace, 'dispatcher-application-response', () => result);
    if (result && typeof result === 'object' && 'error' in result) {
      const error = z.strictObject({ status: z.union([z.literal(400), z.literal(403), z.literal(503)]),
        code: z.enum(['application-state-invalid-request', 'application-state-denied', 'application-state-unavailable',
          'application-execution-invalid-request', 'application-execution-denied', 'application-execution-unavailable']) }).parse(result.error);
      return Response.json({ code: error.code }, { status: error.status, headers: noStore });
    }
    const conflict = result && typeof result === 'object' && 'status' in result && result.status === 'conflict';
    return Response.json(result, { status: conflict ? 409 : 200, headers: noStore });
  }

  async #inferenceArchive(context: InferenceDiagnosticContext | undefined, plan: OperatorRuntimePlan) {
    if (!context?.privateArchive || context.loggingEnabled === false) return undefined;
    const exports = (this.ctx as unknown as { exports: { OperatorDispatcherCapability: InferenceArchiveFactory } }).exports;
    return inferenceArchiveCapability(context, { ownerKey: await operatorOwnerKey(plan.executionContext.owner),
      receiptDigest: await sha256(JSON.stringify(plan.receipt)) }, options => exports.OperatorDispatcherCapability(options));
  }

  /** Passive private history: no lease, runtime-plan recovery, current policy or deadline authority. */
  async readOwnerRawCaptures(credential: OwnerRawReadCredential, input: OwnerRawReadRequest): Promise<Response> {
    try {
      const request = parseOwnerRawReadRequest(input);
      const reader = await requireOwnerRawReader(this.#appEnv, credential);
      const scope = request.scope;
      if (scope.kind !== 'activity' || !this.#appEnv.OPERATOR_ACTIVITY
        || this.#appEnv.OPERATOR_ACTIVITY.idFromName(scope.activityId).toString() !== this.ctx.id.toString()) {
        return ownerRawReadUnavailable();
      }
      const retained = async (): Promise<ManagementAdmissionReceipt> => {
        const state = await this.ctx.storage.get<AdmissionState>('admission');
        if (!state?.executionContext || !state.receipt || !isManagementReceipt(state.receipt)
          || state.ownerKey !== reader.ownerKey || state.intent.activityId !== scope.activityId
          || !('installationId' in state.intent) || state.executionContext.activityId !== scope.activityId
          || state.executionContext.schemaVersion !== 1 || state.executionContext.principal !== 'operator'
          || state.executionContext.operatorId !== state.intent.operatorId
          || await operatorOwnerKey(state.executionContext.owner) !== reader.ownerKey) throw new Error('Raw capture unavailable');
        const receipt = state.receipt;
        const { installation, operator, release, controlsRevision } = receipt.selection;
        if (!Number.isSafeInteger(receipt.admittedAt) || receipt.admittedAt <= 0
          || [receipt.expectedInstallationRevision, receipt.expectedOperatorRevision]
            .some(revision => !Number.isSafeInteger(revision) || revision < 1)
          || !Number.isSafeInteger(receipt.expectedControlsRevision) || receipt.expectedControlsRevision < 0
          || !syncIdentity.safeParse(installation.id).success || !syncIdentity.safeParse(release.id).success
          || !syncDigest.safeParse(release.bundleDigest).success || !executionLoggingEnabled(receipt)
          || operator.policy.loggingEnabled !== undefined && typeof operator.policy.loggingEnabled !== 'boolean'
          || receipt.activityId !== scope.activityId || receipt.installationId !== state.intent.installationId
          || receipt.intentDigest !== state.intent.intentDigest
          || receipt.intentDigest !== await createOperatorIntentDigest(state.intent.operatorId, scope.activityId, state.invocationJson ?? 'null')
          || installation.id !== receipt.installationId || installation.releaseId !== release.id
          || installation.operatorId !== state.intent.operatorId || operator.operatorId !== state.intent.operatorId
          || release.operatorId !== state.intent.operatorId || release.bundleDigest !== state.executionContext.artifactDigest
          || receipt.expectedInstallationRevision !== state.intent.expectedInstallationRevision
          || receipt.expectedInstallationRevision !== installation.revision
          || receipt.expectedOperatorRevision !== state.intent.expectedRevision || receipt.expectedOperatorRevision !== operator.revision
          || receipt.expectedControlsRevision !== state.intent.expectedControlsRevision || receipt.expectedControlsRevision !== controlsRevision) {
          throw new Error('Raw capture unavailable');
        }
        return receipt;
      };
      const receipt = await retained();
      const original = JSON.stringify(receipt);
      const checkRetained = async () => {
        if (JSON.stringify(await retained()) !== original) throw new Error('Raw capture unavailable');
      };
      const guard = async () => { await reader.guard(); await checkRetained(); };
      const authorizePass = async () => { await reader.authorize(); await checkRetained(); };
      const storage = await createOwnerRawCaptureStorage(this.#appEnv, this.ctx.storage, guard);
      // Generation comes from the authenticated scoped locator, not the current drive/lease.
      // Every locator on the selected page must agree with the retained original receipt.
      return await readOwnerRawCapturePage({ request, ownerKey: reader.ownerKey, storage: { ...storage, authorizePass },
        bindingPins: { installationId: receipt.selection.installation.id, releaseId: receipt.selection.release.id } });
    } catch { return ownerRawReadUnavailable(); }
  }

  #captureTrace(context: InferenceDiagnosticContext, source: Pick<AdmissionState, 'receipt' | 'executionContext'>): InferenceDiagnosticContext {
    if (context.loggingEnabled === false) return context;
    const pin = capturePin(context.generation, source);
    if (!pin) return context;
    this.#capture.resume(pin);
    return { ...context, privateArchive: (stage: string, value: unknown) => {
      if (stage === 'interceptor-archive-unavailable') this.#capture.missing(pin);
      this.#capture.record(pin, stage, () => value);
    } };
  }

  /** Fencing advances the drive, not the generation that owns staged evidence.
   * This lookup is never used to authorize an interceptor or new execution. */
  #captureGeneration(state: AdmissionState, lease?: DispatcherLease) {
    const { drive, diagnosticFence } = state;
    if (!drive) return;
    if (drive.status !== 'unknown' && drive.status !== 'cancel-requested') return drive.generation;
    if (lease?.status === 'unknown' && drive.generation === lease.generation + 1
      && diagnosticFence?.generation === lease.generation && this.#diagnosticBindingValid(state, lease)) return lease.generation;
  }

  /** Recheck the original policy and owner for each archive I/O. Only one
   * staged record can be open; the functional request never awaits delivery. */
  async #uploadCapture({ pin, captureId, payload, signal }: StagedCapture) {
    const original = async () => {
      signal.throwIfAborted();
      const state = await this.ctx.storage.get<AdmissionState>('admission');
      if (!state?.drive || !state.receipt || !isManagementReceipt(state.receipt) || !state.executionContext
        || !state.ownerKey || state.intent.activityId !== state.executionContext.activityId) throw Error('Raw capture unavailable');
      const generation = this.#captureGeneration(state, state.diagnosticFence
        ? await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE) : undefined);
      if (!generation || capturePin(generation, state) !== pin) throw Error('Raw capture unavailable');
      return { ownerKey: state.ownerKey, owner: state.executionContext.owner, installationId: state.receipt.selection.installation.id,
        releaseId: state.receipt.selection.release.id, scope: { kind: 'activity' as const,
          activityId: state.intent.activityId, generation } };
    };
    const { owner, ...binding } = await original();
    if (binding.ownerKey !== await operatorOwnerKey({ ...owner, audiences: [...owner.audiences] })) throw Error('Raw capture unavailable');
    const storage = await createOwnerRawCaptureStorage(this.#appEnv, this.ctx.storage, async () => {
      if ((await original()).ownerKey !== binding.ownerKey) throw Error('Raw capture unavailable');
      signal.throwIfAborted();
    });
    return archiveStagedCapture({ ...binding, captureId }, storage, payload);
  }

  /** Write-only interceptor. RPC completion means durable staging, never final archive verification. */
  async retainDispatcherInferenceObservation(input: InferenceArchiveBinding, stage: string, value: unknown): Promise<void> {
    if (typeof stage !== 'string' || !stage) throw new Error('Raw capture unavailable');
    const binding = z.strictObject({ activityId: syncIdentity, generation: z.number().int().positive().safe(),
      ownerKey: syncDigest, receiptDigest: syncDigest }).parse(input);
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (!state?.executionContext || !state.receipt || !isManagementReceipt(state.receipt)
      || state.intent.activityId !== binding.activityId || state.ownerKey !== binding.ownerKey
      || state.drive?.generation !== binding.generation || !executionLoggingEnabled(state.receipt)
      || hashDiagnostic(JSON.stringify(state.receipt)) !== binding.receiptDigest
      || !this.#capture.record(capturePin(binding.generation, state), stage, () => value)) throw new Error('Raw capture unavailable');
  }

  async #scheduleDispatcherRecheck(lease: DispatcherLease): Promise<void> {
    // Agents includes the executing one-shot in its deduplication set. Re-arming
    // it inside its callback loses the next wake. One idempotent interval stays
    // armed across interruptions; the separate original deadline never moves.
    if (lease.expiresAt - Date.now() <= 5000) return;
    try {
      await this.scheduleEvery(5, 'reconcileDispatcherLease', { generation: lease.generation });
      this.#recordDiagnostic(lease.generation, 'scheduling', 'completed');
    } catch (error) {
      this.#recordDiagnostic(lease.generation, 'scheduling', 'failed', 'unclassified', error);
      throw error;
    }
  }

  async #retireDispatcherWakes(generation: number) {
    try {
      for (const row of await this.listSchedules()) {
        if (row.callback === 'reconcileDispatcherLease' && sameApplicationValue(row.payload, { generation })) {
          await this.cancelSchedule(row.id);
        }
      }
    } catch (error) {
      // A stale wake can only repeat cleanup; the durable fence is authoritative.
      this.#recordDiagnostic(generation, 'scheduling', 'failed', 'cleanup-failed', error);
    }
  }

  /** Interceptors recheck the same reservation at each physical send. No credential
   * or user input travels on this path and a completed slot grants no authority. */
  async dispatcherModelEgressCurrent(generation: number, profileDigest: string, operationId: string,
    claim?: DispatcherOperationRecord['modelSend']): Promise<ConfiguredDispatcherInference | null> {
    try {
      const lease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
      if (lease?.hosting === 'application' && /^model-[a-f0-9]{64}$/.test(operationId)) {
        const selection = lease.configuredSelection;
        const assessmentId = lease.assessment?.id;
        if (!assessmentId || !selection || selection.profileDigest !== profileDigest) return null;
        const plan = await this.#readRuntimePlan();
        if (!plan) return null;
        const current = (consume = false) => this.ctx.storage.transaction(async tx => {
          const active = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
          const state = await tx.get<AdmissionState>('admission');
          const journal = await loadDispatcherJournal(tx, generation);
          const key = dispatcherEntryKey(journal, operationId);
          const slot = await tx.get<DispatcherOperationRecord>(key);
          if (!this.#leaseMatches(state, active, generation) || active?.hosting !== 'application' || active.status !== 'running'
            || active.assessment?.id !== assessmentId || !sameApplicationValue(state?.configuredSelection, selection)
            || !sameApplicationValue(active.configuredSelection, selection)
            || !active.application || active.application.completed
            || slot?.generation !== generation || slot.phase !== 'reserved' || slot.model?.assessmentId !== assessmentId
            || slot.model.profileDigest !== profileDigest || slot.model.delivery !== active.application.delivery.token
            || modelSlotId(assessmentId, slot.model.turn) !== operationId || slot.terminalOutcome !== undefined
            || slot.responseDigest !== undefined || slot.ordinal === undefined || slot.ordinal < 0 || slot.ordinal >= journal.count) return false;
          if (claim === undefined) return true;
          if (selection.source === 'pi-native' ? claim !== 'native' : !['rest', 'compat', 'fallback'].includes(claim)) return false;
          // Only the trusted Gateway interceptor can request the second leg after a REST 404.
          if (claim === 'fallback' ? slot.modelSend !== 'rest' : slot.modelSend !== undefined) return false;
          if (consume) await tx.put(key, { ...slot, modelSend: claim });
          return true;
        });
        await currentModel({ generation, operationId, selection, plan, env: this.#appEnv, current,
          signal: AbortSignal.timeout(Math.max(1, lease.expiresAt - Date.now())) });
        if (claim !== undefined && !await current(true)) return null;
        return selection;
      }
      return null;
    } catch { return null; }
  }

  #leaseMatches(record: AdmissionState | undefined, lease: DispatcherLease | undefined, generation: number): boolean {
    return !!record?.receipt && !!lease && record.phase === 'queued' && record.drive?.status === 'running'
      && record.drive.generation === generation && lease.generation === generation
      && lease.hosting === 'application' && lease.status === 'running' && lease.expiresAt > Date.now()
      && record.intent.deadline > Date.now() && lease.inputDigest === record.receipt.intentDigest
      && lease.artifactDigest === record.executionContext?.artifactDigest;
  }

  /** Parent-only local fence checked by the restricted binding before every SDK call and effect. */
  async dispatcherGenerationCurrent(generation: number): Promise<boolean> {
    if (!Number.isSafeInteger(generation) || generation < 1) return false;
    const [record, lease] = await Promise.all([this.ctx.storage.get<AdmissionState>('admission'),
      this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE)]);
    return this.#leaseMatches(record, lease, generation);
  }

  async #boundedDispatcher<T>(lease: DispatcherLease, run: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (lease.expiresAt <= Date.now()) throw new Error('Dispatcher lease expired');
      return await Promise.race([run(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Dispatcher lease expired')), lease.expiresAt - Date.now());
      })]);
    } finally { clearTimeout(timer); }
  }

  #diagnosticBindingValid(state: AdmissionState, lease: DispatcherLease): boolean {
    return !!state.receipt && isManagementReceipt(state.receipt) && state.receipt.selection.operator.profile === 'dispatcher'
      && state.receipt.intentDigest === lease.inputDigest && state.receipt.selection.release.bundleDigest === lease.artifactDigest
      && state.executionContext?.artifactDigest === lease.artifactDigest;
  }

  /** Only the platform Flue class has this RPC. A locator cannot choose a model,
   * owner, URL or new run. One immutable turn gets one slot, not one per retry. */
  async streamAssessmentModel(assessmentId: string, context: TranscriptContext): Promise<Response> {
    const lease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
    const selection = lease?.configuredSelection;
    if (!lease || lease.hosting !== 'application' || !lease.application || !selection || lease.assessment?.id !== assessmentId
      || !Array.isArray(context.messages) || !context.messages.length) throw new Error('Model authority unavailable');
    const plan = await this.#readRuntimePlan();
    if (!plan || !isManagementReceipt(plan.receipt) || !assessmentId.startsWith(`${plan.activityId}.`)
      || !sameApplicationValue(plan.configuredSelection, selection)) throw new Error('Invalid model owner');
    const { generation, artifactDigest, inputDigest } = lease;
    const delivery = lease.application.delivery.token;
    const policy = plan.receipt.selection.operator.policy;
    const limit = inferenceRequestBytes(policy);
    const correlation: Correlation = assessmentScope(lease);
    const report = executionLoggingEnabled(plan.receipt) ? this.#observeSteps(generation, 'model', correlation) : undefined;
    let failedStep: EventObservation['step'];
    const observeStep: StepObserver = (step, outcome) => {
      if (outcome === 'failed' || step.name === 'network' && step.status !== undefined && step.status >= 300) failedStep ??= step;
      report?.(step, outcome);
    };
    let transcript: string;
    try { transcript = await measuredStep(observeStep, 'model-input', () => modelTranscript(context, policy, limit)); }
    catch (error) {
      await this.#assessmentFailure(lease, { generation, boundary: 'model', code: 'model-input-invalid', correlation, step: failedStep });
      throw error;
    }
    const replies = context.messages.filter(message => message.role === 'assistant');
    const turn = replies.length;
    const model = { assessmentId, delivery, profileDigest: selection.profileDigest, turn };
    const id = modelSlotId(assessmentId, turn);
    const digestTurn = (index: number, messages: string) =>
      hashDiagnostic(JSON.stringify([generation, artifactDigest, inputDigest, { ...model, turn: index }, messages]));
    const requestDigest = digestTurn(turn, transcript);
    Object.assign(correlation, { requestDigest, hostAttemptIndex: turn });
    // Compaction and message replacement are disabled. Rebind the complete prefix
    // (including the tool declarations), not just the preceding assistant content.
    const assistant = replies.at(-1);
    const priorDigest = assistant && digestTurn(turn - 1,
      JSON.stringify(context.messages.slice(0, context.messages.lastIndexOf(assistant))));
    const controller = new AbortController();
    const deadline = Math.min(plan.deadline, lease.expiresAt);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]);
    const live = async (tx: DurableObjectTransaction) => {
      const state = await tx.get<AdmissionState>('admission');
      const active = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (signal.aborted || !this.#leaseMatches(state, active, generation) || state?.intent.activityId !== plan.activityId
        || active?.hosting !== 'application' || active.status !== 'running' || active.application?.completed
        || active.application?.delivery.token !== delivery || active.assessment?.id !== assessmentId
        || active.inputDigest !== inputDigest || active.artifactDigest !== artifactDigest
        || !sameApplicationValue(state.configuredSelection, selection)
        || !sameApplicationValue(active.configuredSelection, selection)) return null;
      return active;
    };
    let sdkService: SdkServiceFailure | undefined;
    let authFailure: SafePiAuthFailure | undefined;
    const input: ModelInput = { generation, operationId: id, selection, signal, env: this.#appEnv, observeStep,
      plan: { ...plan, deadline }, observeFailure: value => { sdkService = value; },
      onAuthFailure: value => { authFailure = value; },
      current: () => this.ctx.storage.transaction(async tx => !!await live(tx)),
      exports: (this.ctx as unknown as { exports: ModelInput['exports'] }).exports };
    await this.#checkJournalAfterWake(generation).catch(async error => {
      await this.#assessmentFailure(lease, { generation, boundary: 'model', code: 'journal-read-denied', correlation });
      throw error;
    });
    const owner = await currentModel(input).catch(async error => {
      const settings = failedStep?.name.startsWith('settings-');
      await this.#assessmentFailure(lease, { generation, boundary: settings ? 'model' : 'admission',
        code: settings ? 'profile-unavailable' : 'authority-denied', correlation, step: failedStep });
      throw error;
    });
    const reservation = await this.ctx.storage.transaction(async tx => {
      const active = await live(tx);
      if (!active) throw new Error('Stale model request');
      // A longer transcript is not evidence that an interrupted request finished.
      // Pi owns continuation; only a committed tool call can precede another turn.
      if (assistant) {
        const previousId = modelSlotId(assessmentId, turn - 1);
        const journal = await loadDispatcherJournal(tx, generation);
        const previous = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, previousId));
        const response = await tx.get<DispatcherOperationRecord['response']>(`dispatcher:response:${previousId}`);
        if (previous?.generation !== generation || previous.requestDigest !== priorDigest || !sentModel(previous, selection)
          || !sameApplicationValue(previous.model, { ...model, turn: turn - 1 }) || !validResponse(previous, response)) {
          throw new Error('Unaccounted model continuation');
        }
        const prior = JSON.parse(response.body);
        if (prior?.type !== 'done' || prior.reason !== 'toolUse' || assistant.stopReason !== 'toolUse'
          || !assistant.content.some(part => part.type === 'toolCall') || !sameApplicationValue(prior.message?.content, assistant.content)) {
          throw new Error('Invalid model continuation');
        }
        const last = active.lastHandoff;
        const handoff = piToolHandoff(correlation, last, assistant.content.filter(part => part.type === 'toolCall'),
          context.messages.slice(context.messages.lastIndexOf(assistant) + 1));
        if (handoff && last) {
          if (handoff === 'tool-json-invalid' && !active.functionalFailure) {
            await tx.put(DISPATCHER_LEASE, { ...active, functionalFailure: { boundary: 'tool', code: handoff,
              generation, correlation: last.correlation, previousSuccess: last } });
          } else if (handoff === 'accepted') {
            await tx.put(DISPATCHER_LEASE, { ...active, lastHandoff: { ...last, boundary: 'tool' } });
          }
        }
      }
      return reserveDispatcherOperation(tx, active, plan.activityId, id, dispatcherOperationLimit(policy), { requestDigest, model });
    }).catch(async error => {
      await this.#assessmentFailure(lease, { generation, boundary: 'model', code: 'journal-read-denied', correlation });
      throw error;
    });
    if ('ordinal' in reservation) correlation.logicalOrdinal = reservation.ordinal;
    if (reservation.kind === 'completed') {
      await currentModel(input);
      this.#recordDiagnostic(generation, 'model', 'recovered', 'none', undefined, correlation);
      // Pi requires start before done. Recreate only the empty opening event,
      // not a second copy of the incremental stream or another generation.
      const { message } = JSON.parse(reservation.response.body);
      const start = { type: 'start', partial: { ...message, content: [], stopReason: 'pending' } };
      return new Response(`${JSON.stringify(start)}\n${reservation.response.body}\n`);
    }
    if (reservation.kind !== 'reserved') {
      if (reservation.kind !== 'pending') await this.#assessmentFailure(lease, { generation, boundary: 'model', correlation,
        code: reservation.kind === 'denied' ? 'capacity-exhausted' : 'journal-read-denied' });
      this.#recordDiagnostic(generation, 'model', 'suppressed', reservation.kind === 'denied' ? 'capacity-exhausted'
        : reservation.kind === 'unknown' ? 'effect-unknown' : 'none', undefined, correlation);
      throw new Error('Generation not available for execution');
    }
    // The only retained model result is the terminal Pi event, committed before
    // reporting success. Lost streams and interrupted sends stay fenced.
    this.#modelControllers.add(controller);
    const trace = this.#captureTrace({ activityId: plan.activityId, generation, loggingEnabled: executionLoggingEnabled(plan.receipt),
      operationOrdinal: reservation.ordinal, requestDigest }, plan);
    const secrets: (string | undefined)[] = [];
    const events = generateModel({ ...input, raw: trace, archive: () => this.#inferenceArchive(trace, plan) },
      context, limit, owner, async () => !!await this.dispatcherModelEgressCurrent(generation, selection.profileDigest, id, 'native'), secrets);
    this.#recordDiagnostic(generation, 'model', 'started', 'none', undefined, correlation);
    const finalize = (body?: string, cancelled = false) => this.ctx.storage.transaction(async tx => {
      const journal = await loadDispatcherJournal(tx, generation);
      const prior = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, id));
      if (prior?.phase !== 'reserved' || prior.generation !== generation || prior.requestDigest !== requestDigest) {
        throw new Error('Model reservation changed');
      }
      if (body !== undefined) {
        const active = await live(tx);
        if (!sentModel(prior, selection) || !active) throw new Error('Stale model response');
        await tx.put(DISPATCHER_LEASE, { ...active, lastHandoff: { boundary: 'inference-response', correlation } });
        await tx.put(`dispatcher:response:${id}`, { status: 200, contentType: 'application/json', body });
        await putDispatcherEntry(tx, journal, id, prior, { ...prior, phase: 'completed', responseDigest: hashDiagnostic(body) });
      } else {
        const attempted = prior.modelSend !== undefined;
        const code = cancelled ? 'cancelled' : attempted ? 'stream-failed' : 'provider-failed';
        const failure: DispatcherFunctionalFailure = { boundary: 'model', generation, code, correlation, step: failedStep, ...(sdkService ? { sdkService } : {}) };
        await putDispatcherEntry(tx, journal, id, prior, attempted ? { ...prior, phase: 'unknown' }
          : { ...prior, phase: 'completed', terminalOutcome: 'not-sent' });
        const active = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        if (active?.generation !== generation || active.assessment?.id !== assessmentId) return code;
        if (!active.functionalFailure) await tx.put(DISPATCHER_LEASE, { ...active, functionalFailure: { ...failure, previousSuccess: active.lastHandoff } });
        if (authFailure && selection.source === 'pi-native' && authFailure.provider === selection.provider
          && sameApplicationValue(active.configuredSelection, selection) && active.application?.delivery.token === delivery) {
          const state = await tx.get<AdmissionState>('admission');
          if (state && !state.authFailure && this.#leaseMatches(state, active, generation)) {
            await tx.put<AdmissionState>('admission', { ...state, authFailure, updatedAt: Date.now() });
          }
        }
        return code;
      }
    });
    return modelEventResponse(events, signal, async wire => {
      await currentModel(input);
      await finalize(wire);
      this.#modelControllers.delete(controller);
      this.#recordDiagnostic(generation, 'inference-response', 'committed', 'none', undefined, correlation);
    }, async cancelled => {
      this.#modelControllers.delete(controller);
      controller.abort();
      const code = await finalize(undefined, cancelled);
      if (authFailure) await this.publishBrowserSummary();
      this.#recordDiagnostic(generation, 'model', 'failed', code, undefined, correlation, 'host', undefined,
        sdkService ? { ...captureError(new Error('Model authentication unavailable')), sdkService } : undefined);
    }, secrets);
  }

  // A fresh worker may still have outstanding waitUntil work after its answer.
  // Revoke its capability on return; loss of this isolate also revokes every call.
  readonly #activeTools = new Map<string, ActiveTool>();

  /** REQ-OPERATOR-229: this RPC is reachable only from the platform agent. Reopen
   * authority and the pinned modules even on replay; no SDK state goes to the child. */
  async readAssessmentTool(binding: AssessmentBinding, name: string, args: { query?: string }, taskId: number,
    toolCallId?: string): Promise<string> {
    const { generation, activityId, assessmentId, inputDigest, artifactDigest } = binding;
    const lease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
    const declared = (lease?.assessment?.initialData as { tools: { name: string; input?: 'query' }[] } | undefined)
      ?.tools.find(tool => tool.name === name);
    const input = declared?.input === 'query' ? z.strictObject({ query: z.string().min(1) }) : z.strictObject({});
    if (!lease?.application || lease.hosting !== 'application' || lease.assessment?.id !== assessmentId
      || generation !== lease.generation || artifactDigest !== lease.artifactDigest || inputDigest !== lease.inputDigest
      || !assessmentId.startsWith(`${activityId}.`)
      || !declared || !input.safeParse(args).success
      || !Number.isSafeInteger(taskId) || taskId < 1) throw new Error('Assessment tool denied');
    const step: ScopedDispatcherStep = { scope: 'tool', activityId, generation, inputDigest, artifactDigest,
      delivery: lease.application.delivery.token, assessmentId, taskId,
      ...(toolCallId ? { toolCallDigest: toolCallDigest(toolCallId, name) } : {}), toolDigest: hashDiagnostic(JSON.stringify([name, args])) };
    const call = crypto.randomUUID();
    const grant: ActiveTool = { step };
    this.#activeTools.set(call, grant);
    const correlation = { ...assessmentScope(lease), taskId, toolCallDigest: step.toolCallDigest };
    let failure: ReasonCode = 'authority-denied';
    let childFailure: ChildFailure | undefined;
    this.#recordDiagnostic(generation, 'tool', 'started', 'none', undefined, correlation);
    try {
      const current = async () => {
        const plan = await this.#readRuntimePlan();
        if (!plan || !isManagementReceipt(plan.receipt)) throw new Error('Assessment authority unavailable');
        await authorizeDispatcherPlan(plan, this.#appEnv, 'fetch');
        const valid = await this.ctx.storage.transaction(async tx => this.#operationMatches(await tx.get<AdmissionState>('admission'),
          await tx.get<DispatcherLease>(DISPATCHER_LEASE), generation, { ...step, call }));
        if (!valid) throw new Error('Stale assessment');
        return { selection: plan.receipt.selection, plan };
      };
      const { selection, plan } = await current();
      const trace = this.#captureTrace({ activityId, generation, loggingEnabled: executionLoggingEnabled(plan.receipt) }, plan);
      trace.privateArchive?.('assessment-tool-request', { taskId, name, args });
      failure = 'artifact-unavailable';
      const bytes = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry').getManagementBundle(artifactDigest);
      if (!bytes || !this.#appEnv.LOADER) throw new Error('Assessment source unavailable');
      const bundle = await parseDispatcherApplication(bytes, artifactDigest, selection.release.sourceCommit);
      const { OperatorDispatcherCapability } = (this.ctx as unknown as { exports: Parameters<typeof createDispatcherOperation>[0]['exports'] }).exports;
      const capability = OperatorDispatcherCapability({ props: { activityId, generation, step: { ...step, call } } });
      failure = 'authority-denied';
      await current();
      failure = 'tool-failed';
      if (executionLoggingEnabled(plan.receipt)) grant.reads = { operations: [], omitted: 0 };
      const result = await this.#boundedDispatcher(lease, async () => {
        const started = Date.now();
        const response = await invokeDispatcherChild(this.#appEnv.LOADER!, bundle, capability,
          { kind: 'tool', name, args, context: lease.application!.context });
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          childFailure = childResponseFailure(response, started);
          throw new Error('Assessment read denied');
        }
        return readDispatcherBody(response, AbortSignal.timeout(Math.max(1, lease.expiresAt - Date.now())),
          sourceResponseBytes(selection.installation.policy));
      });
      failure = 'authority-denied';
      await current();
      failure = 'tool-json-invalid';
      trace.privateArchive?.('assessment-tool-response', { taskId, result });
      try {
        z.json().parse(JSON.parse(result));
      } catch {
        throw new Error('Invalid tool JSON');
      }
      this.#observeSteps(generation, 'tool', correlation)({ name: 'tool-json' }, 'completed');
      return result;
    } catch (error) {
      const boundary = failure === 'authority-denied' ? 'admission' : failure === 'artifact-unavailable' ? 'artifact' : 'tool';
      // The pinned client wraps a refused protected read in an empty 403. Only
      // this live call's parent observation can identify the originating refusal.
      if (childFailure?.status === 403 && grant.refusal) {
        await this.#assessmentFailure(lease, grant.refusal);
      } else {
        // Context, not causality: never put a preceding read's ordinal on a tool failure.
        const transportStatus = childFailure?.status;
        const metadata = captureError(error);
        const observation: EventObservation = { timestamp: Date.now(), owner: 'host', boundary, outcome: 'failed', code: failure,
          evidence: 'observed', origin: 'catching', source: hostSource(boundary), correlation,
          ...(childFailure ? { childFailure, error: { ...metadata, transportStatus } } : { error: metadata }) };
        const reads = grant.reads?.operations.map(row => ({ ...row }));
        const omitted = grant.reads?.omitted;
        await this.#assessmentFailure(lease, { boundary, code: failure, generation, correlation, transportStatus, childFailure,
          ...(grant.confirmed ? { previousSuccess: { boundary: 'effect', correlation: grant.confirmed, replayed: grant.replayed } } : {}) });
        this.#retainDiagnostic(generation, observation, reads, undefined, omitted);
      }
      throw error;
    } finally { this.#activeTools.delete(call); }
  }

  #operationMatches(record: AdmissionState | undefined, lease: DispatcherLease | undefined, generation: number,
    step: ScopedDispatcherStep | undefined, action: Parameters<typeof authorizeDispatcherStep>[2] = 'read') {
    if (!record || !lease || !this.#leaseMatches(record, lease, generation)) return false;
    if (lease.hosting !== 'application') return false;
    const application = lease.application;
    if (!application || !step || application.completed || lease.status !== 'running') return false;
    const active = { activityId: record.intent.activityId, generation, artifactDigest: lease.artifactDigest,
      inputDigest: lease.inputDigest, delivery: application.delivery.token };
    if (step.scope === 'tool') {
      const grant = step.call && this.#activeTools.get(step.call);
      if (!grant || !lease.assessment || grant.step.scope !== 'tool'
        || grant.step.assessmentId !== lease.assessment.id) return false;
      return authorizeDispatcherStep(step, { ...grant.step, ...active }, action);
    }
    if (action === 'write' && application.settlement?.status !== 'answered') return false;
    return !lease.assessment && !!step.call && step.call === lease.applicationCall
      && authorizeDispatcherStep(step, { ...active, scope: 'application' }, action);
  }

  /** Called by the parent GitHub interceptor before each token exchange and again
   * before the repository request. Renewal can outlive a session or delivery. */
  async dispatcherSourceCurrent(generation: number, operationId: string, method: string, url: string, bucket: string): Promise<boolean> {
    try {
      const plan = await this.#readRuntimePlan();
      if (!plan) return false;
      const { authority, sourceLimits } = await authorizeDispatcherPlan(plan, this.#appEnv, 'fetch');
      if (sourceLimits && (!sourceLimits.githubRead || method !== 'GET' && !sourceLimits.githubWrite)) return false;
      if (await resolveBucketName(this.#appEnv, authority.human.email) !== bucket) return false;
      return await this.ctx.storage.transaction(async tx => {
        const record = await tx.get<AdmissionState>('admission');
        const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        if (!this.#leaseMatches(record, lease, generation)) return false;
        const journal = await tx.get<DispatcherJournal>(DISPATCHER_JOURNAL);
        if (journal?.generation !== generation) return false;
        const entry = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, operationId));
        return entry?.generation === generation && entry.phase === 'reserved' && entry.request?.method === method
          && new URL(entry.request.url).href === url
          && this.#operationMatches(record, lease, generation, entry.step, method === 'GET' ? 'read' : 'write');
      });
    } catch { return false; }
  }

  async dispatcherOperation(generation: number, request: Request, step?: ScopedDispatcherStep): Promise<Response> {
    if (!step || request.headers.has('x-codeflare-dispatcher-delivery') || request.headers.has('authorization')
      || request.headers.has('x-codeflare-operator-installation')) return dispatcherRefusal('execution-inactive');
    const diagnosticState = await this.ctx.storage.get<AdmissionState>('admission').catch(() => undefined);
    const loggingEnabled = executionLoggingEnabled(diagnosticState?.receipt);
    const trace: InferenceDiagnosticContext | undefined = diagnosticState
      ? this.#captureTrace({ activityId: diagnosticState.intent.activityId, generation, loggingEnabled }, diagnosticState) : undefined;
    const began = performance.now();
    const deliveryToken = step.delivery;
    const grant = step.scope === 'tool' && step.call ? this.#activeTools.get(step.call) : undefined;
    let action: Parameters<typeof authorizeDispatcherStep>[2] = 'read';
    const matches = (record?: AdmissionState, lease?: DispatcherLease) =>
      this.#operationMatches(record, lease, generation, step, action);
    const current = async () => {
      if (request.signal.aborted) return false;
      return this.ctx.storage.transaction(async tx => matches(await tx.get<AdmissionState>('admission'),
        await tx.get<DispatcherLease>(DISPATCHER_LEASE)));
    };
    const denied = (reason: DispatcherRefusalReason = 'execution-inactive') => {
      inferenceDiagnostic(trace, { stage: 'authority', outcome: 'denied' });
      return dispatcherRefusal(reason);
    };
    const deadline = (lease?: DispatcherLease) => !lease ? 'unavailable'
      : lease.expiresAt <= Date.now() ? 'expired' : 'current';
    const rejected = (stage: 'reservation' | 'effect' | 'authority' | 'upstream' | 'forwarded-upstream' | 'commit',
      resource: 'unparsed' | 'inference' | 'pull-request' | 'files' | 'checks' | 'release-notes' | 'upstream-guide' | 'changed-compose' | 'open-pull-requests' | 'comment' | 'merge' | 'source',
      lease: DispatcherLease | undefined, status: number, upstreamStatus?: number) => {
      try {
        if (loggingEnabled) dispatcherLog.warn('Dispatcher operation rejected', { stage, resource, deadline: deadline(lease), status,
          ...(upstreamStatus === undefined ? {} : { upstreamStatus }) });
      } catch { /* A warning cannot convert a committed refusal into an uncertain effect. */ }
    };
    if (!await current()) {
      this.#recordDiagnostic(generation, 'admission', 'failed', 'authority-denied');
      rejected('authority', 'unparsed', await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE).catch(() => undefined), 403);
      return denied();
    }
    let operation: Awaited<ReturnType<typeof parseDispatcherOperation>>;
    let perform: () => Promise<Response>;
    const source: { failure?: SourceFailure } = {};
    let portal: Awaited<ReturnType<typeof prepareDispatcherPortal>> | undefined;
    let storage: Awaited<ReturnType<typeof prepareDispatcherStorage>> | undefined;
    let sourceBytes = DEFAULT_SOURCE_RESPONSE_BYTES;
    let operationLimit = DEFAULT_DISPATCHER_OPERATION_LIMIT;
    let lease: DispatcherLease | undefined;
    let preparationStep: 'parse' | 'capability' = 'parse';
    let bodyOverflow: DispatcherBodyOverflowObservation | undefined;
    let preparationCorrelation: Correlation = {};
    const preparationUrl = new URL(request.url);
    const preparationRoute: DiagnosticPreparation['route'] = preparationUrl.origin !== 'https://operator.internal' ? 'unknown'
      : ['/v1/dispatcher/source', '/v1/dispatcher/mcp'].includes(preparationUrl.pathname) ? 'source'
          : preparationUrl.pathname === '/v1/dispatcher/github/read' ? 'github-read'
            : preparationUrl.pathname === '/v1/dispatcher/github/comment' ? 'github-comment'
              : preparationUrl.pathname === '/v1/dispatcher/github/merge' ? 'github-merge'
                : preparationUrl.pathname === '/v1/dispatcher/receipt' ? 'receipt'
                  : preparationUrl.pathname === '/v1/dispatcher/resolve' ? 'resolve' : 'unknown';
    try {
      lease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
      if (!lease) {
        rejected('authority', 'unparsed', undefined, 403);
        return denied();
      }
      if ((loggingEnabled || grant) && lease.generation === generation && deliveryToken === lease.application.delivery.token) {
        preparationCorrelation = { ...operationScope(lease), ...(step.scope === 'tool' ? { taskId: step.taskId, toolCallDigest: step.toolCallDigest } : {}) };
      }
      if (['/v1/dispatcher/state', '/v1/dispatcher/execution', '/v1/dispatcher/catalog-review'].includes(preparationUrl.pathname)) {
        if (preparationUrl.origin !== 'https://operator.internal' || preparationUrl.search || preparationUrl.hash
          || request.method !== 'POST' || step.scope !== 'application') return denied('policy-denied');
        return await this.#applicationState(generation, request, step, preparationUrl.pathname, trace);
      }
      const plan = await this.#readRuntimePlan();
      if (!plan || !matches(diagnosticState, lease)) return denied();
      plan.deadline = Math.min(plan.deadline, lease.expiresAt);
      const capacityPolicy = isManagementReceipt(plan.receipt) ? plan.receipt.selection.operator.policy : undefined;
      operationLimit = dispatcherOperationLimit(isManagementReceipt(plan.receipt) ? plan.receipt.selection.operator.policy : undefined);
      operation = await this.#boundedDispatcher(lease, () => parseDispatcherOperation(request, capacityPolicy,
        loggingEnabled ? value => { bodyOverflow = value; } : undefined));
      preparationStep = 'capability';
      if (step) {
        action = operation.path === '/v1/dispatcher/resolve' ? 'resolve'
          : operation.path === '/v1/dispatcher/storage' ? (operation.body as { operation: 'read' | 'write' }).operation
          : operation.path === '/v1/dispatcher/mcp' || operation.path === '/v1/dispatcher/source'
            && ((operation.body as { method?: string }).method ?? 'GET') !== 'GET' ? 'write' : 'read';
        if (!matches(diagnosticState, lease) || step.scope === 'tool' && operation.path !== '/v1/dispatcher/source') return denied('policy-denied');
        if (step.scope === 'tool') {
          operation.operationId = hashDiagnostic(JSON.stringify([step.assessmentId, step.taskId, operation.operationId]));
        }
      }
      if (operation.path === '/v1/dispatcher/publisher' && step?.scope !== 'application') return denied('policy-denied');
      if (trace) trace.requestDigest = hashDiagnostic(JSON.stringify({ path: operation.path, body: operation.body }));
      if ((operation.path === '/v1/dispatcher/source' || operation.path === '/v1/dispatcher/receipt') && isManagementReceipt(plan.receipt)) {
        sourceBytes = sourceResponseBytes(plan.receipt.selection.installation.policy);
      }
      if (operation.path === '/v1/dispatcher/receipt' || operation.path === '/v1/dispatcher/resolve') {
        const receiptAuthorized = async () => {
          const { authority, delegation } = await authorizeDispatcherPlan(plan, this.#appEnv, 'fetch');
          // The onboarding account and original session were just reverified by authorizeDispatcherPlan.
          return !!delegation || authority.sessionJwt !== undefined || operatorAccessSessionCurrent(authority.human, authority.accessJwt);
        };
        if (!await receiptAuthorized()) return denied('authority-unverified');
        const value = operation.body as { operationId: string; requestDigest?: string;
          sourceResponse?: { generation: number; requestDigest: string; responseDigest: string; url: string };
          readbacks?: Array<{ operationId: string; requestDigest: string; responseDigest: string }> };
        const receiptResult = await this.ctx.storage.transaction(async tx => {
          const record = await tx.get<AdmissionState>('admission');
          const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
          if (!record || !live || !matches(record, live)) return denied();
          const journal = await loadDispatcherJournal(tx, generation);
          const original = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, value.operationId));
          // A prior-receipt probe is normal before the first send. Keep the same
          // opaque wire refusal, but do not log an authority failure or reserve work.
          if (original === undefined && operation.path === '/v1/dispatcher/receipt' && !value.sourceResponse) {
            return dispatcherRefusal('receipt-unavailable');
          }
          if (!original?.request || original.generation !== generation || original.publisher
            || original.request.url.startsWith('https://operator.internal/')
            || original.step?.scope === 'tool' && (live.application.settlement?.status !== 'answered'
              || original.step.assessmentId !== live.receipt?.id || original.step.delivery !== live.receipt.requestId)
            || step && (!original.step || original.step.activityId !== step.activityId
              || original.step.artifactDigest !== step.artifactDigest || original.step.inputDigest !== step.inputDigest)) {
            return denied('receipt-unavailable');
          }
          if (operation.path.endsWith('/receipt')) {
            let sourceResponse: ReturnType<typeof parseRetainedDispatcherSource> | undefined;
            if (value.sourceResponse) {
              const proof = value.sourceResponse;
              if (proof.generation !== generation || original.phase !== 'completed' || original.request.method !== 'GET'
                || original.request.url !== proof.url || original.requestDigest !== proof.requestDigest
                || original.responseDigest !== proof.responseDigest) return denied('receipt-unavailable');
              const retained = await tx.get<NonNullable<DispatcherOperationRecord['response']>>(`dispatcher:response:${value.operationId}`);
              if (!retained || retained.status !== 200 || retained.contentType !== 'application/json'
                || typeof retained.body !== 'string' || new TextEncoder().encode(retained.body).byteLength > sourceBytes
                || await sha256(retained.body) !== proof.responseDigest) return denied('receipt-unavailable');
              try { sourceResponse = parseRetainedDispatcherSource(retained.body, proof.url, sourceBytes); }
              catch { return denied('receipt-unavailable'); }
            }
            const response = Response.json({ operationId: value.operationId,
              generation, requestDigest: original.requestDigest, ...original.request, phase: original.phase,
              operationCount: journal.count, operationLimit,
              ...(original.responseDigest ? { responseDigest: original.responseDigest } : {}),
              ...(sourceResponse === undefined ? {} : { sourceResponse }) });
            return sourceResponse === undefined ? response : {
              kind: 'source' as const, response, url: original.request.url, expiresAt: Math.min(live.expiresAt, record.intent.deadline),
            };
          }
          if (original.requestDigest !== value.requestDigest) return dispatcherRefusal('operation-conflict', 409, 'OPERATOR_OPERATION_CONFLICT');
          const readbacks = value.readbacks!;
          if (original.request.method === 'GET' || new Set(readbacks.map(item => item.operationId)).size !== readbacks.length) return denied('request-invalid');
          if (original.resolution) return JSON.stringify(original.resolution.readbacks) === JSON.stringify(readbacks)
            ? Response.json({ resolved: true, operationId: value.operationId, requestDigest: original.requestDigest })
            : dispatcherRefusal('operation-conflict', 409, 'OPERATOR_OPERATION_CONFLICT');
          if (original.phase !== 'unknown') return denied('receipt-unavailable');
          for (const reference of readbacks) {
            const readback = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, reference.operationId));
            if (!readback || readback.generation !== generation || readback.phase !== 'completed'
              || readback.request?.method !== 'GET' || original.ordinal === undefined || readback.ordinal === undefined
              || readback.ordinal <= original.ordinal || readback.requestDigest !== reference.requestDigest
              || readback.responseDigest !== reference.responseDigest) return dispatcherRefusal('effect-uncertain', 409, 'OPERATOR_OPERATION_UNKNOWN');
            const receipt = await tx.get<NonNullable<DispatcherOperationRecord['response']>>(`dispatcher:response:${reference.operationId}`);
            if (!receipt || receipt.status !== 200 || readback.publisher || await sha256(receipt.body) !== reference.responseDigest
              || step && !sameOperationStep(readback.step, step)) return dispatcherRefusal('effect-uncertain', 409, 'OPERATOR_OPERATION_UNKNOWN');
            const evidence = parseRetainedDispatcherSource(receipt.body, readback.request.url, sourceBytes);
            if (evidence.status < 200 || evidence.status >= 300) return dispatcherRefusal('effect-uncertain', 409, 'OPERATOR_OPERATION_UNKNOWN');
          }
          const resolved = { resolved: true, operationId: value.operationId, requestDigest: original.requestDigest };
          const response = { status: 200, contentType: 'application/json', body: JSON.stringify(resolved) };
          await tx.put(`dispatcher:response:${value.operationId}`, response);
          await putDispatcherEntry(tx, journal, value.operationId, original, { ...original,
            phase: 'completed', resolution: { readbacks }, responseDigest: await sha256(response.body) });
          const first = live.functionalFailure;
          if (first?.boundary === 'effect' && first.code === 'effect-unknown' && first.generation === generation
            && first.correlation.requestDigest === original.requestDigest && first.correlation.logicalOrdinal === original.ordinal) {
            await tx.put(DISPATCHER_LEASE, { ...live, functionalFailure: { ...first, disposition: 'recovered' } });
          }
          const binding = original.consumed ?? (original.step ? { deliveryDigest: hashDiagnostic(original.step.delivery) } : {});
          const recovered = { ...binding, logicalOrdinal: original.ordinal, requestDigest: original.requestDigest };
          return { kind: 'resolution' as const, recovered, response: Response.json(resolved) };
        });
        // Only the transaction that changed the original slot records recovery.
        if (!(receiptResult instanceof Response) && receiptResult.kind === 'resolution') {
          this.#recordDiagnostic(generation, 'effect', 'recovered', 'none', undefined, receiptResult.recovered);
          return await current() ? receiptResult.response : denied();
        }
        // Recheck the proven original destination outside the storage transaction.
        // Metadata and resolution acknowledgements do not release source bytes.
        if (!(receiptResult instanceof Response)) {
          const { sourceLimits } = await authorizeDispatcherPlan(plan, this.#appEnv, 'fetch');
          await authorizeDispatcherDestination(this.#appEnv, new URL(receiptResult.url), false, sourceLimits);
          if (!await receiptAuthorized()) return denied('authority-unverified');
        }
        // Retained bytes can outlive the deadline while storage or digest verification awaits.
        if (!await current()) return denied();
        if (receiptResult instanceof Response) return receiptResult;
        return Date.now() < receiptResult.expiresAt ? receiptResult.response : denied();
      }
      const phaseLease = await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE);
      if (!matches(diagnosticState, phaseLease)) return denied();
      if (operation.path === '/v1/dispatcher/storage') {
        if (diagnosticState?.ownerKey !== await operatorOwnerKey(plan.executionContext.owner)) return denied('authority-unverified');
        storage = await prepareDispatcherStorage(plan, this.#appEnv, operation, current);
        sourceBytes = dispatcherCapacities(capacityPolicy).dispatcherRequestBytes;
        perform = storage.perform;
      } else if (operation.path === '/v1/dispatcher/mcp') {
        portal = await prepareDispatcherPortal(plan, this.#appEnv, operation, current);
        sourceBytes = dispatcherCapacities(capacityPolicy).dispatcherRequestBytes;
        perform = portal.perform;
      } else {
        perform = await createDispatcherOperation({ plan, generation, env: this.#appEnv, operation, diagnosticContext: trace,
          current, sourceFailure: failure => {
            source.failure = { ...failure, operationId: `o-${generation}-${hashDiagnostic(operation.operationId)}` };
          },
          exports: (this.ctx as unknown as { exports: Parameters<typeof createDispatcherOperation>[0]['exports'] }).exports });
      }
    } catch (error) {
      emitRaw(trace, 'operation-preparation-failure', () => error);
      const refusalReason = preparationStep === 'parse' || error instanceof z.ZodError || error instanceof SyntaxError
        ? 'request-invalid' : error instanceof DispatcherRefusal ? error.reason : 'authority-unverified';
      try {
        const failureClass = preparationStep === 'capability' ? 'authority-denied' : bodyOverflow ? 'body-limit'
          : error instanceof SyntaxError ? 'invalid-json' : error instanceof z.ZodError ? 'invalid-wire' : 'request-denied';
        const refusal = dispatcherRefusalBody(refusalReason);
        const metadata: ErrorMetadata = { ...captureError(error), transportStatus: 403,
          transportReason: refusal.reason, transportDisposition: refusal.disposition };
        const boundary = preparationStep === 'parse' ? 'tool' : 'admission';
        const code = preparationStep === 'parse' ? 'tool-failed' : error instanceof DispatcherAuthorityUnavailable ? 'platform-evidence-required' : 'authority-denied';
        const correlation = { ...preparationCorrelation, ...(trace?.requestDigest ? { requestDigest: trace.requestDigest } : {}) };
        if (grant) grant.refusal = { generation, boundary, code, correlation, transportStatus: 403,
          transportReason: refusal.reason, transportDisposition: refusal.disposition };
        this.#recordDiagnostic(generation, boundary, 'failed', code, undefined, correlation,
          'host', undefined, metadata, undefined, bodyOverflow ? 'originating' : 'catching',
          loggingEnabled ? { step: preparationStep, failureClass, route: preparationRoute, ...bodyOverflow } : undefined);
        // Fixed diagnostic wire only; no diagnostic I/O is awaited before returning the original refusal.
        if (loggingEnabled && diagnosticState) dispatcherLog.warn('Dispatcher operation rejected', {
          stage: 'preparation', preparationStep, failureClass, activityId: diagnosticState.intent.activityId,
          generation, resource: 'unparsed', deadline: deadline(lease), status: 403,
          ...(preparationStep === 'parse' && error instanceof z.ZodError ? dispatcherWireRules(error) : {}) });
      } catch { /* Observability cannot replace the original denial. */ }
      return denied(refusalReason);
    }
    const resource = 'source';
    const requestDigest = trace?.requestDigest ?? await sha256(JSON.stringify({ path: operation.path, body: operation.body }));
    inferenceDiagnostic(trace, { stage: 'operation-prepared', outcome: 'completed', resource }, () => operation);
    // A client wraps these journal refusals as 403. Preserve the actual parent
    // response on this call, without assigning a conflicting slot's ordinal.
    const journalRefusal = (reason: 'operation-conflict' | 'receipt-unavailable') => {
      if (!grant || step.scope !== 'tool') return;
      const refusal = dispatcherRefusalBody(reason);
      const transport = { transportStatus: 409, transportReason: refusal.reason, transportDisposition: refusal.disposition };
      const correlation = { ...preparationCorrelation, requestDigest };
      const code = reason === 'operation-conflict' ? 'tool-failed' : 'journal-read-denied';
      grant.refusal = { generation, boundary: 'effect', code, correlation, ...transport };
      if (reason === 'receipt-unavailable' && grant.reads) grant.reads.omitted = null;
      this.#retainDiagnostic(generation, { timestamp: Date.now(), owner: 'host', boundary: 'effect', outcome: 'failed',
        code, evidence: 'observed', origin: 'originating', source: hostSource('effect'), correlation,
        error: { kind: 'other', messageDigest: null, stackDigest: null, causes: [], loss: [], fingerprintScope: 'unavailable',
          publicCode: null, ...transport } }, grant.reads?.operations.map(row => ({ ...row })), undefined, grant.reads?.omitted);
    };
    const missingJournal = async () => {
      journalRefusal('receipt-unavailable');
      if (grant?.refusal && lease) await this.#assessmentFailure(lease, grant.refusal);
      return dispatcherRefusal('receipt-unavailable', 409, 'OPERATOR_OPERATION_UNKNOWN');
    };
    try { await this.#checkJournalAfterWake(generation); } catch { return missingJournal(); }
    // A changed portal connection may not recover a prior connection's result. The
    // synthetic journal URL also excludes portal effects from HTTP readback resolution.
    const portalTarget = portal && `https://operator.internal/mcp/${hashDiagnostic(portal.identity)}`;
    const reserved = await this.ctx.storage.transaction(async tx => {
      const record = await tx.get<AdmissionState>('admission');
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (!matches(record, lease)) return { kind: 'denied', reason: 'lease-mismatch',
        activityId: record?.intent.activityId, lease } as const;
      return reserveDispatcherOperation(tx, lease!, record!.intent.activityId, operation.operationId, operationLimit, {
        ...(step.scope === 'application' && lease!.application.settlement && lease!.receipt ? { consumed: operationScope(lease!) } : {}),
        requestDigest, step,
        ...(storage ? { request: storage.request }
          : portalTarget ? { request: { method: 'POST' as const, url: portalTarget } }
          : operation.path === '/v1/dispatcher/publisher'
          ? { publisher: true as const, request: { method: 'GET' as const, url: `${dispatcherGithubApiOrigin(this.#appEnv)}/user` } }
          : operation.path === '/v1/dispatcher/source'
          ? { request: { method: (operation.body as { method?: 'GET' | 'POST' | 'PUT' }).method ?? 'GET',
            url: (operation.body as { url: string }).url } } : {}) });
    }).catch(() => null);
    if (!reserved) return missingJournal();
    if (reserved.kind === 'denied') {
      const code = reserved.reason === 'operation-limit' ? 'capacity-exhausted' : 'authority-denied';
      const refusal = dispatcherRefusalBody(reserved.reason === 'operation-limit' ? 'operation-limit' : 'execution-inactive');
      const correlation = { ...preparationCorrelation, requestDigest };
      const transport = { transportStatus: 403, transportReason: refusal.reason, transportDisposition: refusal.disposition };
      if (grant) grant.refusal = { generation, boundary: 'admission', code, correlation, ...transport };
      this.#recordDiagnostic(generation, 'admission', 'failed', code, undefined, correlation, 'host', undefined,
        { kind: 'other', messageDigest: null, stackDigest: null, causes: [], loss: [], fingerprintScope: 'unavailable',
          publicCode: null, ...transport }, undefined, 'originating');
      inferenceDiagnostic(trace, { stage: 'journal', outcome: 'denied', resource, operationLimit, ...('operationCount' in reserved ? { operationCount: reserved.operationCount } : {}) });
      try {
        if (loggingEnabled) dispatcherLog.warn('Dispatcher operation rejected', { stage: 'reservation', reason: reserved.reason,
          ...(reserved.activityId === undefined ? {} : { activityId: reserved.activityId }), generation,
          resource, deadline: deadline(reserved.lease), status: 403,
          ...(reserved.reason === 'operation-limit' ? { operationCount: reserved.operationCount, operationLimit } : {}) });
      } catch { /* Observability cannot replace the original denial. */ }
      return denied(refusal.reason);
    }
    if ('ordinal' in reserved && trace) trace.operationOrdinal = reserved.ordinal;
    const operationCorrelation: Correlation = { ...operationScope(lease), ...(step.scope === 'tool' ? { taskId: step.taskId, toolCallDigest: step.toolCallDigest } : {}), requestDigest, ...('ordinal' in reserved && reserved.ordinal !== undefined
      ? { logicalOrdinal: reserved.ordinal } : {}) };
    // A held replay or blocked sibling is not a new effect. A cached 422
    // confirms the journal hit, never a successful remote handoff.
    this.#recordDiagnostic(generation, 'effect', reserved.kind === 'reserved' ? 'started'
      : reserved.kind === 'completed' && reserved.response.status === 200 ? 'completed' : 'suppressed',
      'none', undefined, operationCorrelation);
    inferenceDiagnostic(trace, { stage: 'journal', outcome: reserved.kind === 'completed' ? 'cached' : reserved.kind,
      resource, operationLimit, ...('operationCount' in reserved ? { operationCount: reserved.operationCount } : {}),
      ...(reserved.kind === 'completed' ? { ...inferenceResponseObservation(reserved.response), responseDigest: reserved.responseDigest } : {}) });
    if (reserved.kind === 'conflict') {
      journalRefusal('operation-conflict');
      rejected('reservation', resource, lease, 409);
      return dispatcherRefusal('operation-conflict', 409, 'OPERATOR_OPERATION_CONFLICT');
    }
    let read: ToolReads['operations'][number] | undefined;
    if (grant?.reads && step.scope === 'tool' && (reserved.kind === 'reserved' || reserved.kind === 'completed')) {
      try { read = observeToolRead(grant.reads, operation.operationId, reserved.kind === 'completed'); }
      catch { grant.reads.omitted = null; } // Optional correlation cannot turn a reservation into a lost send.
    }
    const response = (value: NonNullable<DispatcherOperationRecord['response']>) => {
      if (read) read.status = 'completed';
      if (grant && step.scope === 'tool' && value.status === 200) {
        grant.refusal = undefined;
        grant.replayed = reserved.kind === 'completed';
        grant.confirmed = { ...operationCorrelation, taskId: step.taskId, rootDigest: hashDiagnostic(step.assessmentId),
          deliveryDigest: hashDiagnostic(step.delivery), responseDigest: hashDiagnostic(value.body) };
      }
      return new Response(value.body, { status: value.status, headers: { 'content-type': value.contentType, 'cache-control': 'no-store' } });
    };
    if (reserved.kind === 'completed') {
      const plan = await this.#readRuntimePlan();
      if (!plan) return denied();
      try {
        if (storage) await storage.recheck();
        else if (portal) await portal.recheck();
        else await authorizeDispatcherPlan(plan, this.#appEnv, 'fetch');
      } catch { return denied('authority-unverified'); }
      if (!await current()) return denied();
      if (grant && reserved.response.status === 422 && reserved.cause) {
        grant.refusal = { generation, boundary: 'effect', code: 'tool-failed', correlation: operationCorrelation, cause: reserved.cause };
      }
      return response(reserved.response);
    }
    const genericMutation = action === 'write';
    if (reserved.kind === 'pending' || reserved.kind === 'unknown') {
      if (step.scope === 'tool') return missingJournal();
      return dispatcherRefusal(genericMutation ? 'effect-uncertain' : 'receipt-unavailable', 409, 'OPERATOR_OPERATION_UNKNOWN');
    }
    let stage: 'reservation' | 'effect' | 'authority' | 'upstream' | 'commit' = 'reservation';
    let upstreamStatus: number | undefined;
    let bodyReading = false;
    try {
      // Recheck after asynchronous capability construction/reservation, before external I/O.
      stage = 'authority';
      if (!await current()) throw new Error('Stale protected operation');
      stage = 'effect';
      const result = await this.#boundedDispatcher(reserved.lease, async () => {
        inferenceDiagnostic(trace, { stage: 'upstream', outcome: 'started', resource });
        const upstream = await perform();
        const incomplete = upstream.status >= 500 || upstream.status < 200 || (upstream.status >= 300 && upstream.status < 400);
        inferenceDiagnostic(trace, { stage: 'upstream', outcome: incomplete || source.failure ? 'failed' : 'completed',
          resource, status: upstream.status, elapsedMs: performance.now() - began });
        if (incomplete) {
          upstreamStatus = upstream.status;
          stage = 'upstream';
          throw new Error('Protected operation did not complete');
        }
        bodyReading = true;
        return { status: upstream.status, contentType: upstream.headers.get('content-type') ?? 'application/json',
          body: await readDispatcherBody(upstream, request.signal, sourceBytes) };
      });
      if (storage) await storage.recheck();
      emitRaw(trace, 'operation-response', () => result);
      const sourceFailure = source.failure;
      stage = 'commit';
      let committedResponseDigest: string | undefined;
      let uncertain = false;
      const committedResult = await this.ctx.storage.transaction(async tx => {
        const record = await tx.get<AdmissionState>('admission');
        const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        const journal = await loadDispatcherJournal(tx, generation);
        const prior = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, operation.operationId));
        if (!matches(record, lease) || prior?.generation !== generation || prior.requestDigest !== requestDigest
          || !sameOperationStep(prior.step, step)) throw new Error('Stale protected result');
        if (prior.phase === 'completed') {
          const cached = await tx.get<NonNullable<DispatcherOperationRecord['response']>>(`dispatcher:response:${operation.operationId}`);
          if (!cached) throw new Error('Protected receipt unavailable');
          committedResponseDigest = prior.responseDigest;
          return cached;
        }
        if (prior.phase !== 'reserved') {
          throw new Error('Unresolved protected result');
        }
        await tx.put(`dispatcher:response:${operation.operationId}`, result);
        committedResponseDigest = await sha256(result.body);
        const sourceStatus = genericMutation ? JSON.parse(result.body).status : undefined;
        const effectUnknown = sourceStatus === 408 || typeof sourceStatus === 'number' && sourceStatus >= 500;
        uncertain = effectUnknown;
        if (lease) {
          const correlation = { ...operationCorrelation, responseDigest: committedResponseDigest };
          if (!effectUnknown && !sourceFailure) await tx.put(DISPATCHER_LEASE, { ...lease, lastHandoff: { boundary: 'effect', correlation } });
          else if (!lease.functionalFailure) await tx.put(DISPATCHER_LEASE, { ...lease, functionalFailure: {
            generation, boundary: 'effect', previousSuccess: lease.lastHandoff,
            ...(sourceFailure ? { code: 'tool-failed', cause: sourceFailure, correlation: operationCorrelation }
              : { code: 'effect-unknown', correlation }) } });
        }
        await putDispatcherEntry(tx, journal, operation.operationId, prior,
          { ...prior, phase: effectUnknown ? 'unknown' : 'completed', responseDigest: committedResponseDigest,
            ...(sourceFailure ? { cause: sourceFailure } : {}) });
        return result;
      });
      if (sourceFailure) {
        if (grant) grant.refusal = { generation, boundary: 'effect', code: 'tool-failed', correlation: operationCorrelation, cause: sourceFailure };
        this.#retainDiagnostic(generation, { timestamp: sourceFailure.timestamp, owner: 'host', boundary: 'effect',
          outcome: 'failed', code: 'tool-failed', evidence: 'observed', origin: 'originating', source: hostSource('effect'),
          correlation: operationCorrelation, cause: sourceFailure },
          [{ operationDigest: hashDiagnostic(operation.operationId), effect: 'read', status: 'completed' }], undefined, 0);
      } else {
        this.#recordDiagnostic(generation, 'effect', uncertain ? 'unknown' : 'committed', uncertain ? 'effect-unknown' : 'none', undefined,
          { ...operationCorrelation, ...(committedResponseDigest ? { responseDigest: committedResponseDigest } : {}) });
      }
      inferenceDiagnostic(trace, { stage: 'response-commit', outcome: 'completed', resource, status: committedResult.status, ...inferenceResponseObservation(committedResult), responseDigest: committedResponseDigest, elapsedMs: performance.now() - began }, () => committedResult);
      if (committedResult.status >= 400) rejected('forwarded-upstream', resource, lease, committedResult.status);
      if (storage) await storage.recheck();
      return response(committedResult);
    } catch (error) {
      emitRaw(trace, 'operation-failure', () => error);
      let reason: DispatcherRefusalReason = genericMutation ? 'effect-uncertain'
        : stage === 'authority' ? 'execution-inactive' : 'operation-failed';
      try {
        if (!genericMutation && error instanceof DispatcherRefusal) {
          const value = Object.getOwnPropertyDescriptor(error, 'reason')?.value;
          if (dispatcherRefusalReasons.includes(value)) reason = value;
        }
      } catch { /* A hostile throw must not prevent the original unknown-effect fence. */ }
      const refusal = dispatcherRefusalBody(reason);
      const transport = { transportStatus: 409, transportReason: refusal.reason, transportDisposition: refusal.disposition };
      if (grant) grant.refusal = { generation, boundary: 'effect', code: 'effect-unknown', correlation: operationCorrelation, ...transport };
      this.#recordDiagnostic(generation, 'effect', 'failed', 'effect-unknown', undefined, operationCorrelation, 'host', undefined,
        { ...captureError(error), ...transport },
        [{ operationDigest: hashDiagnostic(operation.operationId), effect: genericMutation ? 'write' : 'read', status: 'unknown' }]);
      await this.ctx.storage.transaction(async tx => {
        const live = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
        if (live?.generation !== generation) return;
        const journal = await loadDispatcherJournal(tx, generation);
        const prior = await tx.get<DispatcherOperationRecord>(dispatcherEntryKey(journal, operation.operationId));
        if (prior?.generation === generation && prior.requestDigest === requestDigest && prior.phase === 'reserved'
          && sameOperationStep(prior.step, step)) {
          await putDispatcherEntry(tx, journal, operation.operationId, prior, { ...prior, phase: 'unknown' });
          if (!live.functionalFailure) await tx.put(DISPATCHER_LEASE, { ...live, functionalFailure: {
            generation, boundary: 'effect', code: 'effect-unknown', correlation: operationCorrelation, previousSuccess: live.lastHandoff, ...transport } });
        }
      });
      inferenceDiagnostic(trace, { stage: 'response-commit', outcome: 'unknown', resource, failureClass: stage === 'authority' ? 'authority' : stage === 'commit' ? 'commit' : upstreamStatus !== undefined ? 'upstream-status' : bodyReading && error instanceof Error && error.message === 'Dispatcher body exceeds limit' ? 'body-limit' : bodyReading ? 'body-read' : 'unknown', elapsedMs: performance.now() - began });
      rejected(stage, resource, lease, 409, upstreamStatus);
      return dispatcherRefusal(reason, 409, 'OPERATOR_OPERATION_UNKNOWN');
    }
  }

  /** Read only the parent's local lifecycle evidence, never the child result or optional recorder. */
  async #browserCleanup(state: AdmissionState, lease: DispatcherLease | undefined,
    storage: Pick<DurableObjectTransaction, 'get'>): Promise<Pick<OperatorBrowserSummary, 'cleanupStatus' | 'cleanupEvidence'>> {
    if (neverStartedDispatcherCancellation(state, lease)) return { cleanupStatus: 'stopped', cleanupEvidence: 'not-started' };
    if (lease?.aborted === true) return { cleanupStatus: 'stopped', cleanupEvidence: 'assessment-aborted' };
    const { drive, receipt, executionContext: context, intent } = state;
    const terminal = drive?.status === 'completed' || drive?.status === 'failed';
    const fallback = { cleanupStatus: drive?.status === 'cancel-requested' ? 'stopping' : terminal ? 'unknown' : 'pending' } as const;
    if (!drive || !receipt || !isManagementReceipt(receipt)) return fallback;
    const { operator, release } = receipt.selection;
    if (operator.profile === 'dispatcher' && terminal && lease?.hosting === 'application' && lease.application?.version === 1
      && lease.status === 'settled' && lease.generation === drive.generation && lease.inputDigest === receipt.intentDigest
      && lease.artifactDigest === release.bundleDigest) {
      return { cleanupStatus: 'unknown', cleanupEvidence: 'shared-flue-no-release-ack' };
    }
    if (operator.profile !== 'conductor' || lease || !context || context.activityId !== intent.activityId
      || context.operatorId !== intent.operatorId || operator.operatorId !== intent.operatorId) return fallback;
    try {
      const session = await storage.get<OwnedOperatorSessionState>('ownedSession');
      if (session?.schemaVersion !== 1 || session.activityId !== intent.activityId
        || !syncIdentity.safeParse(session.requestId).success || !syncDigest.safeParse(session.requestDigest).success) return fallback;
      const profile = parseOperatorContainerProfile(session.profile);
      if (profile.activityId !== session.activityId || profile.operatorId !== intent.operatorId
        || profile.sessionId !== session.sessionId || profile.ownerBucket !== session.ownerBucket
        || profile.policyDigest !== context.policyDigest || profile.deadline !== intent.deadline
        || profile.human.subject !== context.owner.subject || profile.human.email !== context.owner.email.toLowerCase()
        || profile.human.issuer !== new URL(context.owner.issuer).href
        || !sameApplicationValue([...profile.human.audiences].sort(), [...context.owner.audiences].sort())) return fallback;
      if (session.status === 'stopped') return { cleanupStatus: 'stopped', cleanupEvidence: 'owned-session-stopped' };
      if (session.status === 'stopping' || session.status === 'unknown') return { cleanupStatus: session.status };
    } catch { /* Missing or malformed ownership cannot certify a stop. */ }
    return fallback;
  }

  private async browserSummary(state: AdmissionState, lease?: DispatcherLease,
    storage: Pick<DurableObjectTransaction, 'get'> = this.ctx.storage): Promise<OperatorBrowserSummary> {
    const executionStatus = state.drive?.status ?? 'queued';
    const terminal = executionStatus === 'completed' || executionStatus === 'failed';
    const safeText = (value: unknown, max = 128): string | null =>
      typeof value === 'string' && value.length <= max && /^[\p{L}\p{N} ._/#-]+$/u.test(value) ? value : null;
    let name: string | null = null;
    let version: string | null = null;
    let repository: string | null = null;
    let context: string | null = null;
    try {
      const manifest = state.receipt && (isManagementReceipt(state.receipt)
        ? state.receipt.selection.manifestJson : state.receipt.manifestJson);
      if (manifest) {
        const metadata = JSON.parse(manifest) as { name?: unknown; version?: unknown };
        name = safeText(metadata.name);
        version = typeof metadata.version === 'string' && metadata.version.length <= 128
          && /^[A-Za-z0-9._/+ -]+$/.test(metadata.version) ? metadata.version : null;
      }
    } catch { /* no verified display name */ }
    if (state.receipt && isManagementReceipt(state.receipt)) {
      name ??= safeText(state.receipt.selection.operator.name);
    }
    try {
      const input = lease?.application ? null : JSON.parse(state.invocationJson ?? 'null') as unknown;
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        const value = input as Record<string, unknown>;
        const reviewInput = value.input && typeof value.input === 'object' && !Array.isArray(value.input)
          ? (value.input as Record<string, unknown>).context : null;
        const reviewContext = reviewInput && typeof reviewInput === 'object' && !Array.isArray(reviewInput)
          ? reviewInput as Record<string, unknown> : null;
        const source = value.source && typeof value.source === 'object' && !Array.isArray(value.source)
          ? value.source as Record<string, unknown> : null;
        const review = state.boundary && reviewContext?.pullRequest === state.boundary.pullRequest
          && reviewContext?.repositoryId === state.boundary.repositoryId;
        repository = safeText(review && source?.kind === 'session' ? source.reference : value.repository, 256);
        if (repository && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
          const pr = review ? state.boundary!.pullRequest : value.pullRequest;
          const suffix = typeof pr === 'number' && Number.isSafeInteger(pr) && pr > 0 ? ` · PR #${pr}` : '';
          context = repository.length + suffix.length <= 256 ? repository + suffix
            : `${repository.slice(0, 255 - suffix.length)}…${suffix}`;
        } else if (review) context = `PR #${state.boundary!.pullRequest}`;
      }
    } catch { /* no safe context */ }
    const checkpoint = state.drive?.checkpoint;
    const progress = lease?.application ? (executionStatus === 'running' ? `Delivery ${lease.application.delivery.ordinal}` : null)
      : checkpoint && typeof checkpoint === 'object' && !Array.isArray(checkpoint)
      ? safeText((checkpoint as Record<string, unknown>).stage) : null;
    // Application results stay opaque: only validated optional display metadata enters the owner index.
    let resultSummary: OperatorBrowserSummary['resultSummary'];
    const result = state.drive?.result;
    if (lease?.application && executionStatus === 'completed' && result && typeof result === 'object' && !Array.isArray(result)) {
      resultSummary = parseOperatorResultSummary((result as Record<string, unknown>).resultSummary);
    }
    return { activityId: state.intent.activityId, operatorId: state.intent.operatorId,
      ...(name ? { operatorName: name } : {}), ...(version ? { version } : {}), ...(resultSummary ? { resultSummary } : {}),
      ...(context ? { context } : {}), ...(progress ? { progress } : {}), executionStatus,
      ...(state.inferenceSelection ? { inferenceSelection: { ...state.inferenceSelection,
        ...(state.receipt && isManagementReceipt(state.receipt) ? { reasoningSource:
          state.receipt.selection.installation.piReasoningOverride === undefined
            ? 'inherited' as const : 'installation' as const } : {}) } } : {}),
      ...(state.configuredSelection ? { inferenceSelection: state.configuredSelection.source === 'managed'
        ? { source: 'managed' as const, routeId: state.configuredSelection.routeId, reasoningLevel: state.configuredSelection.reasoningLevel }
        : { ...state.configuredSelection, reasoningSource: 'inherited' as const } } : {}),
      ...(state.authFailure ? { authFailure: state.authFailure } : {}),
      ...await this.#browserCleanup(state, lease, storage),
      collectionStatus: state.browserCollectionConsumed ? 'consumed' : terminal ? 'ready' : 'unavailable',
      attention: lease?.application?.attention === true || executionStatus === 'failed' || executionStatus === 'unknown' || (terminal && !state.browserCollectionConsumed),
      sessionId: null, source: null, updatedAt: state.updatedAt ?? Date.now() };
  }

  private async publishBrowserSummary(state?: AdmissionState, summary?: OperatorBrowserSummary,
    observed?: OperatorBrowserSummary, raw?: RawCapture): Promise<void> {
    state ??= await captureRawInteraction(raw, 'activity-summary-state', () => 'admission',
      () => this.ctx.storage.get<AdmissionState>('admission'));
    if (!state?.ownerKey) return;
    const ownerKey = state.ownerKey;
    try {
      const projection = summary ?? await this.browserSummary(state, await captureRawInteraction(raw, 'activity-summary-lease',
        () => DISPATCHER_LEASE, () => this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE)));
      const registry = this.#appEnv.OPERATOR_REGISTRY.getByName('registry');
      await captureRawInteraction(raw, 'activity-summary-rpc', () => ({ ownerKey, projection, observed }),
        () => observed ? registry.upsertOwnedActivity(ownerKey, projection, observed) : registry.upsertOwnedActivity(ownerKey, projection));
    } catch (error) {
      raw?.record('activity-summary-error', () => error);
      /* execution state remains authoritative; the safe index can reconcile later */
    }
  }

  async #dispatcherDiagnosticState(): Promise<{ admission?: AdmissionState; lease?: DispatcherLease; journal?: DispatcherJournal }> {
    const values = await this.ctx.storage.get<AdmissionState | DispatcherLease | DispatcherJournal>(
      ['admission', DISPATCHER_LEASE, DISPATCHER_JOURNAL]);
    return { admission: values.get('admission') as AdmissionState | undefined,
      lease: values.get(DISPATCHER_LEASE) as DispatcherLease | undefined,
      journal: values.get(DISPATCHER_JOURNAL) as DispatcherJournal | undefined };
  }

  /** Fixed metadata enumeration only; never open response caches or migrate the legacy journal. */
  async #dispatcherOperationDiagnostics(admission: AdmissionState, lease: DispatcherLease | undefined,
    journal: DispatcherJournal | undefined, inspectionDeadline: number): Promise<DispatcherOperationDiagnostics> {
    const unavailable = (reason: NonNullable<DispatcherOperationDiagnostics['reason']>) =>
      operationsUnavailable(reason, journal?.generation ?? null);
    if (!admission.receipt || !isManagementReceipt(admission.receipt)
      || admission.receipt.selection.operator.profile !== 'dispatcher') return unavailable('not-dispatcher');
    if (!journal) return unavailable('no-journal');
    if (!lease || journal.generation !== lease.generation
      || admission.receipt.intentDigest !== lease.inputDigest
      || admission.receipt.selection.release.bundleDigest !== lease.artifactDigest
      || admission.executionContext?.artifactDigest !== lease.artifactDigest
      || !admission.drive || admission.drive.generation !== lease.generation
        && !(admission.drive.generation === lease.generation + 1 && lease.status === 'unknown'
          && ['unknown', 'cancel-requested'].includes(admission.drive.status))) return unavailable('binding-mismatch');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([(async (): Promise<DispatcherOperationDiagnostics> => {
        const prefix = `dispatcher:operation:${journal.generation}:`;
        const latest: Array<{ key: string; record: DispatcherOperationRecord }> = [];
        let after: string | undefined;
        let inspectedEntries = 0;
        let complete = false;
        for (let page = 0; page < 32; page++) {
          if (Date.now() >= inspectionDeadline) return unavailable('read-timeout');
          const entries = await this.ctx.storage.list<DispatcherOperationRecord>({ prefix, limit: 32,
            ...(after ? { startAfter: after } : {}) });
          for (const [key, record] of entries) {
            if (record.generation !== journal.generation) return unavailable('binding-mismatch');
            inspectedEntries++;
            latest.push({ key, record });
            latest.sort((a, b) => (b.record.ordinal ?? -1) - (a.record.ordinal ?? -1));
            if (latest.length > 8) latest.pop();
            after = key;
          }
          if (entries.size < 32) { complete = true; break; }
        }
        const records: DispatcherOperationDiagnostics['records'] = [];
        const digest = (value: string | undefined) => syncDigest.safeParse(value).success ? value! : null;
        for (const { key, record } of latest) {
          if (Date.now() >= inspectionDeadline) return unavailable('read-timeout');
          const operationId = key.slice(prefix.length);
          records.push({ ...projectDispatcherOperationEvidence(record), operationDigest: await sha256(operationId), ordinal: record.ordinal ?? null,
            status: record.phase, requestDigest: digest(record.requestDigest), responseDigest: digest(record.responseDigest),
            binding: null,
            hostInference: null });
        }
        return { status: 'available', generation: journal.generation, selection: 'highest-logical-ordinals',
          scan: complete ? 'complete' : 'bounded', inspectedEntries,
          omittedEntries: !complete || inspectedEntries > records.length, records };
      })(), new Promise<DispatcherOperationDiagnostics>(resolve => {
        timer = setTimeout(() => resolve(unavailable('read-timeout')), Math.max(0, inspectionDeadline - Date.now()));
      })]);
    } catch { return unavailable('read-failed'); }
    finally { clearTimeout(timer); }
  }

  /** A receipt-shaped log, tool result or HTTP status cannot satisfy this check. */
  async #retainedDelivery(state: Pick<DiagnosticReadState, 'binding' | 'activityId' | 'ownerKey'>, digest: string) {
    const { generation, inputDigest, artifactDigest } = state.binding;
    const parsed = applicationDeliveryProofSchema.safeParse(await this.ctx.storage.get(applicationDeliveryKey(generation, digest)));
    if (!parsed.success) return;
    const proof = parsed.data;
    if (proof.generation === generation && proof.inputDigest === inputDigest && proof.artifactDigest === artifactDigest
      && proof.delivery.digest === digest && proof.ownerKey === state.ownerKey && proof.activityId === state.activityId
      && validDelivery(proof)) return proof;
  }

  async #assessmentStatus(admission: AdmissionState, lease: DispatcherLease): Promise<Pick<DiagnosticReadState,
    'rootDigest' | 'deliveryDigest' | 'submissionDigest' | 'settlement' | 'statusReadGap'>> {
    const { assessment, receipt } = lease;
    if (!receipt) return { settlement: assessment ? 'unconfirmed' : 'not-requested' };
    if (!deliveryReceiptSchema.safeParse(receipt).success) return { settlement: 'unconfirmed' };
    if (assessment) {
      try { verifyAssessmentIntent(assessment); } catch { return { settlement: 'unconfirmed' }; }
      const { rootDigest, submissionDigest, deliveryDigest } = assessmentScope(lease);
      if (!submissionDigest || !assessment.id.startsWith(`${admission.intent.activityId}.`) || !Number.isSafeInteger(assessment.attempts)
        || assessment.attempts < 1 || assessment.binding !== assessmentBinding(assessment.id, lease.application)) return { settlement: 'unconfirmed' };
      if (lease.status === 'unknown' && lease.fencedSettlement?.submissionDigest === submissionDigest) {
        return { rootDigest, submissionDigest, deliveryDigest, settlement: lease.fencedSettlement.outcome };
      }
      return { rootDigest, submissionDigest, deliveryDigest,
        statusReadGap: lease.status === 'running' && lease.statusReadGap !== undefined
          ? lease.statusReadGap === submissionDigest : undefined,
        settlement: lease.aborted ? 'aborted' : lease.status === 'running' ? 'pending' : 'unconfirmed' };
    }
    const proof = await this.#retainedDelivery({ activityId: admission.intent.activityId, ownerKey: admission.ownerKey,
      binding: lease }, hashDiagnostic(receipt.requestId));
    if (!proof || !sameApplicationValue(receipt, proof.receipt)) return { settlement: 'unconfirmed' };
    const { rootDigest, submissionDigest, deliveryDigest } = receiptCorrelation(receipt, proof.receipt);
    return { rootDigest, submissionDigest, deliveryDigest, settlement: proof.outcome === 'completed' ? 'answered' : proof.reason };
  }

  /** Owner v2 reads use only original retained parent metadata; never acquire a child or renew authority. */
  async getDispatcherDiagnosticsV2(ownerKey: string, options: DiagnosticReadOptions): Promise<
    { status: 200; value: Record<string, unknown> } | { status: 400 | 404 | 409 | 503; code: string }> {
    if (!syncDigest.safeParse(ownerKey).success) return { status: 404, code: 'NOT_FOUND' };
    try {
      const value = await readActivityDiagnostics({ storage: this.ctx.storage, env: this.#appEnv, ownerKey,
        state: async (): Promise<DiagnosticReadState | null> => {
          await this.#diagnosticQueue;
          const { admission, lease, journal } = await this.#dispatcherDiagnosticState();
          if (!admission || admission.ownerKey !== ownerKey) return null;
          const artifactDigest = lease?.artifactDigest ?? admission.diagnosticBinding?.artifactDigest ?? admission.executionContext?.artifactDigest;
          const inputDigest = lease?.inputDigest ?? admission.diagnosticBinding?.inputDigest ?? admission.receipt?.intentDigest;
          if (!artifactDigest || !inputDigest) return null;
          const currentJournal = lease && journalValid(journal, lease.generation) ? journal : undefined;
          const captureGeneration = this.#captureGeneration(admission, lease);
          return { ownerKey: admission.ownerKey, activityId: admission.intent.activityId,
            binding: { generation: lease?.generation ?? admission.diagnosticBinding?.generation ?? admission.drive?.generation ?? 0, artifactDigest, inputDigest },
            bindingValid: lease ? this.#diagnosticBindingValid(admission, lease) : !!admission.diagnosticBinding
              && artifactDigest === admission.executionContext?.artifactDigest && inputDigest === admission.receipt?.intentDigest,
            expectedIndex: admission.diagnosticsVersion === 1,
            logging: executionLoggingEnabled(admission.receipt), status: admission.drive?.status,
            rawCapture: options.view === 'summary' && captureGeneration
              ? captureCounts(this.ctx.storage, capturePin(captureGeneration, admission)) : undefined,
            operations: currentJournal?.nextOrdinal ?? null, unresolved: currentJournal?.unresolved ?? null,
            ...(lease ? await this.#assessmentStatus(admission, lease) : {}), lastHandoff: lease?.lastHandoff,
            // Only completed application accounting derives attention from verified delivery proofs.
            failedDelivery: lease?.status === 'settled' && lease.application?.completed === true && lease.application.attention === true,
            collection: admission.browserCollectionConsumed && admission.drive?.status === 'completed' ? 'collected' : 'unconfirmed',
            cleanup: lease?.aborted ? 'aborted' : 'unconfirmed',
            authFailure: admission.authFailure, fence: admission.diagnosticFence, functionalFailure: lease?.functionalFailure,
            recorderUnavailable: admission.diagnosticRecorderUnavailable };
        },
        projectOperation: async (id, raw, state, generation): Promise<OperationRecord> => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid operation metadata');
          const entry = raw as DispatcherOperationRecord;
          if (!Number.isSafeInteger(generation) || generation < 0 || generation > state.binding.generation
            || entry.generation !== generation || !['reserved', 'completed', 'unknown'].includes(entry.phase)) throw new Error('Invalid operation binding');
          const safeNumber = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
          const digest = (value: unknown) => syncDigest.safeParse(value).success ? value as string : null;
          const operationDigest = hashDiagnostic(id);
          const ordinal = safeNumber(entry.ordinal);
          const token = entry.model?.delivery ?? entry.step?.delivery;
          const deliveryDigest = digest(entry.consumed?.deliveryDigest) ?? (typeof token === 'string' && token ? hashDiagnostic(token) : null);
          const instance = entry.model?.assessmentId ?? (entry.step?.scope === 'tool' ? entry.step.assessmentId : undefined);
          const proof = deliveryDigest && generation === state.binding.generation
            ? await this.#retainedDelivery(state, deliveryDigest) : undefined;
          const taskId = entry.step?.scope === 'tool' ? safeNumber(entry.step.taskId) : null;
          const turn = safeNumber(entry.model?.turn);
          const correlation: Correlation = { ...(ordinal === null ? {} : { logicalOrdinal: ordinal }),
            ...(taskId === null ? {} : { taskId, toolCallDigest: digest(entry.step?.toolCallDigest) ?? undefined }), ...(turn === null ? {} : { hostAttemptIndex: turn }),
            ...(deliveryDigest ? { deliveryDigest } : {}), ...(instance ? { rootDigest: hashDiagnostic(instance) } : {}) };
          let association: OperationRecord['association'] = 'unassociated';
          if (proof && (instance || entry.consumed)) {
            const scope = receiptCorrelation(proof.receipt, proof.receipt);
            if (entry.consumed ? entry.step?.scope !== 'application' || !sameApplicationValue(entry.consumed, scope)
              : proof.receipt.id !== instance || proof.receipt.requestId !== token) association = 'changed-binding';
            else {
              Object.assign(correlation, scope);
              association = 'verified';
            }
          } else if (instance && !entry.consumed && generation === state.binding.generation && state.submissionDigest
            && state.deliveryDigest === deliveryDigest && state.rootDigest === correlation.rootDigest) {
            // A live or fenced receipt can have unresolved operations and thus no
            // completed delivery proof. Match both instance and delivery, not turn.
            correlation.submissionDigest = state.submissionDigest;
            association = 'verified';
          }
          const recordId = `o-${generation}-${operationDigest}`;
          const cause = entry.request?.method === 'GET' && digest(entry.responseDigest) && ordinal !== null
            ? sourceFailureSchema.safeParse(entry.cause).data : undefined;
          return { kind: 'operation', id: recordId, generation, ...projectDispatcherOperationEvidence(entry),
            ...(cause?.operationId === recordId ? { cause } : {}),
            operationDigest, ordinal, status: entry.phase, requestDigest: digest(entry.requestDigest),
            responseDigest: digest(entry.responseDigest), binding: null, hostInference: null, availability: 'retained', correlation, association };
        } }, options);
      return value ? { status: 200, value } : { status: 404, code: 'NOT_FOUND' };
    } catch (error) {
      return error instanceof DiagnosticReadError ? { status: error.status, code: error.code }
        : { status: 503, code: 'DIAGNOSTICS_UNAVAILABLE' };
    }
  }

  /** Protected storage snapshot; deliberately not an ordinary execution entrypoint. */
  async getDispatcherDiagnostics(ownerKey: string): Promise<DispatcherActivityDiagnostics | null> {
    if (!syncDigest.safeParse(ownerKey).success) return null;
    const before = await this.#dispatcherDiagnosticState();
    const { admission, lease, journal } = before;
    if (!admission || admission.ownerKey !== ownerKey) return null;
    const inspectionDeadline = Date.now() + 10_000;
    const binding = (state: typeof before) => JSON.stringify([state.admission?.ownerKey,
      state.admission?.intent, state.admission?.phase, state.admission?.receipt?.intentDigest,
      state.admission?.executionContext?.artifactDigest, state.admission?.drive?.generation,
      state.admission?.drive?.status, state.lease, state.journal]);
    const original = binding(before);
    const observed = lease && this.#diagnosticBindingValid(admission, lease) ? await this.#assessmentStatus(admission, lease) : undefined;
    const parent: DispatcherActivityDiagnostics['parent'] = {
      admissionPhase: admission.phase, driveGeneration: admission.drive?.generation ?? null,
      executionStatus: admission.drive?.status ?? 'queued', updatedAt: admission.updatedAt ?? null,
      checkpointPresent: admission.drive?.checkpoint != null, resultPresent: admission.drive?.result != null,
      lease: lease ? { generation: lease.generation, status: lease.status,
        artifactDigest: lease.artifactDigest, inputDigest: lease.inputDigest, expiresAt: lease.expiresAt,
        expired: lease.expiresAt <= Date.now(), sdkReleased: false, projectionPresent: false,
        submissionDigest: observed?.submissionDigest ?? null,
        settledSubmissionDigest: observed?.settlement && ['answered', 'faulted', 'model_error', 'interrupted', 'reset', 'aborted'].includes(observed.settlement)
          ? observed.submissionDigest ?? null : null,
        phase: 'single', phaseIndex: null, deliveryDigest: observed?.submissionDigest && lease.receipt
          ? hashDiagnostic(lease.receipt.requestId) : hashDiagnostic(lease.application.delivery.token),
        receiptPresent: !!lease.receipt, previousPhases: 0, targetCount: null, resultCount: null } : null,
      journal: journal ? { generation: journal.generation, count: journal.count,
        unresolved: journal.unresolved, nextOrdinal: journal.nextOrdinal } : null,
      operations: operationsUnavailable('no-journal', journal?.generation ?? null),
      reconciliationInFlight: this.#reconciling !== undefined,
      facetCachePresent: false,
    };
    const capturedAt = new Date().toISOString();
    parent.operations = await this.#dispatcherOperationDiagnostics(admission, lease, journal, inspectionDeadline);
    let sdk = sdkUnavailable('unbound');
    if (!admission.receipt || !isManagementReceipt(admission.receipt)
      || admission.receipt.selection.operator.profile !== 'dispatcher') sdk = sdkUnavailable('not-dispatcher');
    else if (lease) sdk = sdkUnavailable('unsupported-storage');
    const after = await this.#dispatcherDiagnosticState();
    if (after.admission?.ownerKey !== ownerKey || after.admission.intent.activityId !== admission.intent.activityId) return null;
    const consistency = binding(after) === original ? 'stable-binding' : 'changed-binding';
    if (consistency === 'changed-binding') {
      sdk = sdkUnavailable('changed-binding');
      parent.operations = operationsUnavailable('changed-binding', journal?.generation ?? null);
    }
    const snapshot: DispatcherActivityDiagnostics = { version: 1, activityId: admission.intent.activityId,
      capturedAt, consistency, parent, sdk };
    if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > 64 * 1024) snapshot.sdk = sdkUnavailable('response-limit');
    return snapshot;
  }

  async getBrowserSummary(ownerKey: string): Promise<OperatorBrowserSummary | null> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    if (!state?.ownerKey || state.ownerKey !== ownerKey) return null;
    return this.browserSummary(state, await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE));
  }

  /** Metadata-only owner inspection; never migrate, replay or change a journal. */
  async getBrowserDetail(_options?: { effectReceipts: true; receiptAfter?: number }): Promise<(OperatorBrowserSummary & {
    checkpoint: unknown; result: unknown; sdkCleanupReleased?: boolean; effectReceipts?: RetiredEffectReceipts }) | null> {
    let state = await this.ctx.storage.get<AdmissionState>('admission');
    if (!state) return null;
    const dispatcher = state.drive && state.receipt && isManagementReceipt(state.receipt)
      && state.receipt.selection.operator.profile === 'dispatcher';
    let observed: OperatorBrowserSummary | null = null;
    if (dispatcher && state.ownerKey) {
      try {
        observed = await this.#appEnv.OPERATOR_REGISTRY.getByName('registry')
          .getOwnedActivity(state.ownerKey, state.intent.activityId);
      } catch { /* owner detail remains authoritative if the retained index is unavailable */ }
      if (observed) {
        // The lookup can yield to a lifecycle transition; never publish its earlier admission snapshot.
        state = await this.ctx.storage.get<AdmissionState>('admission');
        if (!state) return null;
      }
    }
    const lease = dispatcher ? await this.ctx.storage.get<DispatcherLease>(DISPATCHER_LEASE) : undefined;
    const summary = await this.browserSummary(state, lease);
    if (observed) await this.publishBrowserSummary(state, summary, observed);
    return { ...summary, checkpoint: state.drive?.checkpoint ?? null, result: state.drive?.result ?? null };
  }

  async collectBrowserResult(): Promise<{ ok: true; detail: OperatorBrowserSummary & { checkpoint: unknown; result: unknown;
    sdkCleanupReleased?: boolean } } | { ok: false; reason: 'not-ready' | 'not-admitted' }> {
    const before = await this.ctx.storage.get<AdmissionState>('admission');
    const outcome = await this.ctx.storage.transaction<{ ok: true; detail: OperatorBrowserSummary & { checkpoint: unknown;
      result: unknown; sdkCleanupReleased?: boolean } } | { ok: false; reason: 'not-ready' | 'not-admitted' }>(async tx => {
      const state = await tx.get<AdmissionState>('admission');
      if (!state) return { ok: false, reason: 'not-admitted' };
      if (state.drive?.status !== 'completed' && state.drive?.status !== 'failed') return { ok: false, reason: 'not-ready' };
      const consumed = state.browserCollectionConsumed ? state : { ...state, browserCollectionConsumed: true, updatedAt: Date.now() };
      const lease = await tx.get<DispatcherLease>(DISPATCHER_LEASE);
      if (!state.browserCollectionConsumed) await tx.put<AdmissionState>('admission', consumed);
      return { ok: true, detail: { ...await this.browserSummary(consumed, lease, tx), checkpoint: consumed.drive?.checkpoint ?? null,
        result: consumed.drive?.result ?? null } };
    });
    const trace = before?.drive ? this.#captureTrace({ activityId: before.intent.activityId, generation: before.drive.generation, loggingEnabled: executionLoggingEnabled(before.receipt) }, before) : undefined;
    inferenceDiagnostic(trace, { stage: 'collection', outcome: outcome.ok ? 'completed' : 'denied' });
    if (outcome.ok) {
      await this.publishBrowserSummary();
    }
    return outcome;
  }

  /** Parent-only projection excludes the capability verifier; readback grants no authority. */
  async getAdmission(): Promise<ActivityAdmissionProjection | null> {
    const state = await this.ctx.storage.get<AdmissionState>('admission');
    return state ? { activityId: state.intent.activityId, phase: state.phase, receipt: state.receipt } : null;
  }
}

/** REQ-OPERATOR-048: the child receives this fetcher, never an Activity stub or namespace. */
export class OperatorDispatcherCapability extends WorkerEntrypoint<Env> {
  #binding(rawOnly = false) {
    const props = this.ctx.props as { activityId?: unknown; generation?: unknown; rawOnly?: unknown;
      ownerKey?: unknown; receiptDigest?: unknown; step?: ScopedDispatcherStep };
    if (!props || (props.rawOnly !== undefined && typeof props.rawOnly !== 'boolean') || (props.rawOnly === true) !== rawOnly
      || typeof props.activityId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(props.activityId)
      || typeof props.generation !== 'number' || !Number.isSafeInteger(props.generation) || props.generation < 1
      || !this.env.OPERATOR_ACTIVITY) throw new Error('Dispatcher binding unavailable');
    const archive = rawOnly ? { activityId: props.activityId, generation: props.generation,
      ownerKey: syncDigest.parse(props.ownerKey), receiptDigest: syncDigest.parse(props.receiptDigest) } : undefined;
    return { activity: this.env.OPERATOR_ACTIVITY.getByName(props.activityId), generation: props.generation, archive, step: props.step };
  }

  async record(stage: string, value: unknown): Promise<void> {
    const { activity, archive } = this.#binding(true);
    if (!archive) throw new Error('Raw capture unavailable');
    await activity.retainDispatcherInferenceObservation(archive, stage, value);
  }

  override async fetch(request: Request): Promise<Response> {
    try {
      const { activity, generation, step } = this.#binding();
      const url = new URL(request.url);
      if (!step || request.headers.has('x-codeflare-dispatcher-delivery') || request.headers.has('x-codeflare-native-inference')
        || url.origin === 'https://operator.internal' && !['/v1/dispatcher/source', '/v1/dispatcher/publisher', '/v1/dispatcher/mcp', '/v1/dispatcher/storage',
          '/v1/dispatcher/receipt', '/v1/dispatcher/resolve', '/v1/dispatcher/state', '/v1/dispatcher/execution', '/v1/dispatcher/catalog-review'].includes(url.pathname)) {
        return dispatcherRefusal('policy-denied');
      }
      if (request.headers.has('authorization') || request.headers.has('x-codeflare-operator-installation')) {
        return dispatcherRefusal('authority-unverified');
      }
      if (url.origin !== 'https://operator.internal') {
        // The same generation-bound capability services Loader outbound; identity never comes from HTTP headers.
        const operationId = request.headers.get('x-codeflare-operator-operation-id');
        if (!['GET', 'POST', 'PUT'].includes(request.method) || !operationId || !/^[A-Za-z0-9_-]{1,128}$/.test(operationId)
          || ['authorization', 'cookie', 'cf-access-jwt-assertion', 'x-api-key'].some(name => request.headers.has(name))) {
          return Response.json({ code: 'OPERATOR_CAPABILITY_DENIED' }, { status: 403 });
        }
        let body: string | undefined;
        if (request.method !== 'GET') {
          const admittedPlan = await activity.getRuntimePlan();
          if (!admittedPlan || !isManagementReceipt(admittedPlan.receipt)) throw new Error('Dispatcher source authority unavailable');
          body = await readDispatcherBody(request, request.signal, dispatcherCapacities(admittedPlan.receipt.selection.operator.policy).dispatcherRequestBytes);
        }
        const result = await activity.dispatcherOperation(generation, new Request('https://operator.internal/v1/dispatcher/source', {
          method: 'POST', signal: request.signal, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ operationId, url: request.url,
            ...(request.method !== 'GET' ? { method: request.method, body } : {}) }),
        }), step);
        if (!result.ok) return result;
        const plan = await activity.getRuntimePlan();
        if (!plan || !isManagementReceipt(plan.receipt)) throw new Error('Dispatcher source authority unavailable');
        const source = JSON.parse(await readDispatcherBody(result, undefined,
          sourceResponseBytes(plan.receipt.selection.installation.policy)));
        if (source.url !== request.url || !Number.isInteger(source.status) || source.status < 200 || source.status > 599
          || typeof source.body !== 'string' || !source.headers || typeof source.headers !== 'object'
          || Array.isArray(source.headers)) throw new Error('Dispatcher source receipt unavailable');
        return new Response([204, 205, 304].includes(source.status) ? null : source.body,
          { status: source.status, headers: source.headers });
      }
      return await activity.dispatcherOperation(generation, request, step);
    } catch { return Response.json({ code: 'OPERATOR_CAPABILITY_DENIED' }, { status: 403 }); }
  }
}
