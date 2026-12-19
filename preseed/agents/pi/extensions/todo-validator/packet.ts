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
// Aligned with the first verified file declaration. No paths, prompts or file bodies in replay receipts.
export interface Baseline {
  scope: string;
  files: { head: string | null; index: string | null; worktree: string | null;
    checkout?: string; firstCommit?: string }[];
}
type Evidence =
  | ({ kind: 'receipt' } & Receipt)
  | ({ id: string; kind: 'section'; text: string } & Section)
  | ({ id: string; kind: 'file'; base?: BlobRef | null; contents: Record<string, string> } & FileState);
interface Input {
  cwd: string;
  attempt: string;
  original: Task;
  candidate: Candidate;
  instructions: string[];
  withheldRepair?: number; // Amendment index, never a user instruction or decision.
  contextual?: number[]; // Zero-based instruction indices with shared rather than exclusive scope.
  decisions?: { question: string; answer: string; automatic: boolean; after: number }[];
  dependencies: Task[];
  acceptedDependencyIds: number[];
  amendments?: Task[];
  repair?: number; // Index of the first usable declaration in amendments, never a replacement original.
  previous?: string;
  receipts: ObservedReceipt[];
  baseline?: Baseline;
}
export interface Packet extends Omit<Input, 'receipts'> { criteria: Criterion[]; evidence: Evidence[] }

const TEXT = 128 * 1024;
const PACKET = 256 * 1024;
const MAX_CRITERIA = 24;
const MAX_REASON = 4096;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sensitiveAssignment = /\b[\w-]{0,64}(?:authorization|cookie|token|secret|password|passwd|api[_-]?key|access[_-]?key|credentials?)["']?\s*[:=]\s*\S/i;

/** Reject the whole input, not a redacted or truncated substitute for the evidence. */
export function safeText(value: string): boolean {
  return typeof value === 'string' && value.length <= TEXT && Buffer.byteLength(value) <= TEXT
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
  let remaining = PACKET;
  function visit(value: unknown, depth: number) {
    requireProof(depth < 16 && --remaining >= 0, 'Reduce oversized validation evidence.');
    if (typeof value === 'string') {
      requireProof(safeText(value) && (remaining -= Buffer.byteLength(value)) >= 0, 'Remove unsafe or oversized validation text.');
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
function checkCriteria(criteria: Criterion[]) {
  requireProof(Array.isArray(criteria) && criteria.length <= MAX_CRITERIA && criteria.every(validCriterion)
    && unique(criteria.map(c => c.id)), 'Supply unique criteria with requirements, edges and named checks.');
}

// Preserve every revision in the packet, but only use well-formed historical
// entries as checks. A malformed sibling must not erase a valid obligation.
function historicalCriteria(task: Task) {
  const criteria = (task.metadata?.validation as Partial<Contract> | undefined)?.criteria;
  return Array.isArray(criteria) && criteria.length <= MAX_CRITERIA ? criteria.filter(validCriterion) : [];
}

// A check can change without changing the obligation. Keep the original
// requirement and edges, but never execute an obsolete intermediate edit.
export function mergedCriteria(original: Task, amendments: Task[], current?: Task) {
  const merged = new Map<string, Criterion>();
  for (const task of [original, ...amendments, ...(current ? [current] : [])]) {
    requireProof(task?.id === original.id, 'Missing task amendment.');
    const criteria = task === current ? (task.metadata?.validation as Contract | undefined)?.criteria ?? [] : historicalCriteria(task);
    if (task === current) {
      checkCriteria(criteria);
      requireProof(criteria.length, 'Supply the current validation criteria.');
    }
    for (const c of criteria) {
      const prior = merged.get(c.id);
      if (prior && prior.requirement !== c.requirement) {
        requireProof(task !== current, `Criterion ${c.id}: use a distinct ID for a different requirement.`);
        continue;
      }
      merged.set(c.id, prior ? { ...c, edges: [...new Set([...prior.edges, ...c.edges])] } : c);
    }
  }
  requireProof(merged.size <= MAX_CRITERIA, `Limit the task to ${MAX_CRITERIA} validation criteria.`);
  return [...merged.values()];
}

export function readableContract(source: Task, criteria: Criterion[]) {
  const { files, sections } = source.metadata?.validation as Contract;
  const data = { files, sections, criteria: criteria.map(({ id, requirement, edges, check }) => ({ id, requirement, edges, check })) };
  screen(data);
  return JSON.stringify(data);
}

function contractFor(cwd: string, task: Task): Contract {
  const contract = task.metadata?.validation as Contract | undefined;
  requireProof(contract && Array.isArray(contract.criteria) && contract.criteria.length && contract.criteria.length <= MAX_CRITERIA,
    'Supply validation criteria, checks and deliverable paths in the original task contract.');
  const { criteria, files, sections = [] } = contract;
  checkCriteria(criteria);
  requireProof(Array.isArray(files) && files.length && files.length <= 24 && unique(files) && Array.isArray(sections) && sections.length <= 16);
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
  return contract;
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
      cwd: root, timeout: Math.min(remaining, 1000), killSignal: 'SIGKILL', maxBuffer: TEXT, stdio: ['ignore', 'pipe', 'ignore'],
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

function snapshot(cwd: string, task: Task, paths: string[], mode: 'creation' | 'completion' | 'current', baseline?: Baseline,
  previous?: FileState[]) {
  const deadline = performance.now() + 2000;
  const groups = new Map<string | null, number[]>();
  const roots = paths.map((path, i) => {
    const root = repository(cwd, path);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(i);
    return root;
  });
  const scopeOf = (dirs: (string | null)[]) => hash(JSON.stringify([cwd, task.id, paths,
    dirs.map(root => [root, ...identity(root ?? cwd)])]));
  const scope = scopeOf(roots);
  // Only a fresh check can bind an unversioned path to a new, empty checkout.
  const checking = mode === 'creation' ? baseline : undefined;
  if (baseline) {
    const prior = checking ? roots.map((root, i) => baseline.files[i].head || baseline.files[i].checkout ? root : null) : roots;
    requireProof(baseline.files.length === paths.length && baseline.scope === (checking ? scopeOf(prior) : scope)
      && baseline.files.every(file => [file.head, file.worktree, file.index].every(id => id === null || OID.test(id))),
    'Validation baseline does not match this workspace and contract.');
  }
  const files: Extract<Evidence, { kind: 'file' }>[] = [];
  for (const [root, indices] of groups) {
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
      if (head) committed = tree(head);
      index = entries(git('ls-files', '--stage', '-z', '--', ...names), names);
      base = committed;
      if (baseline) {
        for (const i of indices) {
          const file = baseline.files[i];
          if (file.head) continue;
          if (checking && !file.checkout && !head) file.checkout = checkout;
          requireProof(file.checkout === checkout, 'Repository changed. Use the original checkout.');
          if (checking && head && !file.firstCommit) {
            requireProof(i !== indices[0] || git('rev-list', '--parents', '-1', 'HEAD').trim() === head
              && git('rev-parse', '--is-shallow-repository').trim() === 'false', 'Expected the first commit.');
            file.firstCommit = head;
          }
          requireProof(!!file.firstCommit === !!head, 'Rerun checks after the first commit.');
        }
        const file = baseline.files[indices[0]];
        const initial = previous ? previous[indices[0]].head : file.head ?? file.firstCommit;
        if (!file.head) base = new Map();
        if (initial !== head && (initial || head)) {
          requireProof(initial && head && OID.test(initial));
          git('merge-base', '--is-ancestor', initial, head);
          if (mode === 'completion' && file.head) base = tree(initial);
        }
      }
    }
    for (const [j, i] of indices.entries()) {
      const path = paths[i], name = names[j];
      const work = readRegular(join(cwd, path), TEXT);
      requireProof(!work || safeText(work.text), 'Unsafe or oversized evidence file.');
      const worktree = work && { mode: work.mode, oid: blobId(work.text, head?.length ?? 64) };
      const file = files[i] = { id: `file/${i}`, kind: 'file', path, root, head, branch,
        committed: committed.get(name) ?? null, index: index.get(name) ?? null, worktree,
        ...(baseline && { base: base.get(name) ?? null }), contents: {} };
      if (mode !== 'completion') continue;
      requireProof(work || file.committed || file.index || file.base, `Missing evidence file ${i + 1}. Check its contract path.`);
      // Resolve only exact, scoped regular blobs. Reuse equal worktree/HEAD/index/base bytes.
      const contents: Record<string, string> = file.contents;
      if (worktree && work) contents[worktree.oid] = work.text;
      for (const version of [file.base, file.committed, file.index]) {
        if (!version || Object.hasOwn(contents, version.oid)) continue;
        requireProof(git);
        const text = git('cat-file', 'blob', version.oid);
        requireProof(safeText(text) && blobId(text, version.oid.length) === version.oid, 'Unsafe or invalid Git evidence.');
        contents[version.oid] = text;
      }
    }
  }
  if (checking) checking.scope = scope;
  return { scope, files };
}

// Recover only the declaration. The original description still governs plan access.
export function declaredTask(original: Task, amendment?: Task): Task {
  if (!amendment) return original;
  requireProof(amendment.id === original.id);
  const prior = original.metadata?.validation as Partial<Contract> | undefined;
  const repair = amendment.metadata?.validation as Partial<Contract> | undefined;
  // An incomplete criterion list does not make already named evidence optional.
  if (Array.isArray(prior?.files)) {
    requireProof(prior.files.every(path => !nonempty(path) || (Array.isArray(repair?.files) && repair.files.includes(path))),
      'Preserve every declared deliverable when repairing validation.');
  }
  if (Array.isArray(prior?.sections)) {
    requireProof(prior.sections.every(s => !nonempty(s?.path) || !nonempty(s?.heading) || (Array.isArray(repair?.sections)
      && repair.sections.some(r => r?.path === s.path && r.heading === s.heading))),
      'Preserve every declared path and heading when repairing validation.');
  }
  return { ...original, metadata: { ...original.metadata, validation: amendment.metadata?.validation } };
}

function declaration(input: Pick<Input, 'original' | 'repair' | 'amendments'>) {
  const { original, repair, amendments } = input;
  if (repair === undefined) return original;
  const update = amendments?.[repair];
  requireProof(update, 'Missing validation contract repair.');
  return declaredTask(original, update);
}

// Bind the selected passages, not entire documents. Blob IDs alone omit executable mode.
function proofKey({ scope, files }: ReturnType<typeof snapshot>, docs: ReturnType<typeof passages>) {
  return hash(JSON.stringify([scope, files.map(({ index, worktree, root, head }) => [index, worktree, root && !head ? 'unborn' : null]), docs]));
}

export function proofIdentity(cwd: string, task: Task, baseline?: Baseline) {
  return guarded(() => {
    screen({ cwd, task });
    const { files, sections } = contractFor(cwd, task);
    return proofKey(snapshot(cwd, task, files, 'creation', baseline), passages(cwd, sections));
  });
}

export function captureBaseline(cwd: string, original: Task): Baseline {
  return guarded(() => {
    screen({ cwd, original });
    const { files, scope } = snapshot(cwd, original, contractFor(cwd, original).files, 'creation');
    return { scope, files: files.map(f => ({ head: f.head, index: f.index?.oid ?? null, worktree: f.worktree?.oid ?? null,
      ...(!f.head && f.root && { checkout: hash(JSON.stringify([f.root, ...identity(join(f.root, '.git')), f.branch])) }) })) };
  });
}

// Compare prose only. Keep the original text and exact check commands in the packet.
const prose = (value: string) => value.trim().replace(/\s+/gu, ' ');

export function safeReplacement(original: Task, amendments: Task[], index: number): boolean {
  const task = amendments[index];
  const earlier = amendments.slice(0, index);
  // A description and a criterion can express the same obligation. Moving
  // one between fields or IDs is not a repair, but adding a new edge can be.
  const known = new Map<string, Set<string>>();
  for (const row of [original, ...earlier]) {
    if (nonempty(row.description)) known.set(prose(row.description), new Set());
  }
  const after = (task.metadata?.validation as Partial<Contract> | undefined)?.criteria ?? [];
  try {
    checkCriteria(after);
    for (const criterion of mergedCriteria(original, earlier)) {
      const key = prose(criterion.requirement);
      const edges = known.get(key) ?? new Set<string>();
      for (const edge of criterion.edges) edges.add(prose(edge));
      known.set(key, edges);
    }
  } catch { return false; }
  const description = task.description;
  if (nonempty(description) && safeText(description) && !known.has(prose(description))) return true;
  return safeText(JSON.stringify(after)) && after.some(next => {
    const edges = known.get(prose(next.requirement));
    return !edges || next.edges.some(edge => !edges.has(prose(edge)));
  });
}

export function buildPacket(args: Input): Packet {
  return guarded(() => {
    screen(args);
    const { receipts, ...input } = structuredClone(args);
    const { cwd, attempt, original, candidate, instructions, dependencies, baseline } = input;
    const { files, sections } = contractFor(cwd, declaration(input));
    const criteria = mergedCriteria(original, input.amendments ?? [], candidate.before);
    requireProof(nonempty(attempt) && nonempty(candidate.toolCallId) && original.id === candidate.before.id
      && original.id === candidate.after.id && candidate.before.status !== 'completed' && candidate.after.status === 'completed');
    const { withheldRepair, amendments = [] } = input;
    if (withheldRepair !== undefined) {
      requireProof(Number.isSafeInteger(withheldRepair) && withheldRepair >= 0 && withheldRepair < amendments.length
        && safeReplacement(original, amendments, withheldRepair));
    }
    requireProof(Array.isArray(instructions) && (instructions.length || withheldRepair !== undefined)
      && instructions.every(nonempty), 'Missing task-specific user instructions.');
    const blocked = new Set([original, candidate.before, candidate.after].flatMap(t => t.blockedBy ?? []));
    requireProof(dependencies.length === blocked.size && dependencies.every(task => blocked.delete(task.id)), 'Missing or unrelated task dependencies.');
    requireProof(Array.isArray(receipts) && receipts.length <= 64 && receipts.every(r => nonempty(r.id) && nonempty(r.command)
      && typeof r.ok === 'boolean' && typeof r.output === 'string') && unique(receipts.map(r => r.id)), 'Invalid tool evidence.');
    const checks = new Set(criteria.map(c => c.check));
    // Compare with the exact evidence sent to the evaluator, not a separate preflight read.
    const docs = passages(cwd, sections);
    const submitted = snapshot(cwd, original, files, 'completion', baseline);
    const identity = proofKey(submitted, docs);
    const results = receipts.filter(r => checks.has(r.command) && r.artifacts === identity)
      .map(({ command, ok, output }, i) => ({ kind: 'receipt' as const, id: `result/${i}`, command, ok, output }));
    const evidence: Evidence[] = [...docs, ...submitted.files, ...results];
    requireProof(unique(evidence.map(e => e.id)), 'Ambiguous evidence IDs.');
    const packet: Packet = { ...input, criteria, evidence };
    requireProof(Buffer.byteLength(JSON.stringify(packet)) <= PACKET, 'Reduce the evidence scope. The packet exceeds 256 KiB.');
    return packet;
  });
}

/** Compare only named passages and file states. Unrelated paths and index timestamps are not evidence. */
export function evidenceCurrent(packet: Packet): boolean {
  try {
    const { cwd, original, evidence } = packet;
    const { files, sections } = contractFor(cwd, declaration(packet));
    const docs = passages(cwd, sections);
    if (!docs.every((doc, i) => {
      const prior = evidence[i];
      return prior.kind === 'section' && prior.path === doc.path && prior.heading === doc.heading && prior.text === doc.text;
    })) return false;
    const previous = evidence.filter(e => e.kind === 'file');
    const current = snapshot(cwd, original, files, 'current', packet.baseline, previous);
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

// The evaluator judges applicability. Verify the cited user source and that the
// replacement was introduced later, not the same criterion or an existing sibling.
function validSupersession(packet: Packet, id: string, replacement: unknown, correction: unknown) {
  const instruction = packet.instructions.some((_, i) => i > 0 && correction === `instruction/${i}`);
  const decision = packet.decisions?.some((d, i) => correction === `decision/${i}` && nonempty(d.question) && nonempty(d.answer)
    && typeof d.automatic === 'boolean' && Number.isInteger(d.after) && d.after > 0 && d.after <= packet.instructions.length);
  if (!instruction && !decision) return false;
  const tasks = [packet.original, ...(packet.amendments ?? []), packet.candidate.before, packet.candidate.after];
  const first = (key: unknown) => tasks.findIndex(task => historicalCriteria(task).some(c => c.id === key));
  const original = first(id);
  return original >= 0 && first(replacement) > original;
}

export function assess(packet: Packet, rawText: string): { accepted: boolean; reason: string; gap?: boolean } {
  const invalid = reject('Invalid review. Expected one finding per criterion.');
  if (typeof rawText !== 'string' || rawText.length > 32_768) return invalid;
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
      if (verdict === 'SUPERSEDED') {
        // The replacement's own finding must pass the ordinary file and latest receipt checks below.
        if (Object.keys(finding).length !== 5 || !validSupersession(packet, id, finding.replacement, finding.correction)
          || !result.findings.some((f: { id: string; verdict: string }) => f.id === finding.replacement && f.verdict === 'SATISFIED')) {
          return reject(`${id} unverified: cite a user correction and a distinct, proven replacement criterion.`);
        }
        continue;
      }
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
    // Keep every criterion's ID, disposition and an excerpt in the single saved finding.
    const limit = Math.floor((MAX_REASON - separator.length * (findings.length - 1)) / findings.length);
    return reject(findings.map(text => text.length <= limit ? text : `${text.slice(0, limit - 1)}…`).join(separator), gaps.length > 0);
  } catch { return invalid; }
}
