// @impl REQ-AGENT-341 AC3, AC5
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export interface Task {
  id: number;
  subject: string;
  description?: string;
  activeForm?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'deleted';
  blockedBy?: number[];
  owner?: string;
  metadata?: Record<string, unknown>;
}
export interface Candidate { toolCallId: string; before: Task; after: Task }
interface Receipt { id: string; command: string; ok: boolean; output: string }
export interface ObservedReceipt extends Receipt { artifacts: string }
interface Criterion { id: string; requirement: string; edges: string[]; check: string }
interface Section { path: string; heading: string }
interface Contract { criteria: Criterion[]; files: string[]; sections?: Section[] }
interface BlobRef { oid: string; mode: string }
interface FileState {
  path: string;
  root: string | null;
  branch: string | null;
  head: string | null;
  committed: BlobRef | null;
  index: BlobRef | null;
  worktree: BlobRef | null;
}
// Key by path digest, not declaration order. No task text or file bodies in checkpoints.
export type Baseline = Record<string, {
  scope: string; head: string | null; checkout?: string; firstCommit?: string;
}>;
type Evidence =
  | ({ kind: 'receipt' } & Receipt)
  | ({ id: string; kind: 'section'; text: string } & Section)
  | ({ id: string; kind: 'file'; base?: BlobRef | null; contents: Record<string, string> } & FileState);
interface Input {
  cwd: string;
  attempt: string;
  task: Task;
  dependencies: Task[];
  acceptedDependencyIds: number[];
  receipts: ObservedReceipt[];
  baseline?: Baseline;
}
export interface Packet {
  attempt: string;
  task: Pick<Task, 'id' | 'subject' | 'description'>;
  criteria: Criterion[];
  dependencies: Pick<Task, 'id' | 'status'>[];
  acceptedDependencyIds: number[];
  evidence: Evidence[];
}

// Bound individual synchronous file reads, not the number of requirements or the review packet.
const FILE_BYTES = 1024 * 1024;
const MAX_REASON = 4096;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sensitiveAssignment = /\b[\w-]{0,64}(?:authorization|cookie|token|secret|password|passwd|api[_-]?key|access[_-]?key|credentials?)["']?\s*[:=]\s*\S/i;

/** Reject the whole input, not a redacted or truncated substitute for the evidence. */
export function safeText(value: string): boolean {
  return typeof value === 'string'
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(value)
    && !sensitiveAssignment.test(value) && !/\b(?:bearer\s+\S+|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA)[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(value)
    && !/:\/\/[^\s/]+@|["']role["']\s*:\s*["'](?:system|assistant|toolResult)["']/i.test(value)
    && !/\bsystem[_-]?prompt["']?\s*[:=]|\b(?:ghs_|glpat-|npm_)[\w-]{12,}/i.test(value);
}

class EvidenceError extends Error { override name = 'EvidenceError'; }
export function evidenceProblem(error: unknown): string {
  return error instanceof EvidenceError ? error.message : 'Cannot verify evidence. Check the declaration and repository.';
}
function requireProof(ok: unknown, message = 'Invalid or incomplete validation contract.'): asserts ok {
  if (!ok) throw new EvidenceError(message);
}
function guarded<T>(read: () => T): T {
  try { return read(); } catch (error) {
    // Never surface fs/git diagnostics, user-controlled paths or document contents.
    if (error instanceof EvidenceError) throw error;
    throw new EvidenceError('Cannot verify evidence. Check file access and repository identity.');
  }
}
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const unique = (values: unknown[]) => new Set(values).size === values.length;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// Screen all quoted fields, including keys and values of changed metadata, before cloning or I/O.
function screen(input: unknown) {
  function visit(value: unknown, depth: number) {
    requireProof(depth < 16, 'Invalid validation evidence.');
    if (typeof value === 'string') {
      requireProof(safeText(value), 'Remove unsafe validation text.');
    } else if (value && typeof value === 'object') {
      requireProof(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
      for (const key of Object.keys(value)) {
        visit(key, depth + 1);
        requireProof(!sensitiveAssignment.test(`${key}=x`) && !/^(?:systemPrompt|transcript|messages|__proto__)$/i.test(key), 'Remove sensitive validation metadata.');
        visit((value as Record<string, unknown>)[key], depth + 1);
      }
    } else requireProof(value == null || typeof value === 'boolean' || Number.isFinite(value));
  }
  visit(input, 0);
}

function checkPath(path: string) {
  requireProof(nonempty(path) && path.length <= 512 && path.split('/').every(part =>
    /^(?:[\w@][\w .@+()[\]-]*|\.github|\.gitignore)$/.test(part) && part === part.trim()
    && !/^(?:transcripts?|sessions?|credentials?|auth|secrets?|tokens?|passwords?|id_rsa|id_ed25519|system)(?:\.|$)|\.(?:jsonl|key|pem|pfx|p12|keystore|kdbx)$/i.test(part)),
  'Use explicit workspace-relative, non-sensitive evidence paths.');
}

function validCriterion(c: Criterion) {
  return c && nonempty(c.id) && /^[\w./:-]{1,64}$/.test(c.id) && nonempty(c.requirement)
    && Array.isArray(c.edges) && c.edges.every(nonempty) && nonempty(c.check);
}
export function checkCriteria(criteria: unknown): asserts criteria is Criterion[] {
  requireProof(Array.isArray(criteria) && criteria.length && criteria.every(validCriterion)
    && unique(criteria.map(c => c.id)), 'Supply unique criteria with requirements, edges and named checks.');
}

// Only these fields define the review. Never forward arbitrary metadata or ambient conversation.
export function contractFor(cwd: string, task: Task): Contract {
  const contract = task.metadata?.validation as Contract | undefined;
  requireProof(contract, 'Supply validation criteria, checks and deliverable paths on this Todo.');
  const { criteria, files, sections = [] } = contract;
  checkCriteria(criteria);
  requireProof(Array.isArray(files) && files.length && unique(files) && Array.isArray(sections));
  screen({ subject: task.subject, description: task.description, criteria, files, sections });
  requireProof(isAbsolute(cwd) && resolve(cwd) === cwd && cwd !== '/');
  files.forEach(checkPath);

  const description = task.description ?? '';
  function field(pattern: RegExp) {
    const matches = [...description.matchAll(pattern)];
    requireProof(matches.length <= 1, 'Ambiguous READ FIRST contract.');
    return matches[0]?.[1]?.trim();
  }
  const first = field(/^READ FIRST[^\r\n:]*:([^\r\n]*)$/gim);
  const owner = field(/^Own section:([^\r\n]*)$/gim);
  const related = field(/^Related sections?:([^\r\n]*)$/gim);
  const plan = first && resolve(cwd, first);
  const headings: string[] = [];
  for (const { path, heading } of sections) {
    requireProof(nonempty(path) && nonempty(heading) && !/[\r\n]/.test(heading));
    if (isAbsolute(path)) {
      const plans = join(homedir(), 'Vault/Notes/Plans');
      const explicit = first ? path === first : description.split(/[\s`'"]+/).includes(path);
      requireProof(explicit && path === resolve(path) && path.startsWith(`${plans}/`) && path.endsWith('.md'),
        'Only the explicitly named Vault plan may be outside the workspace.');
      checkPath(relative(plans, path));
    } else checkPath(path);
    if (resolve(cwd, path) === plan) headings.push(heading);
  }
  if (/\bREAD FIRST\b/i.test(description) || owner || related) {
    const required = [owner, ...(related === undefined ? [] : headings.includes(related) ? [related] : related.split(/[,;]/).map(s => s.trim()))];
    requireProof(plan && owner && required.length === headings.length && unique(headings)
      && headings.every(name => required.includes(name)) && !files.some(path => resolve(cwd, path) === plan),
    'Match the READ FIRST plan, owning heading and all related headings exactly in validation sections.');
  }
  requireProof(realpathSync(cwd) === cwd && lstatSync(cwd).isDirectory(), 'Use a canonical workspace root.');
  return {
    files, sections: sections.map(({ path, heading }) => ({ path, heading })),
    criteria: criteria.map(({ id, requirement, edges, check }) => ({ id, requirement, edges, check })),
  };
}

function readRegular(path: string, limit: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  requireProof(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path, 'Use regular unlinked evidence files.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    requireProof(file.isFile() && file.nlink === 1 && file.dev === stat.dev && file.ino === stat.ino
      && realpathSync(`/proc/self/fd/${fd}`) === path && file.size <= limit, 'Unsafe or oversized evidence file.');
    const bytes = Buffer.alloc(file.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (!count) break;
      read += count;
    }
    requireProof(read === file.size && fstatSync(fd).ctimeMs === file.ctimeMs, 'Evidence changed while being read.');
    return { text: bytes.toString('utf8', 0, read), size: read, mode: file.mode & 0o100 ? '100755' : '100644' };
  } finally { closeSync(fd); }
}

// Match ATX headings outside fenced code, including their children but no sibling passages.
function extract(document: string, headings: string[]) {
  const ranges = new Map<string, { start: number; end: number; level: number }>();
  let fence = '';
  for (const line of document.matchAll(/^ {0,3}(?:(`{3,}|~{3,})[^\n]*|(#{1,6})[ \t]+([^\n]*))/gm)) {
    const [, marker, hashes, title] = line;
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line[0].trim() === marker) fence = '';
      continue;
    }
    if (fence) continue;
    for (const range of ranges.values()) {
      if (hashes.length <= range.level && range.end === document.length) range.end = line.index;
    }
    const heading = title.trim().replace(/[ \t]#+$/, '').trimEnd();
    if (headings.includes(heading)) {
      requireProof(!ranges.has(heading), 'Ambiguous evidence heading. Supply a unique section.');
      ranges.set(heading, { start: line.index, end: document.length, level: hashes.length });
    }
  }
  requireProof(!fence && ranges.size === headings.length, 'Missing or ambiguous validation section.');
  return new Map<string, string>([...ranges].map(([heading, range]) => {
    const text = document.slice(range.start, range.end);
    requireProof(safeText(text) && text.includes('\n') && text.slice(text.indexOf('\n')).trim(),
      'Empty, unsafe or oversized validation section.');
    return [heading, text];
  }));
}

function passages(cwd: string, sections: Section[] = []) {
  const documents = new Map<string, Map<string, string>>();
  let remaining = 8 * 1024 * 1024;
  return sections.map(({ path, heading }, i) => {
    if (!documents.has(path)) {
      const file = readRegular(resolve(cwd, path), Math.min(remaining, 4 * 1024 * 1024));
      requireProof(file, 'Referenced validation document is missing.');
      remaining -= file.size;
      documents.set(path, extract(file.text, sections.filter(s => s.path === path).map(s => s.heading)));
    }
    return { id: `section/${i}`, kind: 'section' as const, path, heading, text: documents.get(path)!.get(heading)! };
  });
}

// Only discover a repository on the direct ancestor chain within the workspace. Never follow
// a gitfile into another checkout, a symlinked directory, or an ambient GIT_DIR.
function repository(cwd: string, path: string) {
  let root: string | null = null, dir = cwd;
  for (const part of ['.', ...path.split('/').slice(0, -1)]) {
    dir = join(dir, part);
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) break; // Newly created or removed directory.
    requireProof(stat.isDirectory(), 'Unsafe evidence directory.');
    const dot = lstatSync(join(dir, '.git'), { throwIfNoEntry: false });
    if (dot) {
      requireProof(dot.isDirectory(), 'Linked or ambiguous Git checkout.');
      root = dir;
    }
  }
  return root;
}

function gitReader(deadline: number, root: string) {
  const dot = join(root, '.git');
  for (const name of ['config', 'index', 'HEAD', 'objects', 'objects/info', 'refs', 'commondir', 'objects/info/alternates']) {
    const stat = lstatSync(join(dot, name), { throwIfNoEntry: false });
    requireProof(!stat || (!stat.isSymbolicLink() && name !== 'commondir' && name !== 'objects/info/alternates'), 'Unsafe Git metadata.');
  }
  return (...args: string[]) => {
    const remaining = Math.ceil(deadline - performance.now());
    requireProof(remaining > 0, 'Git evidence exceeded its time budget.');
    return execFileSync('/usr/bin/git', ['--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
      '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root, timeout: Math.min(remaining, 1000), killSignal: 'SIGKILL', maxBuffer: FILE_BYTES, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH: '/usr/bin:/bin', GIT_DIR: dot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null',
        GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
    }).toString('utf8');
  };
}

function entries(output: string, paths: string[]) {
  const result = new Map<string, BlobRef>();
  for (const row of output.split('\0')) {
    if (!row) continue;
    const match = /^(100644|100755) (?:blob )?([a-f0-9]+)(?: 0)?\t(.+)$/.exec(row);
    requireProof(match && OID.test(match[2]) && paths.includes(match[3]) && !result.has(match[3]),
      'Expected exact, unconflicted regular Git files.');
    result.set(match[3], { mode: match[1], oid: match[2] });
  }
  return result;
}

function blobId(text: string, length: number) {
  return createHash(length === 40 ? 'sha1' : 'sha256').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
}

function identity(dir: string) {
  const stat = lstatSync(dir);
  return [stat.dev, stat.ino];
}

function pathScope(cwd: string, id: number, path: string, root: string | null) {
  return hash(JSON.stringify([cwd, id, path, root, ...identity(root ?? cwd), ...(root ? identity(join(root, '.git')) : [])]));
}

// Positional checkpoints bound the ordered paths together. Never infer a new origin
// from the current checkout: existing commits lacked a Git directory identity.
export function recoverBaseline(cwd: string, task: Task, saved: Baseline): Baseline {
  if (!Object.hasOwn(saved, 'files') && !Object.hasOwn(saved, 'scope')) return saved;
  const { files } = contractFor(cwd, task);
  const { scope, files: rows }: Record<string, unknown> = saved;
  const recovery = 'Cannot verify the older checkpoint. Restore the original workspace and file list or start a new Todo in a verified checkout.';
  return guarded(() => {
    requireProof(Array.isArray(rows) && rows.length === files.length && rows.every(row => row?.head === null
      && (row.checkout === undefined || /^[a-f0-9]{64}$/.test(row.checkout))
      && (row.firstCommit === undefined || (row.checkout && OID.test(row.firstCommit)))), recovery);
    const roots = files.map((path, i) => rows[i].checkout ? repository(cwd, path) : null);
    requireProof(scope === hash(JSON.stringify([cwd, task.id, files, roots.map(root => [root, ...identity(root ?? cwd)])])), recovery);
    const baseline: Baseline = {};
    for (const [i, path] of files.entries()) {
      const { checkout, firstCommit } = rows[i];
      baseline[hash(path)] = { head: null, scope: pathScope(cwd, task.id, path, roots[i]), checkout, firstCommit };
    }
    // Verify the saved Git identity before persisting the per-path scopes. Only a
    // real check may advance an unversioned path or record the first commit.
    if (roots.some(Boolean)) snapshot(cwd, task, files, 'creation', structuredClone(baseline));
    return baseline;
  });
}

function snapshot(cwd: string, task: Task, paths: string[], mode: 'checkout' | 'preflight' | 'creation' | 'completion' | 'current', baseline?: Baseline,
  previous?: FileState[]) {
  const deadline = performance.now() + 2000;
  const roots = paths.map(path => repository(cwd, path));
  const scopeOf = (i: number, root: string | null) => pathScope(cwd, task.id, paths[i], root);
  const scopes = roots.map((root, i) => scopeOf(i, root));
  const origins = paths.map(path => baseline?.[hash(path)]);
  const checking = mode === 'creation' && !!baseline;
  // Paths added at different commits in one repository can have different base trees.
  const groups = new Map<string, number[]>();
  for (const [i, root] of roots.entries()) {
    const origin = origins[i];
    if (baseline) {
      const initializing = checking && root && !origin?.head && !origin?.checkout;
      requireProof(origin && origin.scope === (initializing ? scopeOf(i, null) : scopes[i])
        && (origin.head === null || OID.test(origin.head)), 'Validation baseline mismatch. Restore the original checkout and file list.');
    }
    const key = JSON.stringify([root, origin?.head, origin?.firstCommit]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(i);
  }
  const files: Extract<Evidence, { kind: 'file' }>[] = [];
  for (const indices of groups.values()) {
    const root = roots[indices[0]];
    const names = indices.map(i => root ? relative(root, join(cwd, paths[i])) : paths[i]);
    const git = root && gitReader(deadline, root);
    let head: string | null = null, branch: string | null = null;
    let committed = new Map<string, BlobRef>(), index = new Map<string, BlobRef>(), base = committed;
    if (git) {
      const top = git('rev-parse', '--show-toplevel').trimEnd();
      head = git('rev-parse', '--revs-only', 'HEAD').trimEnd() || null;
      branch = head ? git('rev-parse', '--symbolic-full-name', 'HEAD').trimEnd() : git('symbolic-ref', 'HEAD').trimEnd();
      requireProof(top === root && safeText(branch) && (branch === 'HEAD' || branch.startsWith('refs/heads/'))
        && (head ? OID.test(head) : branch.startsWith('refs/heads/') && !git('for-each-ref', '--count=1')),
        'Cannot verify Git checkout and HEAD.');
      const checkout = hash(JSON.stringify([root, ...identity(join(root, '.git')), branch]));
      const tree = (id: string) => entries(git('ls-tree', '-z', id, '--', ...names), names);
      if (mode !== 'checkout') {
        if (head) committed = tree(head);
        index = entries(git('ls-files', '--stage', '-z', '--', ...names), names);
        base = committed;
      }
      if (baseline) {
        for (const i of indices) {
          const file = origins[i]!;
          if (file.head) continue;
          if (checking && !file.checkout && !head) {
            file.checkout = checkout;
            file.scope = scopes[i];
          }
          requireProof(file.checkout === checkout, 'Repository changed. Use the original checkout.');
          if ((checking || mode === 'checkout') && head && !file.firstCommit) {
            requireProof(i !== indices[0] || git('rev-list', '--parents', '-1', 'HEAD').trim() === head
              && git('rev-parse', '--is-shallow-repository').trim() === 'false', 'Expected the first commit.');
            file.firstCommit = head;
          }
          requireProof(!!file.firstCommit === !!head, 'Rerun checks after the first commit.');
        }
        const file = origins[indices[0]]!;
        const initial = previous ? previous[indices[0]].head : file.head ?? file.firstCommit;
        if (!file.head) base = new Map();
        if (initial !== head && (initial || head)) {
          requireProof(initial && head && OID.test(initial));
          git('merge-base', '--is-ancestor', initial, head);
          if (mode === 'completion' && file.head) base = tree(initial);
        }
      }
    }
    if (mode === 'checkout') continue; // Verify bindings without reading rejected bytes.
    for (const [j, i] of indices.entries()) {
      const path = paths[i], name = names[j];
      const work = readRegular(join(cwd, path), FILE_BYTES);
      requireProof(!work || safeText(work.text), `Unsafe or oversized evidence file ${i + 1}.`);
      const worktree = work && { mode: work.mode, oid: blobId(work.text, head?.length ?? 64) };
      const file = files[i] = { id: `file/${i}`, kind: 'file', path, root, head, branch,
        committed: committed.get(name) ?? null, index: index.get(name) ?? null, worktree,
        ...(baseline && { base: base.get(name) ?? null }), contents: {} };
      if (mode !== 'completion' && mode !== 'preflight') continue;
      requireProof(mode === 'preflight' || work || file.committed || file.index || file.base, `Missing evidence file ${i + 1}. Check its contract path.`);
      // Resolve only exact, scoped regular blobs. Reuse equal worktree/HEAD/index/base bytes.
      const contents: Record<string, string> = file.contents;
      if (worktree && work) contents[worktree.oid] = work.text;
      for (const version of [file.base, file.committed, file.index]) {
        if (!version || Object.hasOwn(contents, version.oid)) continue;
        requireProof(git);
        const text = git('cat-file', 'blob', version.oid);
        requireProof(safeText(text) && blobId(text, version.oid.length) === version.oid, `Unsafe or invalid Git evidence file ${i + 1}.`);
        contents[version.oid] = text;
      }
    }
  }
  return { scopes, files };
}

export function verifyRepairCheckout(cwd: string, task: Task, paths: string[], baseline: Baseline) {
  const bound = paths.filter(path => baseline[hash(path)]);
  snapshot(cwd, task, bound, 'checkout', structuredClone(baseline));
}

// Before locking, inspect the same local versions and passages used at submission.
// A new deliverable may be absent, but existing evidence must already be readable.
export function preflightEvidence(cwd: string, task: Task, contract = contractFor(cwd, task)) {
  guarded(() => {
    snapshot(cwd, task, contract.files, 'preflight');
    passages(cwd, contract.sections);
  });
}

// Bind the selected passages, not entire documents. Blob IDs alone omit executable mode.
function proofKey({ scopes, files }: ReturnType<typeof snapshot>, docs: ReturnType<typeof passages>) {
  return hash(JSON.stringify([scopes, files.map(({ index, worktree, root, head }) => [index, worktree, root && !head ? 'unborn' : null]), docs]));
}

export function proofIdentity(cwd: string, task: Task, baseline?: Baseline) {
  return guarded(() => {
    const { files, sections } = contractFor(cwd, task);
    return proofKey(snapshot(cwd, task, files, 'creation', baseline), passages(cwd, sections));
  });
}

// Discard removed paths before any attempt to read newly declared files.
export function retainedBaseline(files: string[], prior: Baseline): Baseline {
  const retained: Baseline = {};
  for (const key of files.map(hash)) if (prior[key]) retained[key] = prior[key];
  return retained;
}

export function captureBaseline(cwd: string, task: Task, retained: Baseline = {}): Baseline {
  return guarded(() => {
    const added = contractFor(cwd, task).files.filter(path => !retained[hash(path)]);
    if (!added.length) return retained;
    const { files, scopes } = snapshot(cwd, task, added, 'creation');
    const baseline = { ...retained };
    for (const [i, file] of files.entries()) {
      baseline[hash(file.path)] = { scope: scopes[i], head: file.head,
        ...(!file.head && file.root && { checkout: hash(JSON.stringify([file.root, ...identity(join(file.root, '.git')), file.branch])) }) };
    }
    return baseline;
  });
}

export function buildPacket({ cwd, attempt, task, dependencies, acceptedDependencyIds, receipts, baseline }: Input): Packet {
  return guarded(() => {
    screen(receipts);
    const { id, subject, description, blockedBy = [] } = task;
    const { files, sections, criteria } = contractFor(cwd, task);
    const blocked = new Set(blockedBy);
    requireProof(dependencies.length === blocked.size && dependencies.every(d => blocked.delete(d.id)), 'Missing task dependency.');
    const docs = passages(cwd, sections);
    const submitted = snapshot(cwd, task, files, 'completion', baseline);
    const identity = proofKey(submitted, docs);
    const checks = new Set(criteria.map(c => c.check));
    const results = receipts.filter(r => checks.has(r.command) && r.artifacts === identity)
      .map(({ command, ok, output }, i) => ({ kind: 'receipt' as const, id: `result/${i}`, command, ok, output }));
    return {
      attempt, task: { id, subject, description }, criteria: structuredClone(criteria),
      dependencies: dependencies.map(({ id, status }) => ({ id, status })), acceptedDependencyIds,
      evidence: [...docs, ...submitted.files, ...results],
    };
  });
}

/** Compare only named passages and file states. Unrelated paths and index timestamps are not evidence. */
export function evidenceCurrent({ evidence }: Packet, cwd: string, task: Task, baseline?: Baseline): boolean {
  try {
    const { files, sections } = contractFor(cwd, task);
    const docs = passages(cwd, sections);
    if (!docs.every((doc, i) => {
      const prior = evidence[i];
      return prior.kind === 'section' && prior.path === doc.path && prior.heading === doc.heading && prior.text === doc.text;
    })) return false;
    const previous = evidence.filter(e => e.kind === 'file');
    const current = snapshot(cwd, task, files, 'current', baseline, previous);
    return current.files.every((file, i) => {
      const prior = previous[i];
      return prior.path === file.path && prior.root === file.root && prior.branch === file.branch
        && (['committed', 'index', 'worktree'] as const).every(k =>
          prior[k]?.oid === file[k]?.oid && prior[k]?.mode === file[k]?.mode);
    });
  } catch { return false; }
}

function reject(reason: string, gap = false) {
  return { accepted: false, reason: reason.slice(0, MAX_REASON), gap };
}

export function assess(packet: Packet, rawText: string): { accepted: boolean; reason: string; gap?: boolean } {
  const invalid = reject('Invalid review. Expected one finding per criterion.');
  if (typeof rawText !== 'string') return invalid;
  try {
    let result;
    try { result = JSON.parse(rawText); } catch { return reject('Review returned invalid JSON.'); }
    if (result?.attempt !== packet.attempt || !Array.isArray(result.findings) || Object.keys(result).length !== 2
      || result.findings.length !== packet.criteria.length) return invalid;
    // JSON.parse silently overwrites duplicate keys. Count every key in the flat wire format.
    const keys = rawText.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(part => part === ':').length;
    if (keys !== result.findings.reduce((n: number, f: object) => n + Object.keys(f).length, 2)) return invalid;
    const known = new Map(packet.evidence.map(e => [e.id, e]));
    const remaining = new Map(packet.criteria.map(c => [c.id, c]));
    const gaps: string[] = [];
    const needs: string[] = [];
    for (const finding of result.findings) {
      const { id, evidence, verdict, reason } = finding;
      const criterion = remaining.get(id);
      if (!criterion || !nonempty(reason)) return invalid;
      remaining.delete(id);
      const explanation = stripVTControlCharacters(reason).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
      if (!explanation || !safeText(explanation)) return invalid;
      if (Object.keys(finding).length !== 4 || !Array.isArray(evidence) || !evidence.length
        || !unique(evidence)
        || !['SATISFIED', 'PARTIAL', 'UNSATISFIED', 'UNCLEAR'].includes(verdict)) return invalid;
      if (!evidence.every((ref: string) => known.has(ref))) return reject(`${id} review cited unknown evidence.`);
      const check = packet.evidence.findLast(e => e.kind === 'receipt' && e.command === criterion.check);
      if (verdict === 'UNCLEAR') {
        needs.push(`${id} needs evidence: ${explanation}`);
      } else if (!check || check.kind !== 'receipt' || !check.output.trim() || !evidence.includes(check.id)
        || (verdict === 'SATISFIED' && !check.ok)) {
        needs.push(`${id} unverified: rerun and cite ${criterion.check.replace(/\s+/g, ' ')}.`);
      } else if (!evidence.some((ref: string) => known.get(ref)?.kind === 'file')) {
        needs.push(`${id} unverified: cite the actual deliverable.`);
      } else if (verdict !== 'SATISFIED') {
        gaps.push(`${id} ${verdict}: ${explanation}`);
      }
    }
    const findings = [...gaps, ...needs];
    if (!findings.length) return { accepted: true, reason: '' };
    const separator = ' • ';
    const reason = findings.join(separator);
    if (reason.length <= MAX_REASON) return reject(reason, gaps.length > 0);
    // Keep both implementation gaps and evidence needs in bounded feedback.
    const limit = Math.floor((MAX_REASON - separator.length * (findings.length - 1)) / findings.length);
    if (limit < 1) return reject(reason, gaps.length > 0);
    return reject(findings.map(text => text.length <= limit ? text : `${text.slice(0, limit - 1)}…`).join(separator), gaps.length > 0);
  } catch { return invalid; }
}
