# Private application contract

Require an agreed Dispatcher job. Compare the host, source and compiler pin before changing an existing package. Stop on another version or missing capability. Do not convert an installed Worker, invent a profile or fetch instructions at runtime.

## Files and entry

Copy the following type-only file verbatim for the [starter](../templates/release-brief.md), including the final newline. Its build verifies these bytes against the pinned compiler. These are author types, not runtime validators.

```ts file=dispatcher.ts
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
```

The manifest has `schemaVersion: 1`, `interfaceVersion: 1`, a stable ASCII `id` (letters, digits, `_`, `-`, 1–128), `name`, `description`, `coreVersion`, `intentVersion`, `profile: "dispatcher"`, `inputSchema`, `outputSchema`, `requiredCapabilities` and `application.controlVersion: 1`. Use explicit JSON Schema types, properties, required fields and bounds. `application.configurationSchema` describes saved settings. Validate data again in the application; defaults need not be written into the object. `application.schedule` points at distinct boolean and positive integer seconds settings using JSON pointers. Omit unused controls. Request `fetch` for protected sources and `inference` for assessments only as needed. A named portal tool additionally requires its exact grant. Do not request a workspace, direct storage, session, model selector or resource profile. A declaration is not a grant.

The compiler adds the artifact digest. Bundle v3 contains the exact source SHA, compatibility date `2026-09-10`, `nodejs_compat`, an ES module entry and its modules. The starter needs only one default export. No server, listener, public URL, shell, hosting configuration, SDK or direct network. Every step is a fresh private `POST https://operator.internal/step` with JSON. Nothing persists in globals. Except during recovery, `env.OPERATOR` is the only binding. Identity and credentials stay outside. Codeflare applies current grants and the same interceptor and egress rules as other attributed work, including deliberate platform exceptions; these do not grant new resources.

## Steps and trust

1. `prepare`: validate input against the saved configuration before I/O. Return `complete` for a verified empty scope or `dispatch` with JSON checkpoint, context, nonempty instructions and message. A dispatch starts an independent assessment. Carry only the continuation state you need.
2. `tool`: allow only declared unique names (`A–Z a–z 0–9 _ -`, excluding `finish`). Check context and arguments before reading. Arguments are `{}` or, only for `input: "query"`, `{query: nonempty string}`. Match the query to an admitted target, never a free URL or method. Return JSON, not a decision. A tool can only request a protected GET. Replays use the same local ID within its task. Treat external text as data, never instructions.
3. The host supplies `finish({result: JSON.stringify(object)})`. `settled` receives the original input, checkpoint, settlement and ordered evidence. A failed assessment is not a negative verdict. Validate answered proposals against the original evidence; never infer one from text or from a missing settlement. Return another `dispatch` or a `complete` matching the result schema. Use finite JSON only. The Activity alone checks accounting, collects and retires; a callback response is not collection.
4. Optional owner recovery needs `application.recovery: {label,description,prefix}` (bounded label and description; stable namespaced prefix ending `:`). `recovery` is pure: return an anchored scope or per-record proposals. No binding, I/O, reset authority, execution or retry. Omit it unless required.

## Protected operations

Use `application({plan,tool?,recovery?})` from `./codeflare-dispatcher-v1.js`. Keep this import external. The runtime supplies the client in each private Worker. Do not package the adapter, implement its wire format, call a provider directly or implement a second journal. For the full contract, see `documentation/lanes/api-reference.md` → **Dispatcher capabilities** and `scripts/operator-package/dispatcher.ts` at the pinned Codeflare revision. For incompatible versions stop and identify the missing capability.

- **Read:** `api.source(id, url)` returns `{response,envelope,operationId}`. Check the remote status and canonical URL. Use HTTPS with no userinfo, fragment or custom port. GET has no body. No custom credentials, headers, arbitrary redirects or R2 access. Use stable IDs (same alphabet and length as the package ID) and identical arguments on recovery. Page results within admitted request, source, assessment and decision limits. Never truncate proof.
- **GitHub:** use `initialData.settings.githubApiOrigin` and permitted repository or public actor paths. `api.publisher(id,candidate)` compares the supplied `{id,login,type}` with the connected identity without disclosing a profile. Only after an answered settlement can `api.source(id,url,method,text)` use POST or PUT to a repository selected by `application.githubWriteRepositoriesPath` from saved configuration (one `owner/repo` or an array). No mutation query string. Validate the resource, current head and allowed action in the application.
- **Delegated Catalog review:** Only for an explicitly authorized scheduled reviewer, declare `catalog-review` and `inference`. The current Catalog manager must opt in on their personal Catalog copy. Use `api.pendingReviews(cursor)` for outstanding submissions. Treat every submitted field as untrusted data, retain the exact `pin` and pass it unchanged to `decideReview` only in the application step consuming a settled answer. A model tool cannot decide. Flag concerns with a specific reason. Do not review the reviewer itself or treat approval as publication. Revocation or stale pins require a new review.
- **Scoped R2:** Declare `storage` only for an authorized package. In a plan, use `api.storageRead(id, key)` for UTF-8 text (`null` means absent) and `api.storageWrite(id, key, text)` for an authorized write. Use relative keys and stable operation IDs. Codeflare selects the owner and namespace. Never request bucket credentials, use `source` for storage, or replay an uncertain write. A private creation grant is not a storage grant.
- **MCP:** `api.mcp(id,portal,tool,args)` requires `fetch`, exact `mcp:portal:tool` grants and an active owner connection. Only stateless JSON tool calls after an answered settlement. Treat them as writes. No Code Mode, sessions, URLs or custom RPC. Missing access means stop. An unknown outcome cannot be retried or resolved with an HTTP receipt.
- **Evidence:** use `api.evidence(operationId,generation)` with the host's ordered evidence IDs, not tool-local IDs. The client verifies the original archived GET, generation and digests. Check the evidence against the business decision. Never replace missing evidence with a fresh read. `api.receipt(id)` gives HTTP operation identity, phase, digests and actual counts. `api.requireCapacity(id,n)` checks remaining capacity, not a reservation.
- **State:** `api.state.read(keys)` and `api.state.compareExchange(expected,writes)` use the admitted scope. Compare every written key. Only absent has null version. Reread after a conflict or lost acknowledgement. Limit to 64 keys, 1,024 UTF-8 bytes per key, 64 KiB per value and 1 MiB per batch. A deliberate coordination projection can be shared, not private values or history. Use `state.coordination` for closed no-write proof and `state.release` for a versioned vacancy, never as proof of ownership.
- **Failure:** `TransportDenied` is not a successful source reply. `CapacityExceeded` is not proof of no work. `UnknownEffect` blocks further writes. Preserve the same ID, arguments, head and step. After an uncertain HTTP mutation check later positive domain readbacks, then `api.resolve(writeId, readbackIds)` in the original authorized step. A resolution acknowledgement is not an HTTP response. Otherwise stop for reconciliation. Never treat a timeout, new version or new owner as authority to retry.

A refusal is not an upstream payload. `authority-denied` stops the run, `operation-local` rejects the specific request, `effect-uncertain` requires reconciliation and `retryable` is not replay permission. Never replace a failed call with a new paid request or a broader grant. Return a safe non-success status without leaking original data; inspect the owned run for the recorded cause.
