import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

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

export type Focus = { path: string; kind: 'edit' | 'write' | 'read' | 'file'; line: number; limit?: number };
export interface Packet {
  attempt: string;
  task: Pick<Task, 'id' | 'subject' | 'description'> & { requirements?: string[] };
  dependencies: Pick<Task, 'id' | 'subject' | 'status'>[];
  acceptedDependencyIds: number[];
  operations: string[];
  work: (Focus & { text: string })[];
}
const LIMIT = 16 * 1024;
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const sensitiveAssignment = /\b[\w-]{0,64}(?:authorization|cookie|token|secret|password|passwd|api[_-]?key|access[_-]?key|credentials?)["']?\s*[:=]\s*\S/i;

export function safeText(value: string): boolean {
  return typeof value === 'string'
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(value)
    && !sensitiveAssignment.test(value) && !/\b(?:bearer\s+\S+|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA|ASIA)[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/i.test(value)
    && !/:\/\/[^\s/]+@|["']role["']\s*:\s*["'](?:system|assistant|toolResult)["']/i.test(value)
    && !/\bsystem[_-]?prompt["']?\s*[:=]|\b(?:ghs_|glpat-|npm_)[\w-]{12,}/i.test(value);
}

function ensure(ok: unknown, reason = 'Unsafe local context.'): asserts ok {
  if (!ok) throw new Error(reason);
}
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
// Exclude plan content even for a workspace containing the Vault or a legacy hint.
export function isPlanPath(cwd: string, path: string) {
  return resolve(cwd, path).includes('/Vault/Notes/Plans/');
}

// Only compare declared references to observed paths. Never open a pointer,
// require a particular task format or interpret the referenced document.
export function referencedPlans(cwd: string, task: Task) {
  const paths = new Set<string>();
  const sections = (task.metadata?.validation as { sections?: unknown } | undefined)?.sections;
  if (Array.isArray(sections)) for (const section of sections) {
    if (nonempty(section?.path)) paths.add(resolve(cwd, section.path));
  }
  // Extract complete paths before comparing them. Whitespace inside a filename
  // is not a boundary, and lexical normalization requires no filesystem access.
  const outputs = new Set<string>();
  const intent = `${task.subject}\n${task.description ?? ''}`;
  const label = /\b(read first(?: at task start\/resume)?|execution reference|plan(?: reference)?)\b(?:[ \t]*[:=]|[ \t]+(?:in|at|from|under|is|to)\b|(?=[ \t]))[ \t]*/gi;
  for (const match of intent.matchAll(label)) {
    const tail = intent.slice(match.index + match[0].length);
    const quoted = tail.match(/^([`"'])([^\r\n]+?)\1/);
    const boundary = /[\r\n#;,]|\.(?=\s|$)|\s+[—–]\s+/;
    const bare = tail.split(boundary, 1)[0].trim().replace(/^\((.*)\)$|^\[(.*)\]$/, '$1$2');
    // “Read first:” introduces an instruction, not a literal filename field.
    // A temporal clause ends the path regardless of how its verb is spelled.
    const field = match[0].includes('=') || (match[0].includes(':') && !/^read first\b/i.test(match[1]));
    const action = /(\.\w+)\s+(?:(?:before|after|while)\s+\S+|for\s+[a-z]+ing|(?:to|then|and)\s+[a-z]+)(?:\s+.*)?$/i;
    const value = quoted?.[2] ?? (field ? bare : bare.replace(action, '$1'));
    if (!value) continue;
    const output = match[1].toLowerCase() === 'plan' &&
      /\b(?:write|create|save|draft|update|edit) (?:the |a )?(?:implementation )?$/i.test(intent.slice(0, match.index));
    (output ? outputs : paths).add(resolve(cwd, value));
  }
  // Prose can put the file before its role: “Use layout.md as the plan”.
  // Consume quoted paths intact; sentence punctuation delimits only bare paths.
  const reversed = /\b(?:use|read|follow|consult|treat)\s+(?:([`"'])([^`"'\r\n]+)\1|((?:[^`"'\r\n;,.]|\.(?!\s))+?))\s+(?:as|for)\s+(?:(?:the|an?)\s+)?(?:implementation plan|execution reference|plan)\b/gi;
  for (const match of intent.matchAll(reversed)) {
    paths.add(resolve(cwd, (match[2] ?? match[3]).trim()));
  }
  return (path: string) => {
    const absolute = resolve(cwd, path);
    if (paths.has(absolute)) return 'guidance';
    if (outputs.has(absolute) || isPlanPath(cwd, path)) return 'document';
  };
}

function localPath(cwd: string, path: string) {
  return nonempty(path) && safeText(path) && path.length <= 512 && !isPlanPath(cwd, path) && path.split('/').every(part =>
    /^(?:[\w@][\w .@+()[\]-]*|\.github|\.gitignore)$/.test(part) && part === part.trim()
    && !/^(?:transcripts?|sessions?|credentials?|auth|secrets?|tokens?|passwords?|id_rsa|id_ed25519|system)(?:\.|$)|\.(?:jsonl|key|pem|pfx|p12|keystore|kdbx)$/i.test(part));
}

// Keep only file locations, never assistant-supplied contents or tool output.
export function focus(cwd: string, name: string, input: Record<string, unknown>, details?: unknown): Focus | undefined {
  if (name !== 'edit' && name !== 'write' && name !== 'read') return;
  if (typeof input.path !== 'string' || input.path.split('/').includes('..')) return;
  const path = relative(cwd, resolve(cwd, input.path));
  if (!localPath(cwd, path)) return;
  const line = name === 'edit' ? (details as { firstChangedLine?: number })?.firstChangedLine : input.offset;
  if (name === 'read') {
    const offset = line ?? 1;
    const limit = input.limit ?? 2000;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 1
      || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) return;
    return { path, kind: name, line: offset, limit };
  }
  return { path, kind: name, line: typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : 1 };
}

function readRegular(path: string, limit: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  ensure(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path, 'Use regular unlinked files.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    ensure(file.isFile() && file.nlink === 1 && file.dev === stat.dev && file.ino === stat.ino
      && realpathSync(`/proc/self/fd/${fd}`) === path && file.size <= limit, 'Unsafe or oversized file.');
    const bytes = Buffer.alloc(file.size + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (!count) break;
      read += count;
    }
    ensure(read === file.size && fstatSync(fd).ctimeMs === file.ctimeMs, 'File changed while being read.');
    return { text: bytes.toString('utf8', 0, read), mode: file.mode };
  } finally { closeSync(fd); }
}

// Bind a live assignment to the workspace and its containing checkouts, without invoking Git.
function checkout(cwd: string, path: string) {
  const ids = [];
  let dir = cwd;
  for (const part of ['.', ...path.split('/').slice(0, -1)]) {
    dir = join(dir, part);
    const stat = lstatSync(dir);
    ensure(stat.isDirectory());
    const git = lstatSync(join(dir, '.git'), { throwIfNoEntry: false });
    if (git) ensure(git.isDirectory());
    ids.push([stat.dev, stat.ino, git?.dev, git?.ino]);
  }
  return ids;
}

function excerpt(text: string, { line, limit }: Focus) {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf('\n', start);
    if (next < 0) return '';
    start = next + 1;
  }
  const sample = text.slice(start, start + 1800);
  return limit === undefined ? sample : sample.split('\n').slice(0, limit).join('\n');
}

type Activity = { locations?: Focus[]; operations?: string[] } | Packet;

type Intent = Pick<Task, 'id' | 'subject' | 'description' | 'metadata'>;

// Use the same serialization and legacy criteria at intake and submission.
// References in the description are ordinary text, never file capabilities.
function assignment(task: Intent, attempt: string, dependencies: Task[], acceptedDependencyIds: number[], operations: string[]) {
  const { id, subject, description = '' } = task;
  // Retain already-authored intent, never legacy check commands, results or arbitrary metadata.
  const old = task.metadata?.validation as { criteria?: unknown } | undefined;
  const requirements = Array.isArray(old?.criteria) ? old.criteria.flatMap(c => typeof c === 'string' ? [c] :
    [c?.requirement, ...(Array.isArray(c?.edges) ? c.edges : [])].filter(nonempty)) : [];
  const packet: Packet = {
    attempt, task: { id, subject, description, ...(requirements.length ? { requirements } : {}) }, work: [], operations,
    dependencies: dependencies.map(({ id, subject, status }) => ({ id, subject, status })), acceptedDependencyIds,
  };
  ensure([subject, description, ...requirements, ...dependencies.map(d => d.subject)].every(safeText),
    'Task intent contains unsafe text.');
  ensure(size(packet) <= LIMIT, 'Task intent exceeds the 16 KiB context limit.');
  return packet;
}

export const operationNames = new Set(['read', 'write', 'edit', 'shell', 'questionnaire answered',
  'questionnaire answered automatically', 'git commit', 'git merge', 'git push', 'git rebase', 'git revert',
  'git tag', 'gh pr', 'gh release', 'gh workflow']);

export function intakeProblem(task: Omit<Intent, 'id'>, dependencies: Task[]) {
  // Native Todo owns ID allocation, shape and graph checks. Reserve the longest
  // status, all possible operation labels and acceptance IDs before locking.
  try {
    assignment({ ...task, id: Number.MAX_SAFE_INTEGER }, '0'.repeat(36),
      dependencies.map(d => ({ ...d, status: 'in_progress' })), dependencies.map(d => d.id), [...operationNames]);
  } catch (error) {
    return error instanceof Error && error.message.startsWith('Task intent') ? error.message : 'Invalid task intent.';
  }
}

export function buildPacket(cwd: string, task: Task, attempt: string, source: Activity, dependencies: Task[], acceptedDependencyIds: number[]) {
  // At settlement, only the original samples can authorize a file recheck.
  const rechecking = 'work' in source;
  const locations: Focus[] = rechecking ? source.work : source.locations ?? [];
  const operations = source.operations ?? [];
  ensure(realpathSync(cwd) === cwd && cwd !== '/');
  const packet = assignment(task, attempt, dependencies, acceptedDependencyIds, operations);
  const hash = createHash('sha256');
  const old = task.metadata?.validation as { files?: unknown } | undefined;
  const excluded = referencedPlans(cwd, task);
  const files = new Map<string, Focus[]>();
  for (const item of locations) {
    if (!localPath(cwd, item.path) || excluded(item.path)) continue;
    const samples = files.get(item.path) ?? [];
    samples.push(item);
    files.set(item.path, samples);
  }
  if (!rechecking && Array.isArray(old?.files)) for (const path of old.files) {
    if (localPath(cwd, path) && !excluded(path) && !files.has(path)) files.set(path, [{ path, kind: 'file', line: 1 }]);
  }
  // Reserve room for operation-only activity before excerpts consume the budget.
  // Only successful observations qualify, never plan references or legacy file hints.
  const unsampled = new Set(locations.filter(item => item.kind !== 'file' && files.has(item.path)));
  const activity = () => [...new Set([...operations, ...Array.from(unsampled, item => item.kind)])];
  packet.operations = activity();
  let remaining = 8 * 1024 * 1024;
  for (const [path, items] of [...files].slice(0, 24)) {
    try {
      const identity = checkout(cwd, path);
      const file = readRegular(join(cwd, path), Math.min(remaining, 4 * 1024 * 1024));
      if (!file) continue;
      remaining -= Buffer.byteLength(file.text);
      // A focused excerpt can start below a sensitive assignment's label.
      if (!safeText(file.text)) continue;
      const before = packet.work.length;
      for (const item of items) {
        const text = excerpt(file.text, item);
        if (!text.trim() || !safeText(text)) continue;
        const sample = { ...item, text };
        if (size(packet) + size(sample) + 1 <= LIMIT) {
          packet.work.push(sample);
          unsampled.delete(item);
        }
      }
      if (packet.work.length > before) hash.update(JSON.stringify([path, identity, file.mode])).update(file.text);
    } catch { /* Missing, linked or unsafe hints never grant file access. */ }
  }
  packet.operations = activity();
  ensure(packet.work.length || packet.operations.length,
    'No usable local work was attached. Select this task, perform the work or read the relevant result, then retry completion.');
  const prompt = JSON.stringify(packet);
  ensure(Buffer.byteLength(prompt) <= LIMIT);
  return { packet, prompt, version: hash.update(prompt).digest('hex') };
}

// One response from the assigned native child, not a checklist of findings and citations.
export function assess(packet: Packet, raw: string) {
  const invalid = { accepted: false, gap: false, reason: 'Invalid Validator response.' };
  if (typeof raw !== 'string' || raw.length > 1024) return invalid;
  try {
    const result = JSON.parse(raw);
    const { attempt, verdict, reason } = result;
    const keys = Object.keys(result);
    if (attempt !== packet.attempt || !keys.every(key => ['attempt', 'verdict', 'reason'].includes(key))
      || raw.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(x => x === ':').length !== keys.length) return invalid;
    if (reason !== undefined && (typeof reason !== 'string' || !safeText(reason))) return invalid;
    if (verdict === 'ALIGNED') return { accepted: true, gap: false, reason: '' };
    if (!['DRIFT', 'SCOPE', 'OVERENGINEERING'].includes(verdict) || !nonempty(reason)
      || reason.length > 400 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)) return invalid;
    return { accepted: false, gap: true, reason: `${verdict}: ${reason.trim()}` };
  } catch { return invalid; }
}
