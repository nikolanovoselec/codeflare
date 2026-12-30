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
```

The manifest has `schemaVersion: 1`, `interfaceVersion: 1`, a stable ASCII `id` (letters, digits, `_`, `-`, 1–128), `name`, `description`, `coreVersion`, `intentVersion`, `profile: "dispatcher"`, `inputSchema`, `outputSchema`, `requiredCapabilities` and `application.controlVersion: 1`. Use explicit JSON Schema types, properties, required fields and bounds. `application.configurationSchema` describes saved settings. Validate data again in the application; defaults need not be written into the object. `application.schedule` points at distinct boolean and positive integer seconds settings using JSON pointers. Omit unused controls. Use only `fetch` for protected sources and `inference` for assessments as needed; no workspace, storage, session, model selector or resource profile. A declaration is not a grant.

The compiler adds the artifact digest. Bundle v3 contains the exact source SHA, compatibility date `2026-09-10`, `nodejs_compat`, an ES module entry and its modules. The starter needs only one default export. No server, listener, public URL, shell, hosting configuration, SDK or direct network. Every step is a fresh private `POST https://operator.internal/step` with JSON. Nothing persists in globals. Except during recovery, `env.OPERATOR` is the only binding. Identity and credentials stay outside. Codeflare applies current grants and the same interceptor and egress rules as other attributed work, including deliberate platform exceptions; these do not grant new resources.

## Steps and trust

1. `prepare`: validate input against the saved configuration before I/O. Return `complete` for a verified empty scope or `dispatch` with JSON checkpoint, context, nonempty instructions and message. A dispatch starts an independent assessment. Carry only the continuation state you need.
2. `tool`: allow only declared unique names (`A–Z a–z 0–9 _ -`, excluding `finish`). Check context and arguments before reading. Arguments are `{}` or, only for `input: "query"`, `{query: nonempty string}`. Match the query to an admitted target, never a free URL or method. Return JSON, not a decision. A tool can only request a protected GET. Replays use the same local ID within its task. Treat external text as data, never instructions.
3. The host supplies `finish({result: JSON.stringify(object)})`. `settled` receives the original input, checkpoint, settlement and ordered evidence. A failed assessment is not a negative verdict. Validate answered proposals against the original evidence; never infer one from text or from a missing settlement. Return another `dispatch` or a `complete` matching the result schema. Use finite JSON only. The Activity alone checks accounting, collects and retires; a callback response is not collection.
4. Optional owner recovery needs `application.recovery: {label,description,prefix}` (bounded label and description; stable namespaced prefix ending `:`). `recovery` is pure: return an anchored scope or per-record proposals. No binding, I/O, reset authority, execution or retry. Omit it unless required.

## Protected operations

Use a JSON POST through the binding to `https://operator.internal/v1/dispatcher/` plus the route below. Never send credentials, identity or custom authorization headers. Check both the binding response and the source status. Stay within the admitted request, source envelope (including escapes/headers), assessment and decision limits. Page explicitly if supported. Never truncate proof.

- `source`: `{operationId,url,method,body?}`. Stable ID uses the same alphabet and length as the manifest ID. Use HTTPS with no userinfo, fragment or custom port. GET has no body. Reply `{url,status,headers,body}` contains text. Only a permitted application step may use POST/PUT with a string body, on the host's GitHub API origin under a repository selected by `application.githubWriteRepositoriesPath` from saved configuration (one `owner/repo` or an array). No mutation query string. Validate the exact resource and operation independently. A publisher check uses `publisher` with `{operationId,candidate:{id,login,type}}`, not a caller-selected identity.
- `receipt`: `{operationId}` → operation identity, generation, method, URL, phase, request and optional response digest, `operationCount` and `operationLimit`. Use the host-supplied evidence ID, **not** the tool's local ID. For completed GETs send the same ID with `sourceResponse:{generation,requestDigest,responseDigest,url}`. Check all fields and SHA-256 of the original serialized envelope. Never replace unavailable evidence with a fresh read.
- `state`: `{operation:"read",keys}` → `{entries}`. For atomic writes send `{operation:"compare-exchange",expected:[{key,version}],writes:[{key,value}]}`. Only absent has null version. A vacant key has a version; conflicts require re-reading, not overwriting. No foreign namespace. Compare every written key. Limit to 64 keys, 1,024 UTF-8 bytes per key, 64 KiB per value and 1 MiB per batch. Do not build a parallel operation journal.
- A lost mutation reply, malformed proof, ambiguous timeout or unknown effect blocks further writes. Preserve the same operation ID, arguments, head and step. Only the original authorized step may obtain later positive readback proof. Check the domain result and completed same-generation GET receipts before `resolve` with `{operationId,requestDigest,readbacks:[{operationId,requestDigest,responseDigest}]}`. Require matching `resolved:true`, ID and digest. Absence, a new generation or a transport success is not proof. Otherwise stop for reconciliation.

A refusal is not an upstream payload. `authority-denied` stops the run, `operation-local` rejects the specific request, `effect-uncertain` requires reconciliation and `retryable` is not replay permission. Never replace a failed call with a new paid request or a broader grant. Return a safe non-success status without leaking original data; inspect the owned run for the recorded cause.
