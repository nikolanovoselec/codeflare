import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

export const MEMORY_EVERY_N_PROMPTS = 20;
export const VAULT_EVERY_N_PROMPTS = 20;
export const EXTRACTION_MAX_TURNS = 7;
export const VAULT_BATCH_BYTES = 32_000;
export const MEMORY_CAPTURE_MAX_TURNS = 10;
export const MEMORY_CAPTURE_MAX_TOTAL_CHARS = 200000;
export const MEMORY_CAPTURE_MAX_TURN_CHARS = 10000;
export const EXTRACTION_RUNNING_TTL_MS = 30 * 60 * 1000;

// Only the background worker may wait briefly for a concurrent decision.
// Keep child_process out of the shared module's runtime imports (Workers).
export function withVaultClaim(
  spawnSync: typeof import("node:child_process").spawnSync,
  path: string,
  claimed: () => boolean,
  mode: "root" | "worker" | "allow-missing" = "root",
): boolean {
  const worker = mode === "worker";
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const generation = fstatSync(fd);
    if (!generation.isFile()) return false;
    // Linux flock follows the open file description shared with child fd 3.
    // The parent retains the claim until close, including after flock exits.
    const claim = spawnSync("/usr/bin/flock", worker ? ["-w", "1", "3"] : ["-n", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd], timeout: worker ? 1500 : 1000,
    });
    if (claim.status !== 0) return false;
    const current = lstatSync(path);
    if (current.dev !== generation.dev || current.ino !== generation.ino) return false;
    return claimed();
  } catch (error) {
    return mode === "allow-missing" && (error as NodeJS.ErrnoException).code === "ENOENT";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A cheap invalidation key, never proof of valid evidence. Graph publication
// replaces the inode; ctime also catches in-place changes of the same size.
export function vaultGraphRevision(vaultRoot: string): string | undefined {
  try {
    const stat = lstatSync(join(vaultRoot, "graphify-out", "vault-graph.json"), { bigint: true });
    if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}`;
  } catch { /* Missing or unreadable graphs must not acquire a blocker. */ }
  return undefined;
}

// The original UUID belongs exclusively to the first delivery. Reminders
// share its frozen snapshot but never its temporary files or receipt.
export function vaultAttemptId(requestId: string, reminder: number): string {
  if (!validRequestId(requestId) || !Number.isInteger(reminder) || reminder < 0 || reminder > 5) {
    throw new Error("Invalid Vault extraction attempt");
  }
  return reminder === 0 ? requestId : `${requestId}.${reminder}`;
}

export function vaultEvidenceSpoolRoot(tempRoot: string, requestId: string, reminder = 0): string {
  return join(tempRoot, `codeflare-vault-evidence-${vaultAttemptId(requestId, reminder)}`);
}

const UTF8_REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

/** Bound a complete rendered value in UTF-8 bytes, including marker overhead. */
export function capRenderedBytes(text: string, maxBytes: number, marker = "... (truncated)"): string {
  const encoded = Buffer.from(text, "utf8");
  if (encoded.length <= maxBytes) return text;
  const marked = `\n${marker}`;
  const markerBytes = Buffer.byteLength(marked, "utf8");
  const includeMarker = maxBytes > markerBytes;
  const budget = Math.max(0, includeMarker ? maxBytes - markerBytes : maxBytes);
  const decoded = new TextDecoder("utf8").decode(encoded.subarray(0, budget));
  const kept = decoded.endsWith(UTF8_REPLACEMENT_CHARACTER) ? decoded.slice(0, -1) : decoded;
  return includeMarker ? `${kept.trimEnd()}${marked}` : kept;
}

export type ExtractionJob = "memory-capture" | "vault-extract";
export type ExtractionState = "missing" | "running" | "succeeded" | "failed";

export interface ActiveExtractionRequest {
  version: 1;
  requestId: string;
}

export interface MemoryCaptureRequest {
  version: 1;
  requestId: string;
  sessionId: string;
  promptCount: number;
  captureTimestamp: string;
  captureFilename: string;
  transcript: string;
  transcriptFingerprint?: string;
}

export interface VaultExtractRequest {
  version: 1;
  requestId: string;
  changedFiles: string[];
  stagedManifestHash: string;
  moreBatches?: true;
  reconcile?: true;
  archived?: Record<string, string>;
  ownerSessionId?: string;
  createdAt?: number;
}

export interface PublicExtractionRequest {
  subagent_type: ExtractionJob;
  description: string;
  prompt: string;
  run_in_background: true;
  inherit_context: false;
  thinking: "medium";
  max_turns: 7 | 10;
  model?: string;
}

export interface ExtractionTranscriptFacts {
  stopped?: true;
  stalledOut?: true;
  consecutiveStalls?: number;
  launchCount: number;
  lastVaultReminder?: number;
  giveup: boolean;
  attemptCount: number;
  pendingLaunch: boolean;
  state: ExtractionState;
}

export type ExtractionDue =
  | { kind: "launch"; reminder: 0 | 1 | 2 | 3 | 4 | 5 }
  | { kind: "giveup" }
  | { kind: "none" };

// SINGLE source of truth for vault paths that are generated/agent-owned and must NOT
// trigger vault-extract. Mirrors prompts/vault-extract-prompt.md output paths plus the
// entrypoint.sh boot-preseeded artifacts. Directory-prefix semantics: each entry matches
// the directory itself and anything beneath it.
export const VAULT_GENERATED_PREFIXES = [
  "Memory", // Hermes native recall owns these stores and recovery files.
  "Raw/Graphs",
  "graphify-out",
  ".silverbullet",
  "Library/Codeflare",
] as const;

export const VAULT_PRESEED_ROOT_FILES = new Set(["Index.md", "README.md", "CONFIG.md", "STYLES.md"]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MANIFEST_HASH_PATTERN = /^[0-9a-f]{64}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function validRequestId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function parseActiveExtractionRequest(value: unknown): ActiveExtractionRequest | undefined {
  const candidate = record(value);
  if (candidate?.version !== 1 || !validRequestId(candidate.requestId)) return undefined;
  return { version: 1, requestId: candidate.requestId };
}

export function parseMemoryCaptureRequest(value: unknown): MemoryCaptureRequest | undefined {
  const candidate = record(value);
  if (candidate?.version !== 1 || !validRequestId(candidate.requestId)) return undefined;
  const session = nonEmptyString(candidate.sessionId);
  const captureTimestamp = nonEmptyString(candidate.captureTimestamp);
  const captureFilename = nonEmptyString(candidate.captureFilename);
  const transcript = nonEmptyString(candidate.transcript);
  if (!session || !SESSION_ID_PATTERN.test(session)) return undefined;
  if (typeof candidate.promptCount !== "number" || !Number.isInteger(candidate.promptCount) || candidate.promptCount < 0) return undefined;
  if (!captureTimestamp || !captureFilename || !transcript) return undefined;
  if (captureFilename === "Archive.md" || !captureFilename.endsWith(".md") || captureFilename.includes("/") || captureFilename.includes("\\")) return undefined;
  const transcriptFingerprint = candidate.transcriptFingerprint;
  if (transcriptFingerprint !== undefined && (typeof transcriptFingerprint !== "string" || !MANIFEST_HASH_PATTERN.test(transcriptFingerprint))) return undefined;
  return {
    version: 1,
    requestId: candidate.requestId,
    sessionId: session,
    promptCount: Number(candidate.promptCount),
    captureTimestamp,
    captureFilename,
    transcript,
    ...(typeof transcriptFingerprint === "string" ? { transcriptFingerprint } : {}),
  };
}

export function parseVaultExtractRequest(value: unknown, vaultRoot?: string): VaultExtractRequest | undefined {
  const candidate = record(value);
  if (candidate?.version !== 1 || !validRequestId(candidate.requestId)) return undefined;
  if (!Array.isArray(candidate.changedFiles) || candidate.changedFiles.some((path) => typeof path !== "string" || !isAbsolute(path) || !/\.md$/i.test(path))) return undefined;
  if (new Set(candidate.changedFiles).size !== candidate.changedFiles.length
    || candidate.changedFiles.some(path => path.includes("\0") || path.endsWith("/")
      || path !== normalize(path) || (vaultRoot !== undefined && isVaultExcludedPath(vaultRoot, path)))) return undefined;
  const archived = record(candidate.archived);
  if (candidate.archived !== undefined && (!archived || !Object.keys(archived).length
    || Object.entries(archived).some(([name, hash]) => !/^\d{4}-\d{2}-\d{2}T[\w.+-]+\.md$/.test(name)
      || typeof hash !== "string" || !MANIFEST_HASH_PATTERN.test(hash)))) return undefined;
  const stagedManifestHash = nonEmptyString(candidate.stagedManifestHash);
  if (!stagedManifestHash || !MANIFEST_HASH_PATTERN.test(stagedManifestHash)) return undefined;
  const ownerSessionId = candidate.ownerSessionId === undefined
    ? undefined
    : nonEmptyString(candidate.ownerSessionId);
  if (candidate.ownerSessionId !== undefined && (!ownerSessionId || !SESSION_ID_PATTERN.test(ownerSessionId))) return undefined;
  const createdAt = candidate.createdAt === undefined ? undefined : candidate.createdAt;
  if (createdAt !== undefined && (typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt < 0)) return undefined;
  return {
    version: 1,
    requestId: candidate.requestId,
    changedFiles: [...candidate.changedFiles].sort(),
    stagedManifestHash,
    ...(candidate.reconcile === true ? { reconcile: true as const } : {}),
    ...(candidate.moreBatches === true ? { moreBatches: true as const } : {}),
    ...(archived ? { archived: archived as Record<string, string> } : {}),
    ...(ownerSessionId ? { ownerSessionId } : {}),
    ...(typeof createdAt === "number" ? { createdAt } : {}),
  };
}

const GRAPHIFY_FILE_TYPES = new Set(["code", "document", "concept"]);
const GRAPHIFY_RELATIONS = new Set(["contains", "references", "conceptually_related_to", "cites"]);
const GRAPHIFY_HYPEREDGE_RELATIONS = new Set(["form", "implement", "participate_in"]);
const GRAPHIFY_CONFIDENCE = new Set(["EXTRACTED", "INFERRED"]);

export const GRAPHIFY_NODE_METADATA = ["source_location", "source_url", "captured_at", "author", "contributor"] as const;

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function graphifyRecordIssue(group: string, index: number, item: unknown): string | undefined {
  const row = record(item);
  const path = `${group}[${index}]`;
  if (!row) return `${path}: expected an object`;
  for (const key of group === "edges" ? ["source", "target"] : ["id", "label"]) {
    if (!nonEmptyString(row[key])) return `${path}.${key}: expected a nonempty string`;
  }
  const concept = group === "nodes" && row.file_type === "concept";
  if (!nonEmptyString(row.source_file) && !(concept && row.source_file === null)) {
    return `${path}.source_file: expected ${concept ? "a nonempty string or null" : "a nonempty string"}`;
  }
  if (group === "nodes") {
    if (typeof row.file_type !== "string" || !GRAPHIFY_FILE_TYPES.has(row.file_type)) return `${path}.file_type: unsupported file type`;
    for (const key of GRAPHIFY_NODE_METADATA) {
      if (row[key] !== null && typeof row[key] !== "string") return `${path}.${key}: expected a string or null`;
    }
    return undefined;
  }
  const relations = group === "edges" ? GRAPHIFY_RELATIONS : GRAPHIFY_HYPEREDGE_RELATIONS;
  if (typeof row.relation !== "string" || !relations.has(row.relation)) return `${path}.relation: unsupported relation`;
  if (typeof row.confidence !== "string" || !GRAPHIFY_CONFIDENCE.has(row.confidence)) return `${path}.confidence: unsupported confidence`;
  if (!finiteNumber(row.confidence_score) || row.confidence_score < 0 || row.confidence_score > 1) {
    return `${path}.confidence_score: expected a number from 0 to 1`;
  }
  if (group === "edges") {
    if (row.source_location !== null && typeof row.source_location !== "string") return `${path}.source_location: expected a string or null`;
    if (!finiteNumber(row.weight) || row.weight <= 0) return `${path}.weight: expected a positive number`;
  } else if (!Array.isArray(row.nodes) || !row.nodes.length || row.nodes.some(node => !nonEmptyString(node))) {
    return `${path}.nodes: expected a nonempty array of node IDs`;
  }
  return undefined;
}

/** Strict for both worker preparation and root receipts. Report only schema-owned names and indices. */
export function graphifyExtractionIssue(value: unknown): string | undefined {
  const chunk = record(value);
  if (!chunk) return "chunk: expected an object";
  for (const key of ["input_tokens", "output_tokens"]) {
    const count = chunk[key];
    if (!finiteNumber(count) || count < 0) return `${key}: expected a nonnegative number`;
  }
  for (const group of ["nodes", "edges", "hyperedges"]) {
    const rows = chunk[group];
    if (!Array.isArray(rows)) return `${group}: expected an array`;
    for (const [index, item] of rows.entries()) {
      const issue = graphifyRecordIssue(group, index, item);
      if (issue) return issue;
    }
  }
  return undefined;
}

export function isGraphifyExtractionChunk(value: unknown): boolean {
  return graphifyExtractionIssue(value) === undefined;
}

export function parseSessionEntries(content: string): any[] {
  const entries: any[] = [];
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch { /* keep valid entries around malformed lines */ }
  }
  return entries;
}

export function buildPublicExtractionRequest(input: {
  job: ExtractionJob;
  requestId: string;
  promptFile: string;
  varsFile: string;
  reminder?: number;
  model?: string;
}): PublicExtractionRequest {
  const model = input.model?.trim();
  return {
    subagent_type: input.job,
    description: input.job === "memory-capture" ? "Capture session memory" : "Extract changed Vault notes",
    prompt: [
      `CODEFLARE_EXTRACTION_REQUEST=${input.requestId}`,
      `PROMPT_FILE=${input.promptFile}`,
      `VARS_FILE=${input.varsFile}`,
      ...(input.job === "memory-capture"
        ? ["VARS_FILE contains the transcript inline; there is no INPUT_FILE or separate transcript file."]
        : [`VAULT_ATTEMPT_ID=${vaultAttemptId(input.requestId, input.reminder ?? 0)}`]),
      "Run the deployed Pi extraction contract end to end.",
    ].join("\n"),
    run_in_background: true,
    inherit_context: false,
    thinking: "medium",
    max_turns: input.job === "memory-capture" ? MEMORY_CAPTURE_MAX_TURNS : EXTRACTION_MAX_TURNS,
    ...(model ? { model } : {}),
  };
}

function markerLine(requestId: string): string {
  return `CODEFLARE_EXTRACTION_REQUEST=${requestId}`;
}

function hasExactMarker(prompt: unknown, requestId: string): boolean {
  return typeof prompt === "string" && prompt.split(/\r?\n/).includes(markerLine(requestId));
}

export function buildPublicTranscriptTrimRequest(input: { requestId: string; promptFile: string; varsFile: string }) {
  return {
    subagent_type: "transcript-trim" as const,
    description: "Maintain active session transcript",
    prompt: [markerLine(input.requestId), `PROMPT_FILE=${input.promptFile}`, `VARS_FILE=${input.varsFile}`,
      "Call transcript_trim once with operation: trim.",
      "This is the scoped worker; do not call the parent-only request operation. Report the verified persisted result."].join("\n"),
    run_in_background: true as const,
    inherit_context: false as const,
  };
}

function publicRequestMatches(value: unknown, requestId: string, job: ExtractionJob | "transcript-trim"): boolean {
  const request = record(value);
  if (job === "transcript-trim") return request?.subagent_type === job
    && request.run_in_background === true && request.inherit_context === false
    && request.model === undefined && request.thinking === undefined && request.max_turns === undefined
    && hasExactMarker(request.prompt, requestId);
  return request?.subagent_type === job
    && request.run_in_background === true
    && request.inherit_context === false
    && request.thinking === "medium"
    && (request.max_turns === EXTRACTION_MAX_TURNS
      || (job === "memory-capture" && request.max_turns === MEMORY_CAPTURE_MAX_TURNS))
    && hasExactMarker(request.prompt, requestId);
}

function launchItems(entry: any): any[] {
  return entry?.type === "custom_message"
    && entry?.customType === "background-extraction-launch"
    && Array.isArray(entry?.details?.items)
    ? entry.details.items
    : [];
}

function giveupItems(entry: any): any[] {
  return entry?.type === "custom_message"
    && entry?.customType === "background-extraction-giveup"
    && Array.isArray(entry?.details?.items)
    ? entry.details.items
    : [];
}

function toolCallParts(entry: any): any[] {
  const content = entry?.message?.role === "assistant" ? entry.message.content : undefined;
  return Array.isArray(content) ? content.filter((part) => part?.type === "toolCall") : [];
}

function notificationFacts(entry: any): { toolUseId: string; status: string } | undefined {
  if (entry?.type !== "custom_message" || entry?.customType !== "subagent-notification" || typeof entry?.content !== "string") return undefined;
  const toolUseId = entry.content.match(/<tool-use-id>([^<]+)<\/tool-use-id>/)?.[1]?.trim();
  const status = entry.content.match(/<status>([^<]+)<\/status>/)?.[1]?.trim();
  return toolUseId && status ? { toolUseId, status } : undefined;
}

function isCompletedNotification(status: string | undefined): boolean {
  return status === "Done" || status === "Completed" || status === "Wrapped up (turn limit)"
    || status === "Wrapped up (reached turn limit)" || status === "Wrapped up (after turn-budget warning)";
}

export function extractionTranscriptFacts(input: {
  entries: any[];
  requestId: string;
  job: ExtractionJob | "transcript-trim";
  now: number;
  stallOffset?: number;
  successQualifies: (reminder: number) => boolean;
}): ExtractionTranscriptFacts {
  const launches = input.entries.flatMap((entry, index) => launchItems(entry).filter((item) => (
    item?.requestId === input.requestId
      && item?.jobType === input.job
      && Number.isInteger(item?.reminder)
      && item.reminder >= 0
      && item.reminder <= 5
      && publicRequestMatches(item?.request, input.requestId, input.job)
  )).map(item => ({ index, reminder: item.reminder, payload: JSON.stringify(item.request) })));
  const launchCount = launches.length;
  const giveup = input.entries.some((entry) => giveupItems(entry).some((item) => (
    item?.requestId === input.requestId && item?.jobType === input.job
  )));

  const calls: Array<{ id: string; arguments: { prompt: string } }> = [];
  // Retrieval consumes the announcement. Index exact receipts first because a
  // fast worker can settle before the launch tool batch enters the transcript.
  const launchesByAgent = new Map<string, string>();
  const pulls = new Map<string, string>();
  for (const [index, entry] of input.entries.entries()) {
    const message = entry?.type === "message" ? entry.message : undefined;
    const details = message?.details;
    if (message?.role === "toolResult" && message.toolName === "subagent" && !message.isError
      && details?.status === "background" && details.subagentType === input.job
      && typeof details.agentId === "string" && details.agentId && calls.some(call => call.id === message.toolCallId)) {
      launchesByAgent.set(details.agentId, message.toolCallId);
    }
    for (const part of toolCallParts(entry)) {
      if (part.name === "get_subagent_result" && typeof part.id === "string" && typeof part.arguments?.agent_id === "string") {
        pulls.set(part.id, part.arguments.agent_id);
      }
      if (typeof part?.id !== "string" || !part.id || part.name !== "subagent"
        || !publicRequestMatches(part.arguments, input.requestId, input.job)) continue;
      const payload = JSON.stringify(part.arguments);
      if (input.job === "vault-extract") {
        // Vault has one pending delivery at a time. Only its first subsequent
        // exact call can consume it; a replay cannot spend another reminder.
        const pending = launches[calls.length];
        if (!pending || index <= pending.index || pending.payload !== payload) continue;
      } else if (!launches.some(launch => launch.payload === payload)) continue;
      calls.push({ id: part.id, arguments: part.arguments });
    }
  }
  const pendingLaunch = launchCount > calls.length;
  const backgroundCalls = new Set(launchesByAgent.values());
  const notifications = new Map<string, string>();
  for (const entry of input.entries) {
    const notification = notificationFacts(entry);
    if (notification) notifications.set(notification.toolUseId, notification.status);
    const message = entry?.type === "message" && entry.message?.role === "toolResult" ? entry.message : undefined;
    const details = message?.details;
    // Pi reports a refused spawn as text or a thrown tool error with empty
    // details. Neither supersedes an actual background receipt or user stop.
    if (message?.toolName === "subagent" && !details?.agentId && !details?.status
      && !notifications.has(message.toolCallId) && !backgroundCalls.has(message.toolCallId)
      && (message.isError === true || (!details && message.content?.length === 1
        && message.content[0]?.type === "text" && typeof message.content[0].text === "string"
        && message.content[0].text.trim() && !/^Agent ID:/m.test(message.content[0].text)))) {
      notifications.set(message.toolCallId, "Failed");
    }
    const native = entry?.type === "custom" && entry.customType === "subagents:record" && entry.data?.type === input.job
      && Number.isFinite(entry.data.completedAt);
    const retrieved = message?.toolName === "get_subagent_result" && !message.isError && details?.displayName === input.job
      && pulls.get(message.toolCallId) === details.agentId;
    if (!native && !retrieved) continue;
    const outcome = native ? entry.data : details;
    const id = launchesByAgent.get(native ? outcome.id : outcome.agentId);
    if (!id || notifications.has(id)) continue;
    switch (outcome.status) {
      case "completed": notifications.set(id, "Done"); break;
      case "stopped": notifications.set(id, "Stopped"); break;
      case "aborted": notifications.set(id, "Aborted (turn limit reached, output may be incomplete)"); break;
      case "error": notifications.set(id, `Error: ${outcome.error ?? "unknown"}`); break;
    }
  }

  let succeeded = false;
  let running = false;
  let consecutiveStalls = input.stallOffset ?? 0;
  for (const call of calls) {
    const status = notifications.get(call.id);
    consecutiveStalls = status?.startsWith("Error: Watchdog timeout:") ? consecutiveStalls + 1 : 0;
    if (isCompletedNotification(status)) {
      const launch = launches.at(-1)!;
      if (input.job === "vault-extract") {
        if (call !== calls.at(-1) || pendingLaunch || launch.reminder !== calls.length - 1) continue;
        // Pre-upgrade launches shared one path. Only an unambiguous initial
        // delivery can qualify without an explicit attempt identifier.
        const markers = call.arguments.prompt.split(/\r?\n/).filter((line: string) => line.startsWith("VAULT_ATTEMPT_ID="));
        const expected = `VAULT_ATTEMPT_ID=${vaultAttemptId(input.requestId, launch.reminder)}`;
        if (markers.length === 0 ? launch.reminder !== 0 : markers.length !== 1 || markers[0] !== expected) continue;
      }
      if (input.successQualifies(launch.reminder)) succeeded = true;
    }
    // A deadline requests cancellation; elapsed time cannot prove the worker exited.
    if (status === undefined) running = true;
  }

  const state: ExtractionState = succeeded
    ? "succeeded"
    : running
      ? "running"
      : calls.length > 0
        ? "failed"
        : "missing";
  const stopped = calls.some(call => {
    const status = notifications.get(call.id) ?? "";
    // Legacy memory workers reported Aborted on retryable turn exhaustion.
    return /^(Stopped(?: \(user request\)| before starting)?|Cancelled|Canceled)$/i.test(status)
      || (input.job !== "memory-capture" && /^Aborted$/i.test(status));
  });
  return {
    launchCount, giveup, attemptCount: calls.length, pendingLaunch, state,
    ...(input.job === "vault-extract" && launchCount ? { lastVaultReminder: launches[launchCount - 1].reminder } : {}),
    ...(stopped ? { stopped: true as const } : {}),
    ...(input.job === "transcript-trim" && consecutiveStalls ? { consecutiveStalls } : {}),
    ...(consecutiveStalls >= 3 ? { stalledOut: true as const } : {}),
  };
}

/** Trim-only recovery: a later completed turn proves delivery was consumed. A
 * marker-associated native call still in flight must never be duplicated, even
 * when its altered arguments cannot qualify as the authorized exact request. */
export function transcriptTrimLaunchNeedsRecovery(entries: any[], requestId: string, now: number): boolean {
  let delivered = -1;
  for (let index = entries.length - 1; index >= 0; index--) {
    if (launchItems(entries[index]).some(item => item?.requestId === requestId
      && item?.jobType === "transcript-trim" && publicRequestMatches(item.request, requestId, "transcript-trim"))) {
      delivered = index;
      break;
    }
  }
  if (delivered < 0 || !entries.slice(delivered + 1).some(entry => entry?.type === "message"
    && entry.message?.role === "assistant" && entry.message.stopReason === "stop"
    && Array.isArray(entry.message.content) && !entry.message.content.some((block: any) => block?.type === "toolCall"))) return false;
  const notifications = new Map<string, string>();
  for (const entry of entries) {
    const notification = notificationFacts(entry);
    if (notification) notifications.set(notification.toolUseId, notification.status);
  }
  return !entries.some(entry => toolCallParts(entry).some(call => {
    if (call.name !== "subagent" || !hasExactMarker(call.arguments?.prompt, requestId)) return false;
    const status = notifications.get(call.id);
    if (isCompletedNotification(status) || ["Failed", "Aborted", "Cancelled", "Canceled", "Error", "Timed out"].includes(status ?? "")) return false;
    const timestamp = Date.parse(String(entry.timestamp ?? ""));
    return !Number.isFinite(timestamp) || now - timestamp < EXTRACTION_RUNNING_TTL_MS;
  }));
}

export function extractionDue(facts: ExtractionTranscriptFacts): ExtractionDue {
  if (facts.stopped || facts.giveup || facts.pendingLaunch || facts.state === "running" || facts.state === "succeeded") return { kind: "none" };
  if (!facts.stalledOut && facts.attemptCount < 6) return { kind: "launch", reminder: facts.attemptCount as 0 | 1 | 2 | 3 | 4 | 5 };
  return { kind: "giveup" };
}

export function isChildSessionHeader(header: unknown): boolean {
  const candidate = record(header);
  return typeof candidate?.parentSession === "string" && candidate.parentSession.length > 0;
}

export function isChildSessionFirstLine(firstLine: string | undefined): boolean {
  if (!firstLine) return false;
  try {
    const parsed = JSON.parse(firstLine);
    return parsed?.type === "session" && isChildSessionHeader(parsed);
  } catch {
    return false;
  }
}

export function isVaultExcludedPath(vaultRoot: string, path: string): boolean {
  const rel = relative(vaultRoot, path).split(sep).join("/");
  if (!rel || rel.startsWith("..")) return true;
  if (rel === "Raw/Sessions/Archive.md") return true;
  if (rel.startsWith("Raw/Sessions/") && !/^Raw\/Sessions\/[^./][^/]*\.md$/.test(rel)) return true;
  if (VAULT_PRESEED_ROOT_FILES.has(rel)) return true;
  return VAULT_GENERATED_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
}

// A cheap invalidation key for reviewed documents. Never follow a link out
// of the Vault, even when rechecking an untrusted persisted blocker.
export function vaultCandidateRevision(root: string, path: string): string {
  if (!path.startsWith(root + sep) || path.includes("\0") || !/\.md$/i.test(path)
    || isVaultExcludedPath(root, path)) return "excluded";
  try {
    let current = root;
    for (const part of path.slice(root.length + 1).split(sep)) {
      if (!part || part === "." || part === "..") return "excluded";
      current = join(current, part);
      const stat = lstatSync(current, { bigint: true });
      if (stat.isSymbolicLink()) return "link";
      if (current === path && stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}`;
    }
  } catch { /* Recheck when an unavailable document is restored. */ }
  return "unavailable";
}

export const VAULT_MANIFEST_VERSION = 1;
export const VAULT_MANIFEST_RELPATH = "graphify-out/vault-extract-manifest.json";

export interface VaultManifest {
  version: number;
  files: Record<string, string>;
}

export function parseVaultManifest(text: string | null | undefined): VaultManifest {
  if (!text) return { version: VAULT_MANIFEST_VERSION, files: {} };
  try {
    const blob = JSON.parse(text) as { version?: unknown; files?: unknown };
    const files: Record<string, string> = {};
    if (blob && typeof blob.files === "object" && blob.files) {
      for (const [key, value] of Object.entries(blob.files as Record<string, unknown>)) {
        if (typeof value === "string") files[key] = value;
      }
    }
    return { version: typeof blob.version === "number" ? blob.version : VAULT_MANIFEST_VERSION, files };
  } catch {
    return { version: VAULT_MANIFEST_VERSION, files: {} };
  }
}

export function vaultManifestChanges(current: Record<string, string>, manifest: VaultManifest): string[] {
  return Object.entries(current)
    .filter(([path, hash]) => manifest.files[path] !== hash)
    .map(([path]) => path)
    .sort();
}

// The scanner hands over this scan's fresh hash map for staging. Never mutate
// committed hashes: only the root can promote a verified batch.
export function selectVaultBatch(
  vaultRoot: string, hashes: Record<string, string>, sizes: ReadonlyMap<string, number>,
  committed: VaultManifest, hasArchive: boolean,
) {
  const delta = vaultManifestChanges(hashes, committed);
  // Do not open the archive on the interactive path. The extraction worker
  // verifies the removed captures against its authoritative entry hashes.
  const removed: Record<string, string> = {};
  if (hasArchive) {
    for (const [key, hash] of Object.entries(committed.files)) {
      if (!sizes.has(key) && /^Raw\/Sessions\/\d{4}-\d{2}-\d{2}T[\w.+-]+\.md$/.test(key)) {
        removed[key.slice("Raw/Sessions/".length)] = hash;
      }
    }
  }
  const archived = Object.keys(removed).length ? removed : undefined;
  const changedFiles: string[] = [];
  // Bound the semantic response, not just the five-page evidence window.
  // Archive relocation needs only a receipt, never a large note extraction.
  let remaining = VAULT_BATCH_BYTES;
  let smallest: { key: string; cost: number; hash: string } | undefined;
  for (const key of delta) {
    const path = join(vaultRoot, key);
    const cost = Buffer.byteLength(JSON.stringify(path)) + 256
      + (/\.(?:md|txt|json|yaml|yml)$/i.test(key) ? sizes.get(key)! : 0);
    if (cost > VAULT_BATCH_BYTES && (!smallest || cost < smallest.cost)) smallest = { key, cost, hash: hashes[key] };
    if (!archived && changedFiles.length < 4 && cost <= remaining) {
      changedFiles.push(path);
      remaining -= cost;
    } else if (Object.hasOwn(committed.files, key)) {
      hashes[key] = committed.files[key];
    } else {
      delete hashes[key];
    }
  }
  // Once fitting work has drained, let the worker apply its exact page limit
  // to one large file. A rejected file stays subject to the normal retry cap.
  if (!changedFiles.length && !archived && smallest) {
    changedFiles.push(join(vaultRoot, smallest.key));
    hashes[smallest.key] = smallest.hash;
  }
  const reconcile = !archived && Object.keys(committed.files).some(key => /\.md$/i.test(key) && !sizes.has(key));
  return { hashes, changedFiles, reconcile, more: changedFiles.length < delta.length, archived };
}

export function buildVaultManifest(current: Record<string, string>): VaultManifest {
  return {
    version: VAULT_MANIFEST_VERSION,
    files: Object.fromEntries(Object.keys(current).sort().map((path) => [path, current[path]])),
  };
}

export function sessionId(ctx: any): string {
  return String(ctx?.sessionManager?.getSessionId?.() ?? process.ppid).replace(/[^A-Za-z0-9_-]+/g, "_");
}

export function messageRole(message: any): string {
  return message?.role ?? message?.message?.role ?? "unknown";
}

export function messageText(message: any): string {
  const raw = message?.content ?? message?.message?.content ?? "";
  if (typeof raw === "string") return raw.trim();
  if (!Array.isArray(raw)) return "";
  return raw
    .filter((block: any) => (block?.type ?? "text") === "text" && typeof block?.text === "string")
    .map((block: any) => block.text)
    .join("\n")
    .trim();
}

export function isSyntheticPrompt(prompt: string): boolean {
  const text = prompt.trim();
  return !text
    || text.startsWith("<task-notification>")
    || text.startsWith("Agent(")
    || text.startsWith("PROMPT_FILE=")
    || text.startsWith("[silent]")
    || text.startsWith("[codeflare-extraction]")
    || (text.startsWith("## Extraction jobs ready") && text.includes("\n<extraction-items-json>\n"));
}

export function isRealUserPrompt(message: any): boolean {
  return messageRole(message) === "user" && !isSyntheticPrompt(messageText(message));
}

export function realUserPromptCount(messages: any[]): number {
  return messages.filter(isRealUserPrompt).length;
}

/** Hash prompt boundaries and text only: extraction/tool lifecycle never changes this prefix. */
export function realUserPromptFingerprint(messages: any[], promptCount: number): string {
  const prefix = messages.filter(isRealUserPrompt).slice(0, promptCount).map(messageText);
  return createHash("sha256").update(JSON.stringify(prefix)).digest("hex");
}

export function withCurrentPrompt(messages: any[], prompt: string): any[] {
  const text = prompt.trim();
  if (isSyntheticPrompt(text)) return messages;
  const lastRealUser = [...messages].reverse().find(isRealUserPrompt);
  if (lastRealUser && messageText(lastRealUser) === text) return messages;
  return [...messages, { role: "user", content: text }];
}

// Truncation drops whatever sat past the cap, and what sits there is often the
// turn conclusion: the REQ a change closed, the ADR it cited, the SHA it landed
// as. Those must be verbatim (AD58) and are what a later graph query searches
// on, so the cap is allowed to cost prose but never a citation. Sorted and
// deduped to match the Claude prefilter's jq `unique`, so both runtimes emit
// the same rescue line for the same turn.
const CITATION = /REQ-[A-Z]+-\d+|AD\d+|#\d{2,}|\b[0-9a-f]{7,40}\b/g;

function citations(text: string): string[] {
  return [...new Set(text.match(CITATION) ?? [])].sort();
}

// The rescue list is bounded because it is appended AFTER the per-turn cap, so
// an unbounded one would make that cap meaningless: a turn carrying a pasted
// `git log --format=%H` has thousands of distinct hashes, and the resulting
// line can exceed the whole payload budget on its own. selectTurns costs a turn
// at its post-rescue length and stops at the first turn that does not fit, so
// one such turn arriving newest would skip the entire user pass and drop every
// prompt in the window.
export const MEMORY_CAPTURE_MAX_RESCUED_REFS = 50;

export function capTurn(text: string, max = MEMORY_CAPTURE_MAX_TURN_CHARS): string {
  if (text.length <= max) return text;
  const kept = text.slice(0, max);
  const inKept = new Set(citations(kept));
  const lost = citations(text).filter((citation) => !inKept.has(citation))
    .slice(0, MEMORY_CAPTURE_MAX_RESCUED_REFS);
  return lost.length > 0 ? `${kept}\n[refs dropped in truncation: ${lost.join(", ")}]` : kept;
}

// The capture trigger counts real user prompts (20); the payload ceiling used to
// count messages (40). The two units convert at a rate that swings with how
// agentic the window was -- measured, ~2.5 messages per prompt on a light
// session and ~25 on a heavy one -- so a message count either sat idle or cut a
// 20-prompt window down to a suffix of its prompts, permanently: the prompt
// counter advances whether or not the slice kept everything.
//
// Budget characters instead, which is what the payload actually costs, and spend
// them on user prompts before assistant turns. The prompts are what the window
// is defined by; the assistant turns elaborate on them. Both passes run
// newest-first and stop at the first turn that does not fit, so the result is a
// suffix per role and the budget is a hard ceiling even when the prompts alone
// would exceed it.
export function selectTurns<T extends { role: string; text: string }>(
  turns: T[],
  budget = MEMORY_CAPTURE_MAX_TOTAL_CHARS,
): T[] {
  const keep = new Set<number>();
  let spent = 0;
  for (const role of ["user", "assistant"]) {
    for (let index = turns.length - 1; index >= 0; index--) {
      if (turns[index].role !== role) continue;
      // Charge the exact rendered unit, including its role heading and the
      // separator compactMessages emits. Buffer.byteLength closes the
      // multibyte bypass left by UTF-16 string length.
      const cost = Buffer.byteLength(`## ${turns[index].role}\n${turns[index].text}\n\n`, "utf8");
      if (spent + cost > budget) break;
      spent += cost;
      keep.add(index);
    }
  }
  return turns.filter((_, index) => keep.has(index));
}

export function compactMessages(messages: any[], afterRealUserCount = 0): string {
  const turns: { role: string; text: string }[] = [];
  let realUserCount = 0;
  let includeFollowingTurns = afterRealUserCount === 0;
  for (const message of messages) {
    const role = messageRole(message);
    let includeCurrent = includeFollowingTurns;
    if (role === "user" && isRealUserPrompt(message)) {
      realUserCount += 1;
      includeCurrent = realUserCount > afterRealUserCount;
      includeFollowingTurns = realUserCount >= afterRealUserCount;
    }
    if (!includeCurrent || (role !== "user" && role !== "assistant")) continue;
    const text = messageText(message);
    if (!text || (role === "user" && isSyntheticPrompt(text))) continue;
    turns.push({ role, text: capTurn(text) });
  }
  return selectTurns(turns).map((turn) => `## ${turn.role}\n${turn.text}`).join("\n\n");
}

export function parseSessionMessages(content: string): any[] {
  return parseSessionEntries(content)
    .filter((entry) => entry?.type === "message" && entry.message)
    .map((entry) => entry.message);
}

function formatCaptureTimestamp(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  const offsetName = value("timeZoneName");
  const offset = offsetName === "GMT"
    ? "+0000"
    : offsetName.replace(/^GMT([+-]\d{2}):(\d{2})$/, "$1$2");
  if (!/^[+-]\d{4}$/.test(offset)) throw new Error(`Unsupported timezone offset: ${offsetName}`);
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}-${value("minute")}-${value("second")}${offset}`;
}

export function captureTimestamp(tz?: string): string {
  const now = new Date();
  try {
    return formatCaptureTimestamp(now, tz ?? "UTC");
  } catch {
    return formatCaptureTimestamp(now, "UTC");
  }
}

export function captureFilenameAt(timestamp: string, sid: string): string {
  return `${timestamp}-${sid.slice(-8)}.md`;
}

export function captureFilename(sid: string, tz?: string): string {
  return captureFilenameAt(captureTimestamp(tz), sid);
}

export function isResumedSession(counterFileExists: boolean, messageCount: number): boolean {
  return !counterFileExists && messageCount > 1;
}

export function shouldCapture(delta: number): boolean {
  return delta >= MEMORY_EVERY_N_PROMPTS;
}

export function shouldCheckVault(previousCount: number, currentCount: number): boolean {
  return Math.floor(currentCount / VAULT_EVERY_N_PROMPTS)
    > Math.floor(previousCount / VAULT_EVERY_N_PROMPTS);
}

export function isFirstMessage(counterFileExists: boolean, messageCount: number): boolean {
  return !counterFileExists && messageCount === 1;
}

export default function () {
  // Helper module only; loaded by Pi extension scanner as a no-op extension.
}
