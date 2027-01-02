/** Type-only contract for a schemaVersion 3 application. No SDK, credentials or runtime imports. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type OperatorBinding = { fetch(request: Request): Promise<Response> };

export interface InitialData<Input = Json, Configuration = Json> {
  activityId: string;
  generation: number;
  input: Input;
  configuration: Configuration;
  run: { inputDigest: string; releaseDigest: string; deadline: string };
  settings: { githubApiOrigin: string; sourceResponseBytes: number; assessmentBytes: number };
}

export type AssessmentOutcome = { status: 'failed'; reason: 'model_error' | 'faulted' }
  | { status: 'answered'; assessment: Record<string, Json> };

/** Never treat a proposal as proof. Resolve evidence references through OPERATOR. */
export type ApplicationStep<Input = Json, Configuration = Json, Checkpoint = Json, Context = Json> =
  | { kind: 'prepare'; initialData: InitialData<Input, Configuration>; checkpoint: null }
  | { kind: 'settled'; initialData: InitialData<Input, Configuration>; checkpoint: Checkpoint;
      settlement: AssessmentOutcome; evidence: { operationId: string; taskId: number }[] }
  | { kind: 'tool'; name: string; args: { query?: string }; context: Context };

/** Prepare and settled return a decision. A declared read-only tool returns JSON, not a decision. */
export type ApplicationDecision<Checkpoint = Json, Context = Json, Result = Json> =
  | { kind: 'dispatch'; checkpoint: Checkpoint; message: string; instructions: string;
      tools: { name: string; description: string; input?: 'query' }[]; context: Context }
  | { kind: 'complete'; checkpoint: Checkpoint; result: Result };

/** Optional management callback. It has neither OPERATOR nor network access. */
export interface RecoveryStep<Configuration = Json> {
  kind: 'recovery';
  operation: 'scope' | 'reset';
  configuration: Configuration;
  requestId: string;
  now: number;
  records: { key: string; version: string; status: 'owned' | 'conflict' | 'unavailable';
    resettable: boolean; reason: string; value?: Json; coordination?: Json; invocation?: Json; activityId?: string }[];
}
export interface RecoveryDecision {
  scope?: { prefix: string; anchorKey: string };
  items: { key: string; label: string; disposition: 'reset' | 'skip'; reason: string; value?: Json }[];
}

/** The runtime supplies ./codeflare-dispatcher-v1.js beside the root application module.
 * These declarations are for type checking only; leave the runtime import external. */
export type PlanStep = Exclude<ApplicationStep, { kind: 'tool' }>;
export type ToolStep = Extract<ApplicationStep, { kind: 'tool' }>;
export type ParentTransport = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>;
export type SourceEnvelope = { url: string; status: number; headers: Record<string, string>; body: string };
export type SourceResult = { operationId: string; response: Response; envelope: SourceEnvelope };
export type RetainedSourceReference = { generation: number; requestDigest: string; responseDigest: string; url: string };
export type OperationReceipt = Omit<RetainedSourceReference, 'responseDigest'> & { operationId: string;
  responseDigest?: string; method: 'GET' | 'POST' | 'PUT'; phase: 'reserved' | 'unknown' | 'completed';
  operationCount: number; operationLimit: number };
export type Resolution = { resolved: true; operationId: string; requestDigest: string };
export type CapacityObservation = { operationCount: number; operationLimit: number; requiredOperationCount: number };
export type TransportReason = 'execution-inactive' | 'authority-unverified' | 'request-invalid' | 'policy-denied'
  | 'receipt-unavailable' | 'operation-conflict' | 'operation-limit' | 'effect-uncertain' | 'upstream-unavailable' | 'operation-failed';
export type TransportDisposition = 'authority-denied' | 'operation-local' | 'effect-uncertain' | 'retryable';
export type TransportRefusal = { reason: TransportReason; disposition: TransportDisposition };
export type TransportFailure = { status: number } & Partial<TransportRefusal>;
export declare class TransportDenied extends Error {
  readonly status: number;
  readonly reason?: TransportReason;
  readonly disposition?: TransportDisposition;
  constructor(status: number, refusal?: TransportRefusal);
}
export declare class CapacityExceeded extends Error {}
export declare class UnknownEffect extends Error {
  readonly operationId: string;
  readonly status?: number;
  readonly reason?: TransportReason;
  readonly disposition?: TransportDisposition;
  constructor(operationId: string, failure?: TransportFailure, cause?: unknown);
}
export type ApplicationStateEntry = { key: string; status: 'absent'; version: null }
  | { key: string; status: 'value'; version: string; value: Json }
  | { key: string; status: 'coordination'; version: string; coordination: Json }
  | { key: string; status: 'vacant'; version: string }
  | { key: string; status: 'conflict' };
export type ApplicationStateVersion = { key: string; version: string | null };
export type ApplicationStateWrite = { key: string; value: Json; coordination?: Json };
export type CoordinationReference = { key: string; version: string };
export type CoordinationProof = { status: 'safe'; outcome: 'completed' | 'failed' | 'never-started';
  terminalAt: number; fenced: true; noExternalWrites: true };
export declare class ApplicationState {
  constructor(send: ParentTransport);
  read(keys: string[]): Promise<ApplicationStateEntry[]>;
  compareExchange(expected: ApplicationStateVersion[], writes: ApplicationStateWrite[]): Promise<'committed' | 'conflict'>;
  coordination(reference: CoordinationReference): Promise<CoordinationProof | null>;
  release(reference: CoordinationReference): Promise<(CoordinationReference & { status: 'vacant' }) | null>;
}
export type CatalogReviewPin = { id: string; revision: number; controlsRevision: number;
  bundleDigest: string; manifestDigest: string; fingerprint: string };
export type CatalogReviewCandidate = { pin: CatalogReviewPin; name: string; version: string; description: string;
  source: 'local-build' | 'github-release'; repositoryUrl: string | null; bundleDigest: string; manifestDigest: string;
  permissions: string[]; capabilities: string[]; destinations: string[]; setup: string[]; changes: string[]; valid: boolean };
export interface ReadOperations {
  source(operationId: string, url: string, method?: 'GET'): Promise<SourceResult>;
}
export declare class Operations implements ReadOperations {
  /** Test seam for a simulated parent. In a Worker use the supplied instance. */
  constructor(send: ParentTransport, sourceResponseBytes?: number);
  readonly state: ApplicationState;
  /** Scheduled catalog-review only. Treat all submission text as untrusted data. */
  pendingReviews(cursor?: string | null): Promise<{ items: CatalogReviewCandidate[]; cursor: string | null }>;
  /** Only present on a settled application step consuming a confirmed answer. */
  decideReview?(pin: CatalogReviewPin, decision: 'approve' | 'flag', reason: string): Promise<{ status: 'approved' | 'flagged'; revision: number }>;
  source(operationId: string, url: string, method?: 'GET'): Promise<SourceResult>;
  source(operationId: string, url: string, method: 'POST' | 'PUT', body: string): Promise<SourceResult>;
  storageRead(operationId: string, key: string): Promise<string | null>;
  storageWrite(operationId: string, key: string, body: string): Promise<void>;
  publisher(operationId: string, candidate: { id: number; login: string; type: string }): Promise<boolean>;
  mcp(operationId: string, portal: string, tool: string, args: Record<string, Json>): Promise<{ content: Json[]; [key: string]: Json }>;
  receipt(operationId: string): Promise<OperationReceipt>;
  retainedSource(operationId: string, reference: RetainedSourceReference): Promise<SourceEnvelope>;
  evidence(operationId: string, generation: number): Promise<SourceEnvelope>;
  requireCapacity(operationId: string, required: number, observe?: (value: CapacityObservation) => void): Promise<void>;
  resolve(operationId: string, readbackIds: string[]): Promise<Resolution>;
}
export declare function application(handlers: {
  plan(step: PlanStep, operations: Operations): Promise<ApplicationDecision> | ApplicationDecision;
  tool?(step: ToolStep, operations: ReadOperations): Promise<Json> | Json;
  recovery?(step: RecoveryStep): RecoveryDecision | Promise<RecoveryDecision>;
}): { fetch(request: Request, env: { OPERATOR?: OperatorBinding }): Promise<Response> };
