/**
 * Codeflare Pi memory/Vault extraction.
 *
 * The root session owns durable extraction requests and high-water state. Background
 * agents only produce notes and request receipts and report native completion.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { registerActiveSessionTranscriptTrimming, type TranscriptTrimIdentity } from "./active-session-transcript-trimming";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  buildPublicExtractionRequest,
  captureFilenameAt,
  EXTRACTION_RUNNING_TTL_MS,
  captureTimestamp,
  compactMessages,
  extractionDue,
  extractionTranscriptFacts,
  isChildSessionFirstLine,
  isChildSessionHeader,
  isFirstMessage,
  isRealUserPrompt,
  isGraphifyExtractionChunk,
  vaultGraphRevision,
  vaultCandidateRevision,
  withVaultClaim,
  vaultAttemptId,
  vaultEvidenceSpoolRoot,
  isResumedSession,
  isSyntheticPrompt,
  MEMORY_EVERY_N_PROMPTS,
  parseActiveExtractionRequest,
  parseMemoryCaptureRequest,
  parseSessionEntries,
  parseVaultExtractRequest,
  realUserPromptCount,
  realUserPromptFingerprint,
  sessionId,
  shouldCapture,
  vaultManifestChanges,
  withCurrentPrompt,
  type ActiveExtractionRequest,
  type ExtractionJob,
  type MemoryCaptureRequest,
  type PublicExtractionRequest,
  type VaultExtractRequest,
} from "./memory-vault-helpers";
import { activateRegisteredTools, type ToolActivationPi } from "./capability-helpers";
import {
  collectVaultFileHashes,
  commitVaultManifestTo,
  promoteVaultManifest,
  readVaultManifest,
  writeVaultManifest,
} from "./vault-manifest-fs";

export interface MemoryVaultPaths {
  vaultRoot: string;
  cacheDir: string;
  memoryCounterDir: string;
  memoryPromptFile: string;
  vaultPromptFile: string;
  vaultManifestFile: string;
  vaultInitializationFile: string;
  vaultMarkerFile: string;
}

export interface MemoryVaultDependencies {
  paths: MemoryVaultPaths;
  now(): number;
  randomUUID(): string;
}

export interface MemoryVaultPi extends ToolActivationPi {
  events?: { emit(event: string, data: any): void };
  on(event: string, handler: (event: any, ctx: any) => void | Promise<void>): void;
  sendMessage(
    message: {
      customType: string;
      content: string;
      display: boolean;
      details: { items: Array<Record<string, unknown>> };
    },
    options: { deliverAs: "followUp"; triggerTurn: boolean },
  ): void;
}

const USER_HOME = "/home/user";
const VAULT_ROOT = join(USER_HOME, "Vault");
const CACHE_DIR = join(USER_HOME, ".cache", "codeflare-hooks");
const MEMORY_COUNTER_DIR = "/tmp/.memory-counter";
const PROMPTS_DIR = join(USER_HOME, ".pi", "agent", "prompts");

const defaultDependencies: MemoryVaultDependencies = {
  paths: {
    vaultRoot: VAULT_ROOT,
    cacheDir: CACHE_DIR,
    memoryCounterDir: MEMORY_COUNTER_DIR,
    memoryPromptFile: join(PROMPTS_DIR, "memory-agent-prompt.md"),
    vaultPromptFile: join(PROMPTS_DIR, "vault-extract-prompt.md"),
    vaultManifestFile: join(VAULT_ROOT, "graphify-out", "vault-extract-manifest.json"),
    vaultInitializationFile: join(VAULT_ROOT, "graphify-out", "vault-extract-initialized"),
    vaultMarkerFile: join(CACHE_DIR, "vault-extract.last"),
  },
  now: () => Date.now(),
  randomUUID,
};

interface ActiveMemoryRequest {
  pointer: ActiveExtractionRequest;
  request: MemoryCaptureRequest;
  executionPath: string;
}

interface ActiveVaultRequest {
  damagedSnapshot?: string;
  pointer: ActiveExtractionRequest;
  request: VaultExtractRequest;
  executionPath: string;
}

function ensureDirs(paths: MemoryVaultPaths): void {
  mkdirSync(paths.cacheDir, { recursive: true });
  mkdirSync(paths.memoryCounterDir, { recursive: true });
  mkdirSync(join(paths.vaultRoot, "Raw", "Sessions"), { recursive: true });
  mkdirSync(join(paths.vaultRoot, "Notes"), { recursive: true });
  mkdirSync(join(paths.vaultRoot, "graphify-out"), { recursive: true });
}

function isChildSession(ctx: any, history = () => readSessionHistory(ctx)): boolean {
  try {
    const header = ctx?.sessionManager?.getHeader?.();
    if (header) return isChildSessionHeader(header);
  } catch { /* fall through to persisted header */ }
  return isChildSessionFirstLine(history().split("\n", 1)[0]);
}

function counterPath(paths: MemoryVaultPaths, session: string): string {
  return join(paths.memoryCounterDir, `${session}.count`);
}

interface MemoryProgress {
  promptCount: number;
  transcriptFingerprint?: string;
  captureFilename?: string;
  captureTimestamp?: string;
}

function progressPath(paths: MemoryVaultPaths, session: string): string {
  return join(paths.memoryCounterDir, `${session}.progress.json`);
}

function readMemoryProgress(paths: MemoryVaultPaths, session: string, promptCount: number): MemoryProgress | undefined {
  const value = readJson(progressPath(paths, session)) as Partial<MemoryProgress> | undefined;
  if (value?.promptCount !== promptCount || typeof value.transcriptFingerprint !== "string"
    || !/^[0-9a-f]{64}$/.test(value.transcriptFingerprint)) return undefined;
  return { promptCount, transcriptFingerprint: value.transcriptFingerprint };
}

function captureInstant(value: string): number {
  const normalized = value.replace(/^"(.*)"$/, "$1")
    .replace(/T(\d{2})-(\d{2})-(\d{2})([+-]\d{2})(\d{2})$/, "T$1:$2:$3$4:$5");
  const instant = Date.parse(normalized);
  return Number.isFinite(instant) ? instant : 0;
}

// Restore the latest capture, not the largest count from a previous transcript epoch.
function latestCapturedPromptCount(paths: MemoryVaultPaths, session: string, matching?: MemoryProgress): MemoryProgress {
  const sessionsDir = join(paths.vaultRoot, "Raw", "Sessions");
  let latest: MemoryProgress = { promptCount: 0 };
  let latestInstant = -Infinity;
  let latestName = "";
  try {
    for (const name of readdirSync(sessionsDir)) {
      if (!name.endsWith(".md")) continue;
      let frontmatter: string;
      try {
        frontmatter = readFileSync(join(sessionsDir, name), "utf8").slice(0, 2048)
          .match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
      } catch { continue; }
      const capturedSession = frontmatter.match(/^session_id:[ \t]*(\S+)[ \t]*$/m)?.[1];
      const capturedCount = Number(frontmatter.match(/^captured_prompt_count:[ \t]*(\d+)[ \t]*$/m)?.[1]);
      if (capturedSession !== session || !Number.isSafeInteger(capturedCount) || capturedCount < 0) continue;
      const timestamp = frontmatter.match(/^captured_at:[ \t]*(.+)$/m)?.[1]?.trim()
        ?? name.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}[+-]\d{4})/)?.[1] ?? "";
      const instant = captureInstant(timestamp);
      if (instant < latestInstant || (instant === latestInstant && name <= latestName)) continue;
      const transcriptFingerprint = frontmatter.match(/^captured_prompt_fingerprint:[ \t]*([0-9a-f]{64})[ \t]*$/m)?.[1];
      if (matching && (capturedCount !== matching.promptCount || transcriptFingerprint !== matching.transcriptFingerprint)) continue;
      latest = { promptCount: capturedCount, captureFilename: name, captureTimestamp: timestamp.replace(/^"(.*)"$/, "$1"),
        ...(transcriptFingerprint ? { transcriptFingerprint } : {}) };
      latestInstant = instant;
      latestName = name;
    }
  } catch { /* no durable captures yet */ }
  return latest;
}

function committedMemoryProgress(paths: MemoryVaultPaths, session: string): MemoryProgress {
  const countFile = counterPath(paths, session);
  const counterExists = existsSync(countFile);
  const savedCount = readCount(countFile);
  const saved = counterExists ? readMemoryProgress(paths, session, savedCount) : undefined;
  if (saved) return saved;
  const durable = latestCapturedPromptCount(paths, session);
  return !counterExists || durable.promptCount === savedCount ? durable : { promptCount: savedCount };
}

function memoryActiveVarsPath(paths: MemoryVaultPaths, session: string): string {
  return join(paths.memoryCounterDir, `${session}.vars`);
}

function memoryExecutionVarsPath(paths: MemoryVaultPaths, session: string, requestId: string): string {
  return join(paths.cacheDir, `memory-capture.${session}.${requestId}.vars`);
}

function legacyMemoryExecutionVarsPath(paths: MemoryVaultPaths, session: string, requestId: string): string {
  return join(paths.memoryCounterDir, `${session}.${requestId}.vars`);
}

function vaultActiveVarsPath(paths: MemoryVaultPaths): string {
  return join(paths.cacheDir, "vault-extract.pi.vars");
}

function vaultExecutionVarsPath(paths: MemoryVaultPaths, requestId: string): string {
  return join(paths.cacheDir, `vault-extract.pi.${requestId}.vars`);
}

function stagedManifestPath(paths: MemoryVaultPaths, requestId: string): string {
  return join(paths.vaultRoot, "graphify-out", `vault-extract-manifest.${requestId}.pending.json`);
}

function requestChunkPath(paths: MemoryVaultPaths, requestId: string, reminder: number): string {
  return join(paths.vaultRoot, "graphify-out", `.graphify_chunk_${vaultAttemptId(requestId, reminder)}.json`);
}

function captureOutputPath(paths: MemoryVaultPaths, request: MemoryCaptureRequest): string {
  return join(paths.vaultRoot, "Raw", "Sessions", request.captureFilename);
}

function readCount(path: string): number {
  try { return Number.parseInt(readFileSync(path, "utf8").trim(), 10) || 0; } catch { return 0; }
}

function safeUnlink(path: string): void {
  try { unlinkSync(path); } catch { /* idempotent cleanup */ }
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp.${process.pid}`;
  writeFileSync(temporaryPath, JSON.stringify(value, null, 2), "utf8");
  renameSync(temporaryPath, path);
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
}

function readActivePointer(path: string): ActiveExtractionRequest | undefined {
  return parseActiveExtractionRequest(readJson(path));
}

function readActiveMemoryRequest(paths: MemoryVaultPaths, session: string): ActiveMemoryRequest | undefined {
  const pointerPath = memoryActiveVarsPath(paths, session);
  const pointer = readActivePointer(pointerPath);
  if (!pointer) {
    if (existsSync(pointerPath)) safeUnlink(pointerPath);
    return undefined;
  }
  const executionPath = memoryExecutionVarsPath(paths, session, pointer.requestId);
  let request = parseMemoryCaptureRequest(readJson(executionPath));
  if (!request) {
    const legacyPath = legacyMemoryExecutionVarsPath(paths, session, pointer.requestId);
    const legacyRequest = parseMemoryCaptureRequest(readJson(legacyPath));
    if (legacyRequest?.requestId === pointer.requestId && legacyRequest.sessionId === session) {
      writeJsonAtomic(executionPath, legacyRequest);
      safeUnlink(legacyPath);
      request = legacyRequest;
    }
  }
  if (!request || request.requestId !== pointer.requestId || request.sessionId !== session) {
    safeUnlink(pointerPath);
    return undefined;
  }
  return { pointer, request, executionPath };
}

function readActiveVaultRequest(paths: MemoryVaultPaths, forTakeover = false): ActiveVaultRequest | undefined {
  // A missing snapshot can mean another root is retiring the predecessor.
  // Observers must never unlink the pointer, even on a failed read.
  const pointer = readActivePointer(vaultActiveVarsPath(paths));
  if (!pointer) return undefined;
  const executionPath = vaultExecutionVarsPath(paths, pointer.requestId);
  const snapshot = readJson(executionPath);
  const request = parseVaultExtractRequest(snapshot, paths.vaultRoot);
  if (request?.requestId === pointer.requestId) return { pointer, request, executionPath };
  return forTakeover ? damagedVaultOwner(paths, pointer, executionPath, snapshot) : undefined;
}

// Only takeover and blocker verification may use metadata without input paths.
// Never dispatch this projection or use it to qualify a successful extraction.
function damagedVaultOwner(paths: MemoryVaultPaths, pointer: ActiveExtractionRequest, executionPath: string, snapshot: unknown): ActiveVaultRequest | undefined {
  if (!snapshot || typeof snapshot !== "object") return undefined;
  const owner = parseVaultExtractRequest({ ...snapshot, changedFiles: [] }, paths.vaultRoot);
  if (owner?.requestId !== pointer.requestId || !owner.ownerSessionId || owner.createdAt === undefined) return undefined;
  return { pointer, request: owner, executionPath, damagedSnapshot: JSON.stringify(snapshot) };
}

function readSessionHistory(ctx: any): string {
  try {
    const sessionFile = ctx?.sessionManager?.getSessionFile?.();
    return sessionFile ? readFileSync(sessionFile, "utf8") : "";
  } catch {
    return "";
  }
}

function readSessionEntries(ctx: any): any[] {
  return parseSessionEntries(readSessionHistory(ctx));
}

function sessionMessages(entries: any[]): any[] {
  return entries.filter((entry) => entry?.type === "message" && entry.message).map((entry) => entry.message);
}

function createMemoryRequest(input: {
  paths: MemoryVaultPaths;
  dependencies: MemoryVaultDependencies;
  session: string;
  promptCount: number;
  afterPromptCount: number;
  messages: any[];
  timezone?: string;
}): MemoryCaptureRequest | undefined {
  const transcript = compactMessages(input.messages, input.afterPromptCount);
  if (!transcript.trim()) return undefined;
  const timestamp = captureTimestamp(input.timezone);
  const request: MemoryCaptureRequest = {
    version: 1,
    requestId: input.dependencies.randomUUID(),
    sessionId: input.session,
    promptCount: input.promptCount,
    captureTimestamp: timestamp,
    captureFilename: captureFilenameAt(timestamp, input.session),
    transcript,
    transcriptFingerprint: realUserPromptFingerprint(input.messages, input.promptCount),
  };
  writeJsonAtomic(memoryExecutionVarsPath(input.paths, input.session, request.requestId), request);
  writeJsonAtomic(memoryActiveVarsPath(input.paths, input.session), { version: 1, requestId: request.requestId });
  return request;
}

function stageVaultRequest(
  paths: MemoryVaultPaths,
  batch: ReturnType<typeof nextVaultBatch>,
  requestId: string,
  ownerSessionId?: string,
  createdAt?: number,
): VaultExtractRequest {
  const stagedManifestHash = writeVaultManifest(stagedManifestPath(paths, requestId), batch.hashes);
  const request: VaultExtractRequest = {
    version: 1,
    requestId,
    changedFiles: batch.changedFiles,
    ...(batch.reconcile ? { reconcile: true as const } : {}),
    ...(batch.more ? { moreBatches: true as const } : {}),
    ...(batch.archived ? { archived: batch.archived } : {}),
    stagedManifestHash,
    ...(ownerSessionId ? { ownerSessionId } : {}),
    ...(typeof createdAt === "number" ? { createdAt } : {}),
  };
  writeJsonAtomic(vaultExecutionVarsPath(paths, requestId), request);
  return request;
}

function nextVaultBatch(paths: MemoryVaultPaths) {
  const sizes = new Map<string, number>();
  const hashes = collectVaultFileHashes(paths.vaultRoot, sizes);
  const committed = readVaultManifest(paths.vaultManifestFile);
  const delta = vaultManifestChanges(hashes, committed);
  const changedFiles: string[] = [];
  // Reserve space for prompts, recovery, escaping and page boundaries. The
  // worker still enforces the exact wire budget for a single large file.
  const target = 180_000;
  let remaining = target;
  let smallest: { key: string; cost: number; hash: string } | undefined;
  for (const key of delta) {
    const path = join(paths.vaultRoot, key);
    const cost = Buffer.byteLength(JSON.stringify(path)) + 256
      + (/\.(?:md|txt|json|yaml|yml)$/i.test(key) ? sizes.get(key)! : 0);
    if (cost > target && (!smallest || cost < smallest.cost)) smallest = { key, cost, hash: hashes[key] };
    if (changedFiles.length < 24 && cost <= remaining) {
      changedFiles.push(path);
      remaining -= cost;
    } else if (Object.hasOwn(committed.files, key)) {
      hashes[key] = committed.files[key];
    } else {
      delete hashes[key];
    }
  }
  // Do not open the archive on the interactive path. The extraction worker
  // verifies the removed captures against its authoritative entry hashes.
  const removed: Record<string, string> = {};
  if (regularVaultFile(join(paths.vaultRoot, "Raw/Sessions/Archive.md"))) {
    for (const [key, hash] of Object.entries(committed.files)) {
      if (!sizes.has(key) && /^Raw\/Sessions\/\d{4}-\d{2}-\d{2}T[\w.+-]+\.md$/.test(key)) {
        removed[key.slice("Raw/Sessions/".length)] = hash;
      }
    }
  }
  const archived = Object.keys(removed).length ? removed : undefined;
  // Once fitting work has drained, let the worker apply its exact page limit
  // to one large file. A rejected file stays subject to the normal retry cap.
  if (!changedFiles.length && !archived && smallest) {
    changedFiles.push(join(paths.vaultRoot, smallest.key));
    hashes[smallest.key] = smallest.hash;
  }
  const reconcile = !archived && Object.keys(committed.files).some(key => /\.md$/i.test(key) && !sizes.has(key));
  return { hashes, changedFiles, reconcile, more: changedFiles.length < delta.length, archived };
}

function cleanupVaultEvidence(requestId: string): void {
  for (let reminder = 0; reminder <= 5; reminder++) {
    try {
      rmSync(vaultEvidenceSpoolRoot(tmpdir(), requestId, reminder), { force: true, recursive: true });
    } catch {
      // A cleanup error must not strand the other attempts or block retirement.
      console.warn("Could not remove temporary Vault extraction evidence.");
    }
  }
}

function cleanupVaultRequest(paths: MemoryVaultPaths, active: ActiveVaultRequest): boolean {
  return retireVaultFiles(paths, active.pointer.requestId) && removeVaultPointer(paths, active.pointer.requestId);
}

function retireVaultFiles(paths: MemoryVaultPaths, requestId: string): boolean {
  const executionPath = vaultExecutionVarsPath(paths, requestId);
  // Workers recheck the frozen bytes before publication. A failed unlink is
  // not retirement: atomically invalidate those bytes or keep ownership.
  try {
    unlinkSync(executionPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      try {
        writeJsonAtomic(executionPath, null);
      } catch {
        console.warn("Vault snapshot retirement failed; retaining the request for cleanup.");
        return false;
      }
      console.warn("Vault snapshot removal failed; retired the snapshot by invalidating it.");
      safeUnlink(executionPath); // Only inert data remains.
    }
  }
  safeUnlink(`${executionPath}.attempt.rejected`);
  safeUnlink(`${executionPath}.attempt.pending`);
  safeUnlink(`${executionPath}.attempt`);
  cleanupVaultEvidence(requestId);
  safeUnlink(stagedManifestPath(paths, requestId));
  for (let reminder = 0; reminder <= 5; reminder++) {
    const receipt = requestChunkPath(paths, requestId, reminder);
    safeUnlink(receipt);
    safeUnlink(`${receipt}.work`);
  }
  return true;
}

function regularVaultFile(path: string): boolean {
  try { return realpathSync(path) === path && lstatSync(path).isFile(); } catch { return false; }
}

function memorySuccessQualifies(paths: MemoryVaultPaths, request: MemoryCaptureRequest): boolean {
  const target = captureOutputPath(paths, request);
  try { return regularVaultFile(target) && readFileSync(target, "utf8").trim().length > 0; } catch { return false; }
}

function vaultSuccessQualifies(paths: MemoryVaultPaths, request: VaultExtractRequest, reminder: number): boolean {
  if (!request.changedFiles.length && !request.archived && !request.reconcile) return true;
  const path = requestChunkPath(paths, request.requestId, reminder);
  if (!regularVaultFile(path)) return false;
  const chunk = readJson(path);
  if (!isGraphifyExtractionChunk(chunk)) return false;
  if (request.reconcile && (chunk as { reconcile?: unknown }).reconcile !== true) return false;
  if (JSON.stringify((chunk as { archived?: unknown }).archived) !== JSON.stringify(request.archived)) return false;
  const { nodes, edges, hyperedges } = chunk as Record<string, Array<Record<string, unknown>>>;
  const sources = new Set<unknown>(request.changedFiles);
  if ([...nodes, ...edges, ...hyperedges].some(item => item.source_file !== null && !sources.has(item.source_file))) return false;
  const documents = new Set(nodes.filter(node => node.file_type === "document").map(node => node.source_file));
  return request.changedFiles.every(file => documents.has(file));
}

function persistCaptureProgress(paths: MemoryVaultPaths, request: Pick<MemoryCaptureRequest,
  "sessionId" | "captureFilename" | "captureTimestamp" | "promptCount" | "transcriptFingerprint">): void {
  const target = join(paths.vaultRoot, "Raw", "Sessions", request.captureFilename);
  const content = readFileSync(target, "utf8");
  const existing = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const otherMetadata = existing ? existing[1].split(/\r?\n/).filter((line) =>
    !/^(?:session_id|captured_at|captured_prompt_count|captured_prompt_fingerprint):/.test(line)) : [];
  const metadata = [
    `session_id: ${request.sessionId}`,
    `captured_at: ${JSON.stringify(request.captureTimestamp)}`,
    `captured_prompt_count: ${request.promptCount}`,
    ...(request.transcriptFingerprint ? [`captured_prompt_fingerprint: ${request.transcriptFingerprint}`] : []),
    ...otherMetadata,
  ];
  const body = existing ? content.slice(existing[0].length) : content;
  const temporaryPath = `${target}.tmp.${process.pid}`;
  writeFileSync(temporaryPath, `---\n${metadata.join("\n")}\n---\n${body}`, "utf8");
  renameSync(temporaryPath, target);
}

type TranslatedCapture = { requestId: string; progress: MemoryProgress };

function captureProgress(request: MemoryCaptureRequest, entries: any[], translated?: TranslatedCapture): MemoryProgress {
  return translated?.requestId === request.requestId
    && realUserPromptCount(entries) >= translated.progress.promptCount
    && realUserPromptFingerprint(entries, translated.progress.promptCount) === translated.progress.transcriptFingerprint
    ? translated.progress : request;
}

function cadenceWindowKey(session: string, progress: MemoryProgress, currentCount: number, lastCount = progress.promptCount): string {
  return `cadence:${session}:${progress.promptCount}:${progress.transcriptFingerprint ?? ""}:${Math.floor((currentCount - lastCount) / MEMORY_EVERY_N_PROMPTS)}`;
}

function finalizeMemorySuccess(
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  entries: any[],
  session: string,
  translated?: TranslatedCapture,
): MemoryProgress | undefined {
  const active = readActiveMemoryRequest(paths, session);
  if (!active) return;
  const facts = extractionTranscriptFacts({
    entries,
    requestId: active.request.requestId,
    job: "memory-capture",
    now: dependencies.now(),
    successQualifies: () => memorySuccessQualifies(paths, active.request),
  });
  if (facts.state !== "succeeded") return;
  const currentPointer = readActivePointer(memoryActiveVarsPath(paths, active.request.sessionId));
  if (currentPointer?.requestId !== active.pointer.requestId) return;
  // Commit the frozen prefix, even when its count is lower than an older epoch.
  // Durable metadata precedes ephemeral state so a restart can recover this success.
  // A verified own trim may translate the frozen boundary, never the uncaptured tail.
  const progress = captureProgress(active.request, entries, translated);
  persistCaptureProgress(paths, { ...active.request, ...progress });
  writeFileSync(counterPath(paths, active.request.sessionId), String(progress.promptCount), "utf8");
  writeJsonAtomic(progressPath(paths, active.request.sessionId), {
    promptCount: progress.promptCount,
    ...(progress.transcriptFingerprint ? { transcriptFingerprint: progress.transcriptFingerprint } : {}),
  });
  safeUnlink(memoryActiveVarsPath(paths, active.request.sessionId));
  safeUnlink(active.executionPath);
  return progress !== active.request ? progress : undefined;
}

function warnIncompleteVaultScan(ctx: any): void {
  try { ctx.ui?.notify?.("Vault scan incomplete; extraction state retained for retry.", "warning"); } catch { /* diagnostics must not block memory work */ }
}

function vaultBlockPath(paths: MemoryVaultPaths): string {
  return join(paths.cacheDir, "vault-extract.pi.blocked.json");
}

function blockedRevision(paths: MemoryVaultPaths): string | undefined {
  const path = vaultBlockPath(paths);
  if (!existsSync(path)) return undefined;
  const marker = readJson(path) as Record<string, unknown> | undefined;
  const active = parseActiveExtractionRequest(marker);
  // Re-evaluate only legacy pauses affected by label-aware recovery, once.
  if (active && !marker?.labelAware && (!marker?.reason || marker.reason === "context")) return "stale";
  if (active && (existsSync(`${path}.${active.requestId}.recheck`) || (marker?.reason && !currentReview(paths, marker)))) return "stale";
  return typeof marker?.revision === "string" && /^\d+:\d+:\d+:\d+$/.test(marker.revision) ? marker.revision : undefined;
}

const reviewReasons = new Map([
  ["unsupported", "The supplied Markdown did not establish the relationship. Human review is required."],
  ["excluded", "A recovery source is excluded from Vault indexing."],
  ["context", "The Markdown excerpts lack enough context for review."],
  ["unreadable", "A recovery note is missing, unreadable or empty."],
  ["budget", "The recovery notes exceed the bounded evidence budget."],
]);

function currentReview(paths: MemoryVaultPaths, marker: Record<string, unknown>): boolean {
  if (typeof marker.reason !== "string" || !reviewReasons.has(marker.reason)
    || !marker.revisions || typeof marker.revisions !== "object" || Array.isArray(marker.revisions)) return false;
  const entries = Object.entries(marker.revisions);
  return entries.length <= 64 && entries.every(([file, value]) => typeof value === "string"
    && vaultCandidateRevision(paths.vaultRoot, file) === value);
}

function missingSourceCounts(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const counts = Object.entries(value);
  if (!counts.length || counts.some(([key, n]) => !["node", "edge", "observation", "hyperedge", "question"].includes(key)
    || !Number.isSafeInteger(n) || n < 1)) return undefined;
  return counts.map(([key, n]) => `${key}=${n}`).join(", ");
}

function announceVaultBlock(pi: MemoryVaultPi, paths: MemoryVaultPaths): void {
  const path = vaultBlockPath(paths);
  const marker = readJson(path) as Record<string, unknown> | undefined;
  if (marker?.pending !== true) return;
  const counts = missingSourceCounts(marker.counts);
  if (!counts || !parseActiveExtractionRequest(marker) || typeof marker.revision !== "string") return;
  withVaultClaim(spawnSync, path, () => {
    const current = readJson(path) as Record<string, unknown> | undefined;
    if (!current?.pending || current.requestId !== marker.requestId || marker.revision !== vaultGraphRevision(paths.vaultRoot)) return false;
    try {
      pi.sendMessage({
        customType: "background-extraction-blocked", display: true,
        content: ["## Vault indexing blocked", ...(marker.reason ? [
          `${reviewReasons.get(String(marker.reason))} ${counts}.`,
          "Pending notes are preserved. Change the graph or a supporting note, or explicitly request a fresh check:",
          "`node ~/.pi/agent/scripts/vault-extraction-evidence.mjs recheck`",
        ] : [`Missing sources: ${counts}.`,
          "The Vault owner must restore verified evidence. Pending notes are preserved. Indexing rechecks after the graph changes.",
          "`python3 -IBS ~/.pi/agent/scripts/merge-vault-graph.py --audit ~/Vault/graphify-out/vault-graph.json`"] )].join("\n"),
        details: { items: [{ jobType: "vault-extract", requestId: marker.requestId, reminder: marker.reminder,
          code: marker.reason ? "vault_recovery_blocked" : "vault_graph_missing_sources", counts: marker.counts }] },
      }, { deliverAs: "followUp", triggerTurn: false });
    } catch { return false; } // Leave only the notice pending, never the extraction.
    writeJsonAtomic(path, { ...marker, pending: false });
    return true;
  });
}

// Failure publication, dispatch and stale takeover all claim the frozen
// snapshot inode. Revalidate after any scan, before consuming evidence.
function withCurrentVault(paths: MemoryVaultPaths, active: ActiveVaultRequest, decide: () => boolean): boolean {
  return withVaultClaim(spawnSync, active.executionPath, () => {
    const current = readActiveVaultRequest(paths, active.damagedSnapshot !== undefined);
    if (!current || current.damagedSnapshot !== active.damagedSnapshot
      || JSON.stringify(current.request) !== JSON.stringify(active.request)) return false;
    return decide();
  });
}

// Called only inside the snapshot claim. A matching blocker takes precedence
// over both a retry and a prepared successor, even on the last delivery.
function retireBlockedVault(pi: MemoryVaultPi, paths: MemoryVaultPaths, active: ActiveVaultRequest, reminder: number): boolean {
  const { requestId, stagedManifestHash } = active.request;
  let path: string;
  try { path = join(vaultEvidenceSpoolRoot(realpathSync(tmpdir()), requestId, reminder), "blocked.json"); }
  catch { return false; }
  if (!regularVaultFile(path)) return false;
  const failure = readJson(path) as Record<string, unknown> | undefined;
  const review = failure?.code === "vault_recovery_blocked";
  if (!failure || (review ? !currentReview(paths, failure) : failure.code !== "vault_graph_missing_sources") || failure.attemptId !== vaultAttemptId(requestId, reminder)
    || failure.stagedManifestHash !== stagedManifestHash || typeof failure.revision !== "string"
    || failure.revision !== vaultGraphRevision(paths.vaultRoot) || !missingSourceCounts(failure.counts)) return false;
  if (blockedRevision(paths) !== failure.revision) {
    writeJsonAtomic(vaultBlockPath(paths), { version: 1, labelAware: true, revision: failure.revision, counts: failure.counts,
      ...(review ? { reason: failure.reason, revisions: failure.revisions } : {}),
      requestId, reminder, pending: true });
  }
  announceVaultBlock(pi, paths);
  cleanupVaultRequest(paths, active);
  return true;
}

function refreshPendingVaultRequest(
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  entries: any[],
  session: string,
  ctx: any,
): void {
  const active = readActiveVaultRequest(paths);
  if (!active || (active.request.ownerSessionId && active.request.ownerSessionId !== session)) return;
  const facts = extractionTranscriptFacts({
    entries,
    requestId: active.request.requestId,
    job: "vault-extract",
    now: dependencies.now(),
    successQualifies: reminder => vaultSuccessQualifies(paths, active.request, reminder),
  });
  if (facts.giveup || facts.stopped) {
    cleanupVaultRequest(paths, active);
    return;
  }
  // Repair a failed publication even while the delivered call is pending or
  // running. Only the owner sees the durable, request-matched launch sequence.
  const path = `${active.executionPath}.attempt`;
  if (existsSync(`${path}.pending`)) {
    // Missing history is not rejection. Keep the snapshot frozen as well as
    // the reminder until the owner can prove which launch was delivered.
    const reconciled = withCurrentVault(paths, active, () => {
      const current = vaultDispatch(active);
      if (!current?.pending || current.reminder !== facts.lastVaultReminder) return false;
      renameSync(`${path}.pending`, path);
      return true;
    });
    if (!reconciled) return;
  }
  if (facts.attemptCount !== 0) return;
  // Zero visible calls is not proof that delivered work has not started.
  // Only an accounted-for initial launch can still accept pre-call edits.
  const canRestage = () => {
    const current = vaultDispatch(active);
    return current && !current.pending && (current.reminder === undefined
      || (current.reminder === 0 && facts.lastVaultReminder === 0));
  };
  if (!canRestage()) return;
  let batch: ReturnType<typeof nextVaultBatch>;
  try { batch = nextVaultBatch(paths); } catch {
    warnIncompleteVaultScan(ctx);
    return;
  }
  withCurrentVault(paths, active, () => {
    if (!canRestage()) return false;
    stageVaultRequest(paths, batch, active.request.requestId, active.request.ownerSessionId, active.request.createdAt);
    return true;
  });
}

function touchVaultMarker(paths: MemoryVaultPaths): void {
  mkdirSync(paths.cacheDir, { recursive: true });
  writeFileSync(paths.vaultMarkerFile, "", "utf8");
}

function commitVaultManifest(paths: MemoryVaultPaths): void {
  commitVaultManifestTo(paths.vaultRoot, paths.vaultManifestFile);
  touchVaultMarker(paths);
}

function finalizeVaultSuccess(
  pi: MemoryVaultPi,
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  entries: any[],
  session: string,
  ctx: any,
): boolean {
  const active = readActiveVaultRequest(paths);
  if (active?.request.ownerSessionId && active.request.ownerSessionId !== session) return true;
  const pointer = active?.pointer ?? readActivePointer(vaultActiveVarsPath(paths));
  if (!pointer) return true;
  const facts = extractionTranscriptFacts({
    entries,
    requestId: pointer.requestId,
    job: "vault-extract",
    now: dependencies.now(),
    successQualifies: reminder => !!active && vaultSuccessQualifies(paths, active.request, reminder),
  });
  if (!active) {
    // Payload damage is not a release of ownership. Only the exact failed
    // delivery in this root's history can authorize early replacement.
    const due = extractionDue(facts);
    if (facts.state !== "failed" || due.kind === "none") return true;
    const executionPath = vaultExecutionVarsPath(paths, pointer.requestId);
    withVaultClaim(spawnSync, executionPath, () => {
      if (readActivePointer(vaultActiveVarsPath(paths))?.requestId !== pointer.requestId) return false;
      const dispatch = vaultDispatch({ executionPath });
      if (!dispatch || dispatch.reminder !== facts.attemptCount - 1 || dispatch.reminder !== facts.lastVaultReminder) return false;
      const raw = readFileSync(executionPath, "utf8");
      let snapshot;
      try { snapshot = JSON.parse(raw); } catch { /* malformed JSON: rely on exact delivery evidence */ }
      if (parseVaultExtractRequest(snapshot, paths.vaultRoot)
        || (snapshot?.requestId !== undefined && snapshot.requestId !== pointer.requestId)
        || (snapshot?.ownerSessionId !== undefined && snapshot.ownerSessionId !== session)) return false;
      const owner = damagedVaultOwner(paths, pointer, executionPath, snapshot);
      if (owner && retireBlockedVault(pi, paths, owner, dispatch.reminder)) return true;
      // A final attempt can report a blocker, but cannot authorize a replacement.
      return due.kind === "launch" && retireVaultFiles(paths, pointer.requestId) && removeVaultPointer(paths, pointer.requestId);
    });
    return due.kind !== "launch";
  }
  if (facts.giveup || facts.stopped || facts.state !== "succeeded") return true;

  const promotion = promoteVaultManifest(
    stagedManifestPath(paths, active.request.requestId),
    paths.vaultManifestFile,
    active.request.stagedManifestHash,
  );
  if (promotion === "promoted" || promotion === "already-promoted") {
    touchVaultMarker(paths);
    if (active.request.moreBatches) return replaceVaultRequest(paths, dependencies, session, ctx, active);
    cleanupVaultRequest(paths, active);
    return true;
  }

  return replaceVaultRequest(paths, dependencies, session, ctx, active);
}

// A pending send fences the previous reminder until the owner can reconcile
// its transcript or the exact worker supplies a verified provenance failure.
function vaultDispatch(active: Pick<ActiveVaultRequest, "executionPath">) {
  const path = `${active.executionPath}.attempt`;
  const pending = existsSync(`${path}.pending`);
  const file = pending ? `${path}.pending` : path;
  const reminder = readJson(file);
  if (reminder === undefined && !pending && !existsSync(path)) return { reminder: undefined, pending };
  if (typeof reminder !== "number" || !Number.isInteger(reminder) || reminder < 0 || reminder > 5) return undefined;
  return { reminder, pending };
}

// A corrupt stage and a stale foreign owner both require a complete scan.
// Prepare the successor first but never publish it over a live predecessor.
function replaceVaultRequest(
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  session: string,
  ctx: any,
  active: ActiveVaultRequest | undefined,
  takeover?: { pi: MemoryVaultPi; reminder: number | undefined },
): boolean {
  let batch;
  try { batch = nextVaultBatch(paths); } catch {
    warnIncompleteVaultScan(ctx);
    return false;
  }
  // Do not hold a claim while hashing notes or staging the successor. If the
  // owner settled or sent a retry meanwhile, discard this stale preparation.
  const retire = () => {
    if (!active) return true;
    if (!takeover) return cleanupVaultRequest(paths, active);
    return withCurrentVault(paths, active, () => {
      const current = vaultDispatch(active);
      if (!current || current.pending || current.reminder !== takeover.reminder) return false;
      if (current.reminder !== undefined && retireBlockedVault(takeover.pi, paths, active, current.reminder)) return false;
      const blocker = blockedRevision(paths);
      if (blocker && blocker === vaultGraphRevision(paths.vaultRoot)) return false;
      return cleanupVaultRequest(paths, active);
    });
  };
  if (!batch.changedFiles.length && !batch.archived && !batch.reconcile) return retire();

  const requestId = dependencies.randomUUID();
  stageVaultRequest(paths, batch, requestId, session, dependencies.now());
  const pointer = vaultActiveVarsPath(paths);
  const prepared = `${pointer}.tmp.${requestId}`;
  let published = false;
  try {
    writeFileSync(prepared, JSON.stringify({ version: 1, requestId }), { flag: "wx" });
    if (!retire()) return false;
    const blocker = blockedRevision(paths);
    if (blocker && blocker === vaultGraphRevision(paths.vaultRoot)) return true;
    // Publish complete bytes only into a vacant slot. A different root can
    // claim it during retirement; a check followed by rename would overwrite it.
    linkSync(prepared, pointer);
    published = true;
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      console.warn("Vault request publication failed; retaining the scan for retry.");
    }
    return false;
  } finally {
    safeUnlink(prepared);
    if (!published) {
      safeUnlink(vaultExecutionVarsPath(paths, requestId));
      safeUnlink(stagedManifestPath(paths, requestId));
    }
  }
}

function removeVaultPointer(paths: MemoryVaultPaths, retiringId?: string): boolean {
  const path = vaultActiveVarsPath(paths);
  return withVaultClaim(spawnSync, path, () => {
    let pointer: ActiveExtractionRequest | undefined;
    try {
      pointer = parseActiveExtractionRequest(JSON.parse(readFileSync(path, "utf8")));
      if (retiringId !== undefined) {
        if (pointer?.requestId !== retiringId) return false;
      } else if (pointer) {
        // Cadence may reclaim a dangling pointer, never a damaged snapshot.
        lstatSync(vaultExecutionVarsPath(paths, pointer.requestId));
        return false;
      }
    } catch (error) {
      // Only a recovery scan may reclaim malformed or dangling state.
      if (retiringId !== undefined || (!(error instanceof SyntaxError)
        && (error as NodeJS.ErrnoException).code !== "ENOENT")) return false;
    }
    if (retiringId === undefined && pointer && !retireVaultFiles(paths, pointer.requestId)) return false;
    unlinkSync(path);
    return true;
  }, "allow-missing");
}

function detectNewVaultRequestWhenNoneExists(
  pi: MemoryVaultPi,
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  session: string,
  ctx: any,
): boolean {
  const blocker = blockedRevision(paths);
  if (blocker && blocker === vaultGraphRevision(paths.vaultRoot)) return true;
  const active = readActiveVaultRequest(paths, true);
  if (active) {
    const foreign = active.request.ownerSessionId && active.request.ownerSessionId !== session;
    const stale = typeof active.request.createdAt === "number"
      && dependencies.now() - active.request.createdAt >= EXTRACTION_RUNNING_TTL_MS;
    if (!foreign || !stale) return true;
    // A peer cannot infer delivery from a prepared file or consult another
    // session's transcript. Never fall back to an older reminder on ambiguity.
    let reminder: number | undefined;
    let blocked = false;
    const eligible = withCurrentVault(paths, active, () => {
      const current = vaultDispatch(active);
      if (!current) return false;
      reminder = current.reminder;
      if (reminder !== undefined) blocked = retireBlockedVault(pi, paths, active, reminder);
      return !blocked && !current.pending;
    });
    if (!eligible) return blocked;
    return replaceVaultRequest(paths, dependencies, session, ctx, active, { pi, reminder });
  } else if (!removeVaultPointer(paths)) return false;
  return replaceVaultRequest(paths, dependencies, session, ctx, active);
}

function dueItem(
  paths: MemoryVaultPaths,
  request: MemoryCaptureRequest | VaultExtractRequest,
  job: ExtractionJob,
  reminder: number,
): { requestId: string; jobType: ExtractionJob; reminder: number; request: PublicExtractionRequest } {
  const varsFile = job === "memory-capture"
    ? memoryExecutionVarsPath(paths, (request as MemoryCaptureRequest).sessionId, request.requestId)
    : vaultExecutionVarsPath(paths, request.requestId);
  return {
    requestId: request.requestId,
    jobType: job,
    reminder,
    request: buildPublicExtractionRequest({
      job,
      reminder,
      requestId: request.requestId,
      promptFile: job === "memory-capture" ? paths.memoryPromptFile : paths.vaultPromptFile,
      varsFile,
      model: process.env.CODEFLARE_MEMORY_MODEL,
    }),
  };
}

// A rejected send must expose the last committed reminder to peers. Moving
// its preparation out of the pending slot also works when unlink fails.
function rollbackVaultSend(path: string): boolean {
  try { unlinkSync(`${path}.pending`); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    try { renameSync(`${path}.pending`, `${path}.rejected`); }
    catch { return false; }
  }
  return true;
}

function sendDueExtractionMessages(
  pi: MemoryVaultPi,
  paths: MemoryVaultPaths,
  dependencies: MemoryVaultDependencies,
  entries: any[],
  memory: MemoryCaptureRequest | undefined,
  vault: ActiveVaultRequest | undefined,
  queued: Set<string>,
  rejected: { retry?: () => boolean },
  trim: Record<string, unknown> | undefined,
): void {
  const launches: Array<Record<string, unknown>> = [];
  const giveups: Array<Record<string, unknown>> = [];
  for (const item of [
    memory ? { request: memory, job: "memory-capture" as const } : undefined,
    vault ? { request: vault.request, job: "vault-extract" as const } : undefined,
  ]) {
    if (!item) continue;
    const facts = extractionTranscriptFacts({
      entries,
      requestId: item.request.requestId,
      job: item.job,
      now: dependencies.now(),
      successQualifies: reminder => item.job === "memory-capture"
        ? memorySuccessQualifies(paths, item.request as MemoryCaptureRequest)
        : vaultSuccessQualifies(paths, item.request as VaultExtractRequest, reminder),
    });
    for (let reminder = 0; reminder < facts.launchCount; reminder++) queued.delete(`${item.job}:${item.request.requestId}:${reminder}`);
    const due = extractionDue(facts);
    if (due.kind === "launch" && !queued.has(`${item.job}:${item.request.requestId}:${due.reminder}`)) {
      launches.push(dueItem(paths, item.request, item.job, due.reminder));
    }
    if (due.kind === "giveup") {
      if (item.job === "vault-extract" && vault && !withCurrentVault(paths, vault, () => {
        if (retireBlockedVault(pi, paths, vault, facts.attemptCount - 1)) return false;
        cleanupVaultRequest(paths, vault);
        return true;
      })) continue;
      giveups.push({ requestId: item.request.requestId, jobType: item.job, ...(facts.stalledOut && { stalledOut: true }) });
    }
  }
  if (trim?.giveup === true) giveups.push({ requestId: trim.requestId, jobType: "transcript-trim", ...(trim.stalledOut === true && { stalledOut: true }) });
  else if (trim && !queued.has(`${String(trim.jobType)}:${String(trim.requestId)}:${String(trim.reminder)}`)) launches.push(trim);
  const dispatch = (items: Array<Record<string, unknown>>) => {
    if (!items.length) return;
    activateRegisteredTools(pi, ["subagent"]);
    const jobs = items.map((item) => (
      `- \`${String(item.jobType)}\` · delivery ${Number(item.reminder) + 1}/6`
    ));
    pi.sendMessage({
      customType: "background-extraction-launch",
      content: [
        "## Extraction jobs ready",
        "",
        "**Action:** Start every `item.request` as a public background subagent call, unchanged exactly once. Start all calls together.",
        "Preserve the pending user answer. Keep routine background work and recoverable failures quiet. Surface only blockers requiring user action.",
        ...(items.some(item => item.jobType === "vault-extract") ? [
          "Own Vault recovery. Diagnose failed attempts and correct recoverable errors on the next root delivery. Never ask the user to request a retry or replay an old payload. After a failed attempt, let the turn finish so automatic recovery can run.",
          "Do not claim publication from a worker message. The root verifies the matching post-merge receipt and promotes the frozen manifest. Respect stops and evidence blocks.",
        ] : []),
        "",
        "**Jobs**",
        "",
        ...jobs,
        "",
        "**Request payload**",
        "",
        "JSON `\\n` escapes become line breaks when submitted; terminal wrapping does not change the request.",
        "",
        "<extraction-items-json>",
        JSON.stringify(items, null, 2),
        "</extraction-items-json>",
      ].join("\n"),
      display: false,
      details: { items },
    }, { deliverAs: "followUp", triggerTurn: true });
    for (const item of items) queued.add(`${String(item.jobType)}:${String(item.requestId)}:${String(item.reminder)}`);
  };
  const launch = launches.find(item => item.jobType === "vault-extract");
  if (!vault || !launch) dispatch(launches);
  else {
    let sent = false;
    withCurrentVault(paths, vault, () => {
      const reminder = Number(launch.reminder);
      const path = `${vault.executionPath}.attempt`;
      const current = vaultDispatch(vault);
      if (!current) return false;
      const prepared = `${path}.pending`;
      // A retry is due only after the previous exact public call is in the
      // owner's transcript. Its audit takes priority even if rename still fails.
      if (current.reminder !== undefined && current.reminder !== reminder - 1) return false;
      if (reminder && retireBlockedVault(pi, paths, vault, reminder - 1)) return false;
      if (current.pending && current.reminder === reminder - 1) renameSync(prepared, path);
      // A rejected send leaves the last committed reminder authoritative.
      // After a successful send keep the prepared record even on rename error.
      writeJsonAtomic(prepared, reminder);
      try {
        dispatch(launches);
      } catch {
        if (!rollbackVaultSend(path)) {
          // Both persistence operations failed. Retain positive rejection
          // evidence only for this send, never for a later owner's record.
          rejected.retry = () => !existsSync(prepared) || withCurrentVault(paths, vault, () => {
            const current = vaultDispatch(vault);
            if (!current) return false;
            if (!current.pending || current.reminder !== reminder) return true;
            return rollbackVaultSend(path);
          });
          console.warn("Vault delivery rejection could not be saved; retrying rollback at the next owner boundary.");
        }
        return false;
      }
      sent = true;
      renameSync(prepared, path);
      return true;
    });
    if (!sent) dispatch(launches.filter(item => item !== launch));
  }
  if (giveups.length > 0) {
    const jobs = giveups.map((item) => (
      `- \`${String(item.jobType)}\` · request \`${String(item.requestId)}\` · ${item.stalledOut ? "3 consecutive watchdog timeouts" : "6/6 failed calls"}`
    ));
    const next = giveups.flatMap((item) => item.jobType === "memory-capture"
      ? [`- \`memory-capture\`: a new request may re-arm after ${MEMORY_EVERY_N_PROMPTS} later real user prompts`]
      : item.jobType === "transcript-trim"
        ? ["- `transcript-trim`: the next legitimate extraction cadence may re-arm maintenance"]
        : ["- `vault-extract`: a new Vault edit may re-arm delivery"]);
    pi.sendMessage({
      customType: "background-extraction-giveup",
      content: [
        "## Extraction delivery stopped",
        "",
        "**Jobs**",
        "",
        ...jobs,
        "",
        "**State**",
        "",
        "- Committed counters and manifests were not advanced.",
        "- Delivery is latched; this request receives no further reminders.",
        "",
        "**Next automatic opportunity**",
        "",
        ...next,
        "",
        "Inspect the exact public calls and their correlated native notifications before retrying manually.",
      ].join("\n"),
      display: true,
      details: { items: giveups },
    }, { deliverAs: "followUp", triggerTurn: false });
  }
}

export function registerMemoryVault(pi: MemoryVaultPi, dependencies: MemoryVaultDependencies): void {
  const { paths } = dependencies;
  const queuedLaunches = new Set<string>();
  const rejected: { retry?: () => boolean } = {};
  let translatedCapture: TranslatedCapture | undefined;
  const aliasServicedWindow = (session: string, before: MemoryProgress, beforeCount: number, after: MemoryProgress, afterCount: number) => {
    // Only carry a window that was actually serviced; a later crossing stays new.
    if (queuedLaunches.has(cadenceWindowKey(session, before, beforeCount))) {
      queuedLaunches.add(cadenceWindowKey(session, after, afterCount));
    }
  };
  let trimCheckpoint: { owner: TranscriptTrimIdentity; verify(): void } | undefined;
  const sameTrim = (a: TranscriptTrimIdentity, b: TranscriptTrimIdentity) => a.requestId === b.requestId
    && a.sessionId === b.sessionId && a.file === b.file;
  const trimming = registerActiveSessionTranscriptTrimming(pi as unknown as ExtensionAPI, undefined, (owner, phase, ctx) => {
    if (phase !== "before") {
      if (!trimCheckpoint || !sameTrim(trimCheckpoint.owner, owner)) return;
      const proof = trimCheckpoint;
      trimCheckpoint = undefined;
      if (phase === "verified" && ctx && sessionId(ctx) === owner.sessionId
        && ctx.sessionManager.getSessionFile() === owner.file) proof.verify();
      return;
    }
    if (!ctx || sessionId(ctx) !== owner.sessionId || ctx.sessionManager.getSessionFile() !== owner.file) return;
    const session = owner.sessionId;
    const source = readSessionEntries(ctx).filter(isRealUserPrompt);
    // Published notes are not acceptance authority when the committed cursor exists.
    const baseline = existsSync(counterPath(paths, session)) ? committedMemoryProgress(paths, session) : { promptCount: 0 };
    const active = readActiveMemoryRequest(paths, session)?.request;
    // Bind only checkpoints whose complete prefix still matches before our write.
    // An arbitrary earlier shortening/rewrite must retain REQ-MEM-025 recovery.
    const bind = (progress: MemoryProgress | undefined) => {
      if (!progress?.transcriptFingerprint || progress.promptCount < 1 || source.length < progress.promptCount
        || realUserPromptFingerprint(source, progress.promptCount) !== progress.transcriptFingerprint) return undefined;
      const captured = source.slice(0, progress.promptCount);
      const frontier = captured.at(-1);
      if (typeof frontier?.id !== "string") return undefined;
      return () => {
        const retained = readSessionEntries(ctx).filter(isRealUserPrompt);
        const index = retained.findIndex(entry => entry.id === frontier.id);
        if (index < 0 || retained.filter(entry => entry.id === frontier.id).length !== 1) return undefined;
        const prefix = retained.slice(0, index + 1);
        const suffix = captured.slice(captured.length - prefix.length);
        if (prefix.length > captured.length || prefix.some((entry, i) => entry.id !== suffix[i]?.id)
          || realUserPromptFingerprint(prefix, prefix.length) !== realUserPromptFingerprint(suffix, suffix.length)) return undefined;
        return { promptCount: prefix.length, transcriptFingerprint: realUserPromptFingerprint(prefix, prefix.length) };
      };
    };
    const baselineTranslation = bind(baseline);
    const activeFrontier = active ? captureProgress(active, source, translatedCapture) : undefined;
    const activeTranslation = bind(activeFrontier);
    trimCheckpoint = { owner: { requestId: owner.requestId, sessionId: session, file: owner.file }, verify: () => {
      if (sessionId(ctx) !== session || ctx.sessionManager.getSessionFile() !== owner.file) return;
      const late = activeTranslation?.();
      if (active && late) translatedCapture = { requestId: active.requestId, progress: late };
      // Success may have completed while the trim worker was running.
      const committed = committedMemoryProgress(paths, session);
      const completedActive = active && activeFrontier && (
        (committed.promptCount === activeFrontier.promptCount && committed.transcriptFingerprint === activeFrontier.transcriptFingerprint)
        || (committed.promptCount === active.promptCount && committed.transcriptFingerprint === active.transcriptFingerprint));
      const before = completedActive ? committed : baseline;
      const after = completedActive ? late : baselineTranslation?.();
      if (!after || committed.promptCount !== before.promptCount || committed.transcriptFingerprint !== before.transcriptFingerprint
        || !existsSync(counterPath(paths, session))) return;
      const successful = latestCapturedPromptCount(paths, session, committed);
      if (!successful.captureFilename || !successful.captureTimestamp) return;
      persistCaptureProgress(paths, { sessionId: session, captureFilename: successful.captureFilename,
        captureTimestamp: successful.captureTimestamp, ...after });
      writeJsonAtomic(progressPath(paths, session), after);
      writeFileSync(counterPath(paths, session), String(after.promptCount), "utf8");
      const retainedCount = realUserPromptCount(readSessionEntries(ctx));
      aliasServicedWindow(session, before, retainedCount + before.promptCount - after.promptCount, after, retainedCount);
    } };
  });
  const cancelTrimming = (abortedTurn?: Parameters<typeof trimming.cancel>[0]) => {
    trimCheckpoint = undefined;
    trimming.cancel(abortedTurn);
  };
  const resetSessionTrimming = () => {
    translatedCapture = undefined;
    cancelTrimming();
  };
  for (const event of ["session_before_switch", "session_before_fork", "session_shutdown"]) pi.on(event, resetSessionTrimming);

  pi.on("session_start", (_event, ctx) => {
    resetSessionTrimming();
    if (isChildSession(ctx)) return;
    queuedLaunches.clear();
    const vaultExisted = existsSync(paths.vaultRoot);
    ensureDirs(paths);
    // Entrypoint owns production first initialization. The fallback below keeps
    // the extension independently usable in tests/development, while the durable
    // marker prevents a later missing or corrupt R2 restore from being rebaselined.
    if (!existsSync(paths.vaultInitializationFile)) {
      if (!vaultExisted && !existsSync(paths.vaultManifestFile)) {
        try { commitVaultManifest(paths); } catch {
          warnIncompleteVaultScan(ctx);
          return;
        }
      }
      writeFileSync(paths.vaultInitializationFile, "1\n", "utf8");
    }
  });

  const reconcileEligibility = (ctx: any, prompt?: string, snapshot?: any[]) => {
    if (!snapshot && isChildSession(ctx)) return;
    // A rename may precede asynchronous readback. Do not stage a recovery capture
    // in that short window; the existing next owner boundary reconciles it.
    if (trimCheckpoint?.owner.sessionId === sessionId(ctx)
      && trimCheckpoint.owner.file === ctx.sessionManager.getSessionFile()) return;
    ensureDirs(paths);
    const entries = snapshot ?? readSessionEntries(ctx);
    const session = sessionId(ctx);
    if (rejected.retry?.()) delete rejected.retry;
    refreshPendingVaultRequest(paths, dependencies, entries, session, ctx);

    if (prompt !== undefined && isSyntheticPrompt(prompt)) return;

    const countFile = counterPath(paths, session);
    const counterExists = existsSync(countFile);
    const progress = committedMemoryProgress(paths, session);
    const persistedMessages = sessionMessages(entries);
    if (persistedMessages.length === 0) return;
    const messages = prompt === undefined ? persistedMessages : withCurrentPrompt(persistedMessages, prompt);
    const currentCount = realUserPromptCount(messages);
    const rebased = currentCount < progress.promptCount || (progress.transcriptFingerprint !== undefined
      && realUserPromptFingerprint(messages, progress.promptCount) !== progress.transcriptFingerprint);
    const lastCount = rebased ? 0 : progress.promptCount;
    const resumed = isResumedSession(counterExists, currentCount);
    const cadenceDue = rebased || resumed || shouldCapture(currentCount - lastCount);
    const cadenceKey = cadenceWindowKey(session, progress, currentCount, lastCount);
    const cadencePending = cadenceDue && !queuedLaunches.has(cadenceKey);
    const vaultRetryKey = `vault-scan:${session}`;
    if (cadencePending) {
      queuedLaunches.add(cadenceKey);
      trimming.markDue(ctx);
    }
    const blocker = blockedRevision(paths);
    if (blocker && blocker === vaultGraphRevision(paths.vaultRoot)) {
      announceVaultBlock(pi, paths);
    } else if (blocker) {
      const path = vaultBlockPath(paths);
      withVaultClaim(spawnSync, path, () => {
        const active = parseActiveExtractionRequest(readJson(path));
        if (blockedRevision(paths) !== blocker) return false;
        safeUnlink(path);
        if (active) safeUnlink(`${path}.${active.requestId}.recheck`);
        return true;
      });
      queuedLaunches.add(vaultRetryKey);
    }
    if (cadencePending || queuedLaunches.has(vaultRetryKey)) {
      if (detectNewVaultRequestWhenNoneExists(pi, paths, dependencies, session, ctx)) {
        queuedLaunches.delete(vaultRetryKey);
      } else {
        // Retain this opportunity even if memory commits before the next owner boundary.
        queuedLaunches.add(vaultRetryKey);
      }
    }
    const active = readActiveMemoryRequest(paths, session);
    if (active) {
      const facts = extractionTranscriptFacts({
        entries,
        requestId: active.request.requestId,
        job: "memory-capture",
        now: dependencies.now(),
        successQualifies: () => memorySuccessQualifies(paths, active.request),
      });
      const frontier = captureProgress(active.request, messages, translatedCapture);
      if (frontier === active.request && translatedCapture?.requestId === active.request.requestId) translatedCapture = undefined;
      const activePrefixChanged = currentCount < frontier.promptCount
        || (frontier.transcriptFingerprint !== undefined
          && realUserPromptFingerprint(messages, frontier.promptCount) !== frontier.transcriptFingerprint);
      if (facts.giveup && (activePrefixChanged || shouldCapture(currentCount - frontier.promptCount))) {
        const replacement = createMemoryRequest({
          paths,
          dependencies,
          session,
          promptCount: currentCount,
          afterPromptCount: lastCount,
          messages,
          timezone: process.env.USER_TIMEZONE || process.env.TZ || undefined,
        });
        if (replacement) {
          if (activePrefixChanged) {
            trimming.markDue(ctx);
            if (detectNewVaultRequestWhenNoneExists(pi, paths, dependencies, session, ctx)) queuedLaunches.delete(vaultRetryKey);
            else queuedLaunches.add(vaultRetryKey);
          }
          safeUnlink(active.executionPath);
        }
      }
      return;
    }

    if (!rebased && isFirstMessage(counterExists, currentCount) && progress.promptCount === 0) {
      writeFileSync(countFile, String(currentCount), "utf8");
      return;
    }
    if (!rebased && !resumed && !shouldCapture(currentCount - lastCount)) return;
    createMemoryRequest({
      paths,
      dependencies,
      session,
      promptCount: currentCount,
      afterPromptCount: lastCount,
      messages,
      timezone: process.env.USER_TIMEZONE || process.env.TZ || undefined,
    });
  };
  pi.on("before_agent_start", (event, ctx) => reconcileEligibility(ctx, String(event?.prompt ?? "")));

  const advanceExtraction = (ctx: any) => {
    // Only the persisted-header fallback needs the history before the child guard.
    let persisted: string | undefined;
    if (isChildSession(ctx, () => (persisted = readSessionHistory(ctx)))) return;
    ensureDirs(paths);
    const entries = parseSessionEntries(persisted ?? readSessionHistory(ctx));
    const session = sessionId(ctx);
    const beforeTranslation = translatedCapture ? committedMemoryProgress(paths, session) : undefined;
    const translatedSuccess = finalizeMemorySuccess(paths, dependencies, entries, session, translatedCapture);
    if (translatedSuccess && beforeTranslation) {
      const count = realUserPromptCount(entries);
      aliasServicedWindow(session, beforeTranslation, count, translatedSuccess, count);
    }
    if (translatedCapture && !readActiveMemoryRequest(paths, session)) translatedCapture = undefined;
    if (!finalizeVaultSuccess(pi, paths, dependencies, entries, session, ctx)) {
      queuedLaunches.add(`vault-scan:${session}`);
    }
    // Queued real prompts may cross a boundary inside the current agent run.
    // Reconcile at the existing completed-turn/settlement owner, without a new wakeup.
    // Finalization and eligibility share this boundary only. The next event reads fresh history.
    reconcileEligibility(ctx, undefined, entries);
    const memory = readActiveMemoryRequest(paths, session)?.request;
    const activeVault = readActiveVaultRequest(paths);
    const vault = !activeVault?.request.ownerSessionId || activeVault.request.ownerSessionId === session
      ? activeVault
      : undefined;
    sendDueExtractionMessages(pi, paths, dependencies, entries, memory, vault, queuedLaunches, rejected, trimming.collect(ctx));
  };
  pi.on("turn_end", (event, ctx) => {
    const message = event.message;
    if (event.outcome === "aborted" || ctx.signal?.aborted) { cancelTrimming(ctx); return; }
    if (message?.role !== "assistant" || message.stopReason !== "stop"
      || !Array.isArray(message.content) || message.content.some((block: any) => block.type === "toolCall")) return;
    advanceExtraction(ctx);
  });
  pi.on("agent_settled", (event, ctx) => { if (event?.aborted || ctx.signal?.aborted) cancelTrimming(ctx); else advanceExtraction(ctx); });
}

export default function memoryVault(pi: ExtensionAPI): void {
  registerMemoryVault(pi as unknown as MemoryVaultPi, defaultDependencies);
}
