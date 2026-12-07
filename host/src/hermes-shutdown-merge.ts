import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { HermesInferenceError } from './hermes-shutdown-inference.js';

export const HERMES_MERGE_FILES = ['global/USER.md', 'global/MEMORY.md', 'global/failures.md', 'Projects/workspace/MEMORY.md'] as const;
const files = HERMES_MERGE_FILES;
type File = typeof files[number];
type Store<T> = Record<File, T>;
type SavedSnapshot = { owner: string; sessionId: string; generation: number; intent: string; snapshotId: string };
type MergeResult = { status: 'pending' | 'skipped' } | { status: 'merged'; receipt: { source: SavedSnapshot } };
type MergeStage = 'snapshot-read' | 'delta-validation' | 'master-read' | 'inference' | 'candidate-validation' | 'master-write' | 'master-readback';
type InferenceStage = 'inference-edit' | 'inference-repair' | 'inference-verify' | 'inference-recheck';
type VerdictFailure = 'verdict-not-object' | 'verdict-file-invalid' | 'verdict-issue-list-invalid' | 'verdict-issue-invalid'
  | 'verdict-reference-invalid' | 'verdict-issue-duplicate';
export type HermesMergeDiagnostic = { stage: MergeStage | InferenceStage | 'profile-read'; reason: 'failed' | 'deadline' | 'canceled' | 'baseline-missing' | 'default-model' | HermesInferenceError['reason'] | VerdictFailure };
class InferenceStageError extends Error {
  readonly stage: InferenceStage;
  constructor(stage: InferenceStage, cause: unknown) {
    super('Hermes inference stage failed', { cause });
    this.stage = stage;
  }
}

async function duringInference<T>(stage: InferenceStage, work: () => T | Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { throw new InferenceStageError(stage, error); }
}

export interface HermesMergeStorage {
  loadSnapshot(source: SavedSnapshot, signal: AbortSignal): Promise<{ baseline: Store<Uint8Array> | null; files: Store<Uint8Array> }>;
  readMaster(file: File, signal: AbortSignal): Promise<Uint8Array | null>;
  writeMaster(file: File, body: Uint8Array, signal: AbortSignal): Promise<void>;
}

const maxUnits = 150_000;
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const mapFiles = <T>(read: (file: File) => T) => Object.fromEntries(files.map(file => [file, read(file)])) as Store<T>;

function entries(text: string): string[] {
  const value = text.replace(/\r\n/g, '\n').trim();
  if (value.includes('\0')) throw new Error('Invalid Hermes Markdown');
  if (!value) return [];
  const parts = value.split('\n§\n').map(entry => entry.trim());
  if (parts.some(entry => !entry || /^\s*§\s*$/m.test(entry))) throw new Error('Invalid Hermes entry boundary');
  return parts;
}

function comparable(raw: string): string {
  // Stock Hermes stores timestamps in an optional last-line HTML comment;
  // keep project scope material even when the dates are the only text removed.
  const metadata = raw.match(/^(.*?)\s*<!--\s*created=([^,]+),\s*last=([^,>]+)(?:,\s*project64=([A-Za-z0-9_-]+))?\s*-->\s*$/s);
  return metadata ? metadata[1].trim() + (metadata[4] ? ` <!-- project64=${metadata[4]} -->` : '') : raw;
}

function candidate(value: Store<Uint8Array>): Store<Uint8Array> {
  if (!value || Object.keys(value).length !== files.length) throw new Error('Incomplete merge candidate');
  return mapFiles(file => {
    const bytes = value[file];
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxUnits * 4) throw new Error('Invalid candidate size');
    const text = decode(bytes);
    if (text.length > maxUnits) throw new Error('Candidate exceeds maximum size');
    entries(text);
    return bytes;
  });
}

type FileDiff = { added: string[]; removed: string[]; delta: string[]; alreadyPresent: number[]; retained?: string[] };
type RepairCheck = { instructions: string; newlyRemoved: string[]; finalFile?: string };
const defectFields = { missing: 'delta', lost: 'removed', unsupported: 'added', 'repair-loss': 'newlyRemoved' } as const;
const evidencePrefixes = { delta: 'd', removed: 'r', added: 'a', newlyRemoved: 'n' } as const;
const evidenceRef = (field: keyof typeof evidencePrefixes, index: number) => `${evidencePrefixes[field]}${index + 1}`;
const referenceEntries = (field: keyof typeof evidencePrefixes, entries: string[]) =>
  entries.map((text, index) => ({ ref: evidenceRef(field, index), text }));

export function hermesVerifierEvidence(diffs: Partial<Store<FileDiff>>, recheck?: Partial<Store<RepairCheck>>) {
  return Object.fromEntries(Object.entries(diffs).map(([file, diff]) => {
    const repair = recheck?.[file as File];
    return [file, { ...diff, delta: referenceEntries('delta', diff.delta), removed: referenceEntries('removed', diff.removed),
      added: referenceEntries('added', diff.added), alreadyPresent: diff.alreadyPresent.map(index => evidenceRef('delta', index)),
      ...(repair && { ...repair, newlyRemoved: referenceEntries('newlyRemoved', repair.newlyRemoved) }) }];
  }));
}
const defectInstructions = { missing: 'Retain the essential saved fact', lost: 'Restore the unrelated existing fact',
  unsupported: 'Correct or remove the unsupported, contradictory or misplaced addition',
  'repair-loss': 'Restore the durable fact lost during repair' } as const;
type FileAgent = { run(correction?: string): Promise<void>; close(): void };

/** Each agent edits one preseeded stage. Only the merge coordinator can publish. */
export async function stageHermesCandidates(input: {
  masters: Store<string>;
  changes: Store<string[]>;
  signal: AbortSignal;
  openAgent(input: { file: File; master: string; changes: string[]; directory: string; signal: AbortSignal;
    edit(before: string | null, after: string): void }): FileAgent | Promise<FileAgent>;
  verify(diffs: Partial<Store<FileDiff>>, signal: AbortSignal, recheck?: Partial<Store<RepairCheck>>): Promise<unknown> | unknown;
}): Promise<Store<Uint8Array>> {
  input.signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), 'hermes-merge-'));
  const cancel = new AbortController();
  const signal = AbortSignal.any([input.signal, cancel.signal]);
  const agents = new Map<File, (correction?: string) => Promise<void>>();
  const opened: FileAgent[] = [];
  const stages = mapFiles(file => join(directory, String(files.indexOf(file))));
  const originals = mapFiles(file => Buffer.from(input.masters[file]));
  const eligible = files.filter(file => input.changes[file].length || input.masters[file].length > maxUnits);

  const group = async (runs: Promise<void>[]) => {
    try { await Promise.all(runs); }
    catch (error) {
      cancel.abort(error);
      await Promise.allSettled(runs);
      throw error;
    }
  };
  const snapshot = () => {
    signal.throwIfAborted();
    return mapFiles(file => agents.has(file) ? readFileSync(stages[file]) : originals[file]);
  };
  const diff = (file: File, output: Store<Uint8Array>, includeRetained = false): FileDiff => {
    const old = new Set(entries(input.masters[file])), next = new Set(entries(decode(output[file])));
    const matching = new Set([...old].map(comparable));
    const delta = input.changes[file];
    const added = [...next].filter(entry => !old.has(entry));
    const result: FileDiff = { added, removed: [...old].filter(entry => !next.has(entry)),
      delta, alreadyPresent: delta.flatMap((entry, index) => matching.has(comparable(entry)) ? [index] : []) };
    if (includeRetained && added.length) {
      const retained: string[] = [];
      let units = 0;
      for (const entry of next) {
        if (!old.has(entry)) continue;
        // Bound initial evidence even when the stage still needs shortening.
        const size = entry.length + (retained.length ? 3 : 0);
        if (units + size > maxUnits) continue;
        retained.push(entry);
        units += size;
      }
      if (retained.length) result.retained = retained;
    }
    return result;
  };
  const invalidVerdict = (stage: 'inference-verify' | 'inference-recheck', reason: VerdictFailure) =>
    new InferenceStageError(stage, Object.assign(new Error('Hermes verifier verdict rejected'), { name: 'HermesInferenceError', reason }));
  const review = async (diffs: Partial<Store<FileDiff>>, recheck?: Partial<Store<RepairCheck>>) => {
    const stage = recheck ? 'inference-recheck' : 'inference-verify';
    const found = Object.keys(diffs).length ? await duringInference(stage, () => input.verify(diffs, signal, recheck)) : {};
    signal.throwIfAborted();
    if (!found || typeof found !== 'object' || Array.isArray(found)) throw invalidVerdict(stage, 'verdict-not-object');
    return Object.entries(found);
  };
  try {
    await group(eligible.map(async file => {
      signal.throwIfAborted();
      writeFileSync(stages[file], originals[file], { flag: 'wx', mode: 0o600 });
      let editing = false;
      const agent = await duringInference('inference-edit', () => input.openAgent({ file, master: input.masters[file], changes: input.changes[file], directory, signal,
        edit(before, after) {
          signal.throwIfAborted();
          if (!editing) throw new Error('Inactive Hermes file agent');
          const text = decode(readFileSync(stages[file]));
          const at = before === null ? -1 : text.indexOf(before);
          if (before !== null && (!before || at < 0 || text.indexOf(before, at + 1) !== -1)) {
            throw new Error('Use an exact, unique fragment from the staged file');
          }
          const next = before === null ? `${text}${text.trim() ? '\n§\n' : ''}${after}`
            : text.slice(0, at) + after + text.slice(at + before.length);
          if (next.length > maxUnits && next.length >= text.length) throw new Error('Hermes staged edit exceeds size limit');
          entries(next);
          writeFileSync(stages[file], next);
        },
      }));
      opened.push(agent);
      const run = async (correction?: string) => {
        signal.throwIfAborted();
        editing = true;
        try { await duringInference(correction ? 'inference-repair' : 'inference-edit', () => agent.run(correction)); }
        finally { editing = false; }
      };
      agents.set(file, run);
      await run();
    }));
    let output = snapshot();
    let scope = eligible;
    let recheck: Partial<Store<RepairCheck>> | undefined;
    // Keep repair losses visible across rounds until restored or approved.
    const removedDuringRepair = new Map<File, Set<string>>();
    for (;;) {
      signal.throwIfAborted();
      const stage = recheck ? 'inference-recheck' : 'inference-verify';
      const diffs: Partial<Store<FileDiff>> = {};
      const repairs: Partial<Store<string[]>> = {};
      for (const file of scope) {
        diffs[file] = diff(file, output, !recheck);
        if (decode(output[file]).length > maxUnits) {
          repairs[file] = [`Shorten this file to ${maxUnits} UTF-16 units without dropping distinct durable facts.`];
        }
      }
      for (const [file, issues] of await review(diffs, recheck)) {
        const key = file as File;
        const evidence = Object.hasOwn(diffs, file) ? diffs[key] : undefined;
        if (!evidence) throw invalidVerdict(stage, 'verdict-file-invalid');
        const newlyRemoved = recheck?.[key]?.newlyRemoved ?? [];
        const references = { ...evidence, newlyRemoved };
        if (!Array.isArray(issues) || !issues.length
          || issues.length > evidence.delta.length + evidence.removed.length + evidence.added.length + newlyRemoved.length) {
          throw invalidVerdict(stage, 'verdict-issue-list-invalid');
        }
        const seen = new Set<string>();
        const instructions = repairs[key] ??= [];
        for (const issue of issues) {
          if (!issue || typeof issue !== 'object' || Array.isArray(issue) || Object.keys(issue).length !== 2) {
            throw invalidVerdict(stage, 'verdict-issue-invalid');
          }
          const { code, ref } = issue as { code?: unknown; ref?: unknown };
          if (typeof code !== 'string' || !Object.hasOwn(defectFields, code) || typeof ref !== 'string') {
            throw invalidVerdict(stage, 'verdict-issue-invalid');
          }
          const defect = code as keyof typeof defectFields;
          const field = defectFields[defect];
          const entry = references[field].find((_entry, index) => evidenceRef(field, index) === ref);
          if (entry === undefined) throw invalidVerdict(stage, 'verdict-reference-invalid');
          if (seen.has(ref)) throw invalidVerdict(stage, 'verdict-issue-duplicate');
          seen.add(ref);
          instructions.push(`${defectInstructions[defect]}: ${JSON.stringify(entry)}`);
        }
      }
      scope = scope.filter(file => repairs[file] !== undefined);
      if (!scope.length) break;
      const beforeRepair = output;
      await group(scope.map(file => agents.get(file)!(repairs[file]!.join('\n'))));
      output = snapshot();
      candidate(output);
      recheck = {};
      for (const file of scope) {
        const finalDiff = diff(file, output);
        const finalFile = decode(output[file]);
        const retained = new Set(entries(finalFile).map(comparable));
        const removed = removedDuringRepair.get(file) ?? new Set<string>();
        for (const entry of entries(decode(beforeRepair[file]))) {
          if (!retained.has(comparable(entry))) removed.add(entry);
        }
        for (const entry of removed) if (retained.has(comparable(entry))) removed.delete(entry);
        removedDuringRepair.set(file, removed);
        const newlyRemoved = [...removed];
        recheck[file] = { instructions: repairs[file]!.join('\n'), newlyRemoved,
          ...(finalDiff.added.length || finalDiff.removed.length || newlyRemoved.length ? { finalFile } : {}) };
      }
    }
    return candidate(output);
  } finally {
    cancel.abort();
    try { for (const agent of opened) agent.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
}

/** Race only at I/O boundaries; no continuation can publish after abort. */
async function bounded<T>(signal: AbortSignal, work: () => Promise<T> | T): Promise<T> {
  signal.throwIfAborted();
  let cancel = () => {};
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([Promise.resolve().then(() => { signal.throwIfAborted(); return work(); }), stopped]); }
  finally { signal.removeEventListener('abort', cancel); }
}

/** Inference proposes bytes; only this worker validates and syncs the masters. */
export async function runHermesShutdownMerge(input: {
  source: SavedSnapshot;
  deadline: number;
  signal: AbortSignal;
  storage: HermesMergeStorage;
  onFailure?(diagnostic: HermesMergeDiagnostic): void;
  infer(request: { masters: Store<string>; changes: Store<string[]>; signal: AbortSignal }): Promise<Store<Uint8Array>> | Store<Uint8Array>;
}): Promise<MergeResult> {
  const { storage, source, deadline } = input;
  let stage: MergeStage | InferenceStage = 'snapshot-read';
  const pending = (reason: HermesMergeDiagnostic['reason']): MergeResult => {
    input.onFailure?.({ stage, reason });
    return { status: 'pending' };
  };
  if (input.signal.aborted) return pending('canceled');
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) return pending('deadline');
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), deadline - Date.now());
  const signal = AbortSignal.any([input.signal, timeout.signal]);
  const check = () => {
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw new Error('Merge deadline expired');
  };
  const request = <T>(work: () => Promise<T> | T) => { check(); return bounded(signal, work); };
  try {
    const saved = await request(() => storage.loadSnapshot(source, signal));
    if (!saved.baseline) return pending('baseline-missing');
    stage = 'delta-validation';
    const baseline = saved.baseline;
    const changes = mapFiles(file => {
      const inherited = new Set(entries(decode(baseline[file])).map(comparable));
      return [...new Set(entries(decode(saved.files[file])).map(comparable))].filter(entry => !inherited.has(entry));
    });
    if (Object.values(changes).every(list => !list.length)) return { status: 'skipped' };
    stage = 'master-read';
    const masters = {} as Store<string>;
    for (const file of files) masters[file] = decode(await request(() => storage.readMaster(file, signal)) ?? Buffer.alloc(0));
    stage = 'inference';
    const proposed = await request(() => input.infer({ masters, changes, signal }));
    stage = 'candidate-validation';
    const output = candidate(proposed);
    stage = 'master-write';
    // Wait for the active rclone process to exit before settling the writer.
    for (const file of files) {
      check();
      await storage.writeMaster(file, output[file], signal);
    }
    stage = 'master-readback';
    for (const file of files) {
      const actual = await request(() => storage.readMaster(file, signal));
      if (!actual || digest(actual) !== digest(output[file])) throw new Error('Unverified Hermes master');
    }
    check();
    return { status: 'merged', receipt: { source } };
  } catch (failure) {
    const error = failure instanceof InferenceStageError ? failure.cause : failure;
    // Keep the existing default-model code for the recovery guidance.
    if (failure instanceof InferenceStageError && !(error instanceof Error && error.name === 'PiDefaultModelError')) stage = failure.stage;
    const reason = error instanceof Error && error.name === 'HermesInferenceError' && 'reason' in error ? error.reason : undefined;
    return pending(Date.now() >= deadline || timeout.signal.aborted ? 'deadline' : input.signal.aborted ? 'canceled'
      : stage.startsWith('inference') && typeof reason === 'string'
        && /^(?:setup-failed|transport|auth-rejected|rate-limited|upstream-unavailable|request-rejected|request-failed|response-invalid|empty-response|output-truncated|unexpected-tool-call|verdict-(?:json-invalid|not-object|file-invalid|issue-list-invalid|issue-invalid|reference-invalid|issue-duplicate))$/.test(reason)
        ? reason as HermesInferenceError['reason'] | VerdictFailure
        : error instanceof Error && error.name === 'PiDefaultModelError' ? 'default-model' : 'failed');
  }
  finally { clearTimeout(timer); }
}

/** Stable identity of the actual bytes acknowledged by a final save. */
export function hermesSnapshotDigest(baseline: Store<Uint8Array>, active: Store<Uint8Array>): string {
  return digest(Buffer.from(JSON.stringify(files.map(file => [file, digest(baseline[file]), digest(active[file])]))));
}

const memoryRoot = 'Vault/Memory/';
const hexDigest = /^[0-9a-f]{64}$/;
const maxRead = 4 * 1024 * 1024;

export function parseHermesBaseline(bytes: Uint8Array): Store<Uint8Array> {
  const original = JSON.parse(decode(bytes)) as Store<string> | null;
  // Reseed proof is for restart acknowledgement, not part of the memory delta.
  if (!original || Object.keys(original).some(key => key !== '_reseed' && !files.includes(key as File))
    || !files.every(file => typeof original[file] === 'string')) throw new Error('Invalid Hermes baseline');
  return mapFiles(file => Buffer.from(original[file]));
}

/** Follow the persisted Pi leaf, without using a response's physical model or another branch. */
function savedPiModel(transcript: string, id: string, cwd: string, signal: AbortSignal) {
  const end = transcript.indexOf('\n');
  if (end < 0 || !transcript.endsWith('\n')) return;
  const header = JSON.parse(transcript.slice(0, end));
  if (header?.type !== 'session' || header.id !== id || header.cwd !== cwd || ![1, 2, 3].includes(header.version)) return;
  type Selection = { provider: string; model: string };
  const models = new Map<string, Selection | undefined>();
  let model: Selection | undefined;
  for (let start = end + 1; start < transcript.length;) {
    signal.throwIfAborted();
    const next = transcript.indexOf('\n', start);
    const entry = JSON.parse(transcript.slice(start, next));
    start = next + 1;
    if (!entry || typeof entry.id !== 'string' || models.has(entry.id)
      || (entry.parentId !== null && typeof entry.parentId !== 'string')) return;
    model = entry.parentId === null ? undefined : models.get(entry.parentId);
    if (entry.type === 'model_change') {
      if (typeof entry.provider !== 'string' || !entry.provider || typeof entry.modelId !== 'string' || !entry.modelId) return;
      model = { provider: entry.provider, model: entry.modelId };
    }
    models.set(entry.id, model);
  }
  return model;
}

/** Exact-object transfers through the same owner-scoped config as final save. */
export function createHermesMergeStorage({ bucket, configFile, home, env = process.env }: {
  bucket: string; configFile: string; home: string; env?: NodeJS.ProcessEnv;
}) {
  if (!/^[a-z0-9][a-z0-9.-]{0,62}$/.test(bucket) || bucket.endsWith('.') || !isAbsolute(configFile) || !isAbsolute(home)) {
    throw new Error('Invalid Hermes rclone configuration');
  }
  const remote = `r2:${bucket}/`;
  const run = (args: string[], signal: AbortSignal, limit: number, input?: Uint8Array, emptyRead = false) => {
    signal.throwIfAborted();
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn('rclone', [...args, '--config', configFile, '--contimeout', '5s', '--timeout', '15s',
        '--retries', '1', '--low-level-retries', '1'], {
        env: { ...env, CODEFLARE_RCLONE_HERMES_EMPTY_READ: emptyRead ? '1' : '0' },
        signal, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'],
      });
      const chunks: Buffer[] = [];
      let size = 0, failed = false;
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) { failed = true; child.kill('SIGKILL'); }
        else chunks.push(chunk);
      });
      child.on('error', () => { failed = true; });
      child.stdin.on('error', () => { failed = true; });
      child.once('close', code => {
        if (signal.aborted) reject(signal.reason);
        else if (code !== 0 || failed) reject(new Error('Hermes rclone transfer failed'));
        else resolve(Buffer.concat(chunks));
      });
      child.stdin.end(input);
    });
  };
  const read = async (key: string, signal: AbortSignal, limit = maxRead) => {
    const listed = (await run(['lsf', remote, '--recursive', '--files-only', '--include', `/${key}`], signal, 1024)).toString();
    if (!listed) return null;
    if (listed !== `${key}\n`) throw new Error('Unexpected Hermes object listing');
    // Use the exact object, not a broad filter or a recursive master transfer.
    return run(['cat', remote + key], signal, limit, undefined, key.endsWith('.md'));
  };
  const masterKey = (file: File) => memoryRoot + file.replace(/^global\//, '');
  const saveLocalMaster = async (key: string, bytes: Uint8Array, signal: AbortSignal) => {
    const parts = key.split('/');
    const name = parts.pop()!;
    let parent = home;
    for (const part of parts) {
      parent = join(parent, part);
      await mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
      if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid Hermes master directory');
    }
    const path = join(parent, name);
    const prior = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (prior && !prior.isFile()) throw new Error('Invalid Hermes master file');
    // Match the existing bisync exclusion for local Hermes atomic writes.
    const staging = await mkdtemp(join(parent, '.tmp-'));
    const temporary = join(staging, 'write.tmp');
    try {
      await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx', signal });
      signal.throwIfAborted();
      await rename(temporary, path);
    } finally { await rm(staging, { recursive: true, force: true }); }
  };
  const readSnapshot = async (sessionId: string, signal: AbortSignal) => {
    if (!/^[a-z0-9]{8,24}$/.test(sessionId)) throw new Error('Invalid Hermes session');
    const prefix = `${memoryRoot}Sessions/${sessionId}/`;
    const object = await read(`${prefix}baseline.json`, signal);
    if (!object) return null;
    const baseline = parseHermesBaseline(object);
    const active = {} as Store<Uint8Array>;
    for (const file of files) {
      const saved = await read(prefix + file, signal);
      if (!saved) throw new Error('Incomplete Hermes snapshot');
      active[file] = saved;
    }
    return { baseline, files: active, snapshotId: hermesSnapshotDigest(baseline, active) };
  };
  return {
    async readBoundPiModel(sessionId: string, mode: 'classic' | 'herdr', cwd: string, signal: AbortSignal) {
      if (!/^[a-z0-9]{8,24}$/.test(sessionId) || !isAbsolute(cwd)) return;
      const slug = cwd.slice(1).replace(/[\\/:]/g, '-');
      if (!/^[A-Za-z0-9_.-]+$/.test(slug)) return;
      const binding = await read(`.codeflare/${mode}/sessions/cf-${sessionId}/agent-session-id`, signal, 256);
      if (!binding) return;
      const id = decode(binding).trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/.test(id)) return;
      const store = `.pi/agent/sessions/--${slug}--`;
      const suffix = `_${id}.jsonl`;
      const names = decode(await run(['lsf', `${remote}${store}`, '--files-only', '--include', `*${suffix}`], signal, 4096)).trimEnd().split('\n');
      const [name] = names;
      if (names.length !== 1 || !/^[A-Za-z0-9_.-]+$/.test(name) || name.includes('.conflict') || !name.endsWith(suffix)) return;
      const transcript = decode(await run(['cat', `${remote}${store}/${name}`], signal, 64 * 1024 * 1024));
      return savedPiModel(transcript, id, cwd, signal);
    },
    async identifyDurableSnapshot(sessionId: string, signal: AbortSignal) {
      if (!/^[a-z0-9]{8,24}$/.test(sessionId)) return null;
      const marker = await read(`${memoryRoot}Sessions/${sessionId}/session-id`, signal, 128);
      if (!marker || decode(marker).trim() !== sessionId) return null;
      const snapshot = await readSnapshot(sessionId, signal);
      if (!snapshot) return null;
      for (const file of files) {
        entries(decode(snapshot.baseline[file]));
        entries(decode(snapshot.files[file]));
      }
      return snapshot.snapshotId;
    },
    async loadSnapshot(source: SavedSnapshot, signal: AbortSignal) {
      if (source.owner !== bucket || !hexDigest.test(source.snapshotId)) throw new Error('Invalid Hermes saved snapshot');
      const snapshot = await readSnapshot(source.sessionId, signal);
      if (!snapshot) return { baseline: null, files: mapFiles(() => Buffer.alloc(0)) };
      if (snapshot.snapshotId !== source.snapshotId) throw new Error('Saved Hermes snapshot changed');
      return snapshot;
    },
    async readMaster(file: File, signal: AbortSignal) {
      const key = masterKey(file);
      const bytes = await read(key, signal);
      await saveLocalMaster(key, bytes ?? Buffer.alloc(0), signal);
      return bytes;
    },
    async writeMaster(file: File, body: Uint8Array, signal: AbortSignal) {
      const key = masterKey(file);
      await saveLocalMaster(key, body, signal);
      await run(['rcat', remote + key, '--size', String(body.byteLength), '--s3-no-head'], signal, 0, body);
    },
    readProfile(file: 'settings.json' | 'auth.json', signal: AbortSignal) {
      return read(`.pi/agent/${file}`, signal, 1024 * 1024);
    },
  };
}
