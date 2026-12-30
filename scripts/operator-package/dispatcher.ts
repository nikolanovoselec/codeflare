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
