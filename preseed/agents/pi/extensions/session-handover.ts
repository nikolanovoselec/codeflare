import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, linkSync, lstatSync, openSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { hashTranscriptPrefix } from "./transcript-trim/engine.mjs";

const QUESTION_TIMEOUT_MS = 300_000;
const MAXIMUM_BYTES = 25_000_000;
const FILE_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_([A-Za-z0-9][A-Za-z0-9._-]{0,127})\.jsonl$/;

export type TranscriptEntry = {
  type: string;
  id?: string;
  timestamp?: string;
  message?: { role?: string };
};

type Conversation = { id: string; branch: readonly TranscriptEntry[] };
type LocalConversation = Conversation & { active: boolean; openedOldest?: string };
export type TranscriptHandover = 'none' | 'import' | 'resume-local' | 'replace-local';

function conversationEntries(branch: readonly TranscriptEntry[]): TranscriptEntry[] {
  return branch.filter(entry => entry.type === 'message'
    && (entry.message?.role === 'user' || entry.message?.role === 'assistant'));
}

function time(timestamp: string | undefined): number | undefined {
  if (!timestamp) return undefined;
  const result = Date.parse(timestamp);
  return Number.isFinite(result) ? result : undefined;
}

function range(entries: readonly TranscriptEntry[]): { oldest: number; newest: number } | undefined {
  if (!entries.length) return undefined;
  let oldest = Infinity;
  let newest = -Infinity;
  for (const entry of entries) {
    const value = time(entry.timestamp);
    if (value === undefined) return undefined;
    oldest = Math.min(oldest, value);
    newest = Math.max(newest, value);
  }
  return { oldest, newest };
}

export function oldestConversationTimestamp(branch: readonly TranscriptEntry[]): string | undefined {
  const oldest = range(conversationEntries(branch))?.oldest;
  return oldest === undefined ? undefined : new Date(oldest).toISOString();
}

// Native session_start owns the capture; a reload or surface attachment is not a new open.
export function createHandoverBaseline() {
  let baseline: { id: string; oldest?: string } | undefined;
  return {
    open(id: string, branch: readonly TranscriptEntry[], fresh: boolean): void {
      if (fresh) baseline = { id, oldest: oldestConversationTimestamp(branch) };
      else if (baseline?.id !== id) baseline = undefined;
    },
    get(id: string): string | undefined { return baseline?.id === id ? baseline.oldest : undefined; },
  };
}

export function decideTranscriptHandover(repo: Conversation, local?: LocalConversation): TranscriptHandover {
  const remoteEntries = conversationEntries(repo.branch);
  const last = remoteEntries.at(-1);
  if (!last?.id) return 'none';
  if (local?.id !== repo.id) return 'import';
  const localEntries = conversationEntries(local.branch);
  const newest = range(remoteEntries)?.newest;
  const oldest = local.active ? time(local.openedOldest) : range(localEntries)?.oldest;
  const alreadyHasMessage = localEntries.some(message => message.id === last.id);
  // An active transcript must never infer its baseline from prompts after resume.
  const localWins = alreadyHasMessage || (oldest !== undefined && newest !== undefined && oldest > newest);
  return localWins ? (local.active ? 'none' : 'resume-local') : 'replace-local';
}

type HandoverUI = {
  select(title: string, options: string[], opts?: { timeout?: number; signal?: AbortSignal }): Promise<string | undefined>;
};

export async function confirmTranscriptHandover(
  ui: HandoverUI, action: TranscriptHandover, repo: string, signal?: AbortSignal,
): Promise<boolean> {
  if (action === 'none' || signal?.aborted) return false;
  const questions = {
    import: `Import the transcript from ${repo} and resume it?`,
    'resume-local': `Resume the saved local transcript for ${repo}?`,
    'replace-local': `Replace the local transcript with the version from ${repo} and resume it?`,
  };
  try {
    return await ui.select(questions[action], ['No', 'Yes'], { timeout: QUESTION_TIMEOUT_MS, signal }) === 'Yes'
      && !signal?.aborted;
  } catch {
    return false;
  }
}

type NativeEntry = TranscriptEntry & { id: string; parentId?: string | null; [key: string]: unknown };
export type SavedHandover = { id: string; name: string; branch: readonly NativeEntry[];
  header: { type: 'session'; version: 3; id: string; cwd: string; timestamp: string } };

const usageFields = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
function validAssistantUsage(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const usage = value as Record<string, unknown>;
  const cost = usage.cost as Record<string, unknown> | null;
  return usageFields.every(key => Number.isFinite(usage[key]) && Number.isFinite(cost?.[key]))
    && Number.isFinite(usage.totalTokens) && Number.isFinite(cost?.total);
}

const handoverImageMime = /^image\/(?:png|jpeg|gif|webp)$/;
// These walks check framing and the presence of image data, not pixel integrity.
// The tracked JSONL byte ceiling bounds all input; no decompression is needed.
function hasPngData(bytes: Buffer): boolean {
  if (bytes.length < 45 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR'
    || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) return false;
  const colorType = bytes[25];
  let palette = false;
  let transparency = false;
  let data = false;
  let dataStarted = false;
  let dataEnded = false;
  for (let at = 33; at + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(at);
    const end = at + 12 + size;
    if (end > bytes.length) return false;
    const type = bytes.toString('latin1', at + 4, at + 8);
    if (type === 'IHDR') return false;
    if (type === 'PLTE') {
      if (palette || transparency || dataStarted || colorType === 0 || colorType === 4 || !size || size > 768 || size % 3 !== 0) return false;
      palette = true;
    }
    if (type === 'tRNS') {
      if (transparency || dataStarted || (colorType === 3 && !palette) || colorType === 4 || colorType === 6) return false;
      transparency = true;
    }
    if (type === 'IDAT') {
      if (dataEnded || (colorType === 3 && !palette)) return false;
      dataStarted = true;
      data ||= size > 0;
    } else if (dataStarted) dataEnded = true;
    if (type === 'IEND') return data && size === 0 && end === bytes.length && bytes.readUInt32BE(at + 8) === 0xae426082;
    at = end;
  }
  return false;
}

function hasJpegData(bytes: Buffer): boolean {
  if (bytes.length < 10 || bytes.readUInt16BE(0) !== 0xffd8) return false;
  let frame = false;
  let scan = false;
  let at = 2;
  while (at < bytes.length && bytes[at] === 0xff) {
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === 0xd9) return frame && scan && at === bytes.length;
    if (marker === 0x01) continue;
    if (marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8) || at + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(at);
    const end = at + length;
    if (length < 2 || end > bytes.length) return false;
    if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 11 || !bytes.readUInt16BE(at + 5) || length !== 8 + 3 * bytes[at + 7]!) return false;
      frame = true;
    }
    if (marker === 0xda) {
      if (!frame || length < 8 || length !== 6 + 2 * bytes[at + 2]!) return false;
      at = end;
      let payload = false;
      while (at < bytes.length) {
        const next = bytes.indexOf(0xff, at);
        if (next < 0) return false;
        if (next > at) payload = true;
        at = next;
        while (bytes[at + 1] === 0xff) at++;
        const code = bytes[at + 1];
        if (code === 0x00) payload = true;
        else if (code === undefined || code < 0xd0 || code > 0xd7) break;
        at += 2;
      }
      if (!payload) return false;
      scan = true;
    } else at = end;
  }
  return false;
}

function hasGifData(bytes: Buffer): boolean {
  if (bytes.length < 14 || !/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))
    || !bytes.readUInt16LE(6) || !bytes.readUInt16LE(8)) return false;
  const tableBytes = (flags: number) => flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
  let at = 13 + tableBytes(bytes[10]!);
  let frame = false;
  while (at < bytes.length) {
    const tag = bytes[at++];
    if (tag === 0x3b) return frame && at === bytes.length;
    if (tag === 0x21) {
      const label = bytes[at++];
      if (label === 0xf9) {
        if (bytes[at] !== 4 || bytes[at + 5] !== 0) return false;
        at += 6;
        continue;
      }
      // Plain Text and Application extensions begin with fixed-size blocks.
      if ((label === 0x01 && bytes[at] !== 12) || (label === 0xff && bytes[at] !== 11)) return false;
    } else if (tag === 0x2c) {
      if (at + 9 > bytes.length || !bytes.readUInt16LE(at + 4) || !bytes.readUInt16LE(at + 6)) return false;
      at += 9 + tableBytes(bytes[at + 8]!);
      const codeSize = bytes[at++];
      if (codeSize === undefined || codeSize < 2 || codeSize > 8 || !bytes[at]) return false;
      frame = true;
    } else return false;
    while (at < bytes.length && bytes[at]) at += 1 + bytes[at]!;
    if (bytes[at++] !== 0) return false;
  }
  return false;
}

function hasWebpFrame(bytes: Buffer, start: number, end: number, topLevel: boolean): boolean {
  let frame = false;
  let animated = false;
  let animationControl = false;
  let extendedAlpha = false;
  let extendedIcc = false;
  let icc = false;
  let alpha = false;
  let at = start;
  for (; at + 8 <= end;) {
    const type = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const data = at + 8;
    at = data + size + (size & 1);
    if (at > end || ((size & 1) !== 0 && bytes[at - 1] !== 0)) return false;
    if (type === 'VP8X') {
      // Extended WebP starts with a single VP8X, which declares its features.
      if (!topLevel || data !== start + 8 || size !== 10) return false;
      animated = (bytes[data]! & 0x02) !== 0;
      extendedAlpha = (bytes[data]! & 0x10) !== 0;
      extendedIcc = (bytes[data]! & 0x20) !== 0;
    } else if (type === 'ICCP') {
      if (!extendedIcc || icc || animationControl || alpha || frame || size === 0) return false;
      icc = true;
    } else if (type === 'ANIM') {
      if (!animated || animationControl || size !== 6) return false;
      animationControl = true;
    } else if (type === 'ANMF') {
      if (!animationControl || size < 16 || !hasWebpFrame(bytes, data + 16, data + size, false)) return false;
      frame = true;
    } else if (type === 'ALPH') {
      // Separate alpha precedes the lossy bitstream, either in a still image or inside ANMF.
      // Both contexts need a header byte and at least one payload byte.
      if (animated || alpha || frame || size < 2 || (topLevel && !extendedAlpha)) return false;
      alpha = true;
    } else if (type === 'VP8 ' || type === 'VP8L') {
      // A still image, or the inside of a frame, has just one image bitstream.
      if (animated || frame || (alpha && type === 'VP8L')) return false;
      if (type === 'VP8 ' ? size <= 10 || (bytes[data]! & 1) !== 0 || bytes.readUIntBE(data + 3, 3) !== 0x9d012a
        : size <= 5 || bytes[data] !== 0x2f) return false;
      frame = true;
    }
  }
  return frame && icc === extendedIcc && at === end;
}

function matchesImageFormat(data: string, mimeType: string): boolean {
  const bytes = Buffer.from(data, 'base64');
  switch (mimeType) {
    case 'image/png': return hasPngData(bytes);
    case 'image/jpeg': return hasJpegData(bytes);
    case 'image/gif': return hasGifData(bytes);
    case 'image/webp':
      return bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'RIFF'
        && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.toString('latin1', 8, 12) === 'WEBP'
        && hasWebpFrame(bytes, 12, bytes.length, true);
    default: return false;
  }
}

function importedMetadata(entry: NativeEntry) {
  if (entry.type === 'session_info' && typeof entry.name === 'string') return { name: entry.name };
  if (entry.type === 'branch_summary' && typeof entry.summary === 'string' && typeof entry.fromId === 'string') {
    return { summary: entry.summary, fromId: entry.fromId };
  }
  if (entry.type === 'compaction' && typeof entry.summary === 'string'
    && (entry.firstKeptEntryId === null || typeof entry.firstKeptEntryId === 'string')) {
    return { summary: entry.summary, firstKeptEntryId: entry.firstKeptEntryId,
      tokensBefore: typeof entry.tokensBefore === 'number' ? entry.tokensBefore : 0 };
  }
}

function validConversationPart(value: unknown, role: 'user' | 'assistant'): boolean {
  if (!value || typeof value !== 'object') return false;
  const part = value as Record<string, unknown>;
  if (part.type === 'text') return typeof part.text === 'string';
  if (part.type === 'image') return role === 'user' && typeof part.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(part.data)
    && (part.data.endsWith('=') ? part.data.length % 4 === 0 : part.data.length % 4 !== 1)
    && typeof part.mimeType === 'string' && matchesImageFormat(part.data, part.mimeType);
  // These native assistant blocks are deliberately not imported.
  return role === 'assistant' && (part.type === 'thinking' || part.type === 'toolCall');
}

function decodeHandover(bytes: Buffer, name: string): SavedHandover | undefined {
  const id = FILE_NAME.exec(name)?.[1];
  if (!id || !bytes.length || bytes.length > MAXIMUM_BYTES || bytes.at(-1) !== 10) return;
  try {
    const [header, ...entries] = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trimEnd().split('\n')
      .map(line => JSON.parse(line));
    if (header?.type !== 'session' || header.version !== 3 || header.id !== id || header.parentSession !== undefined
      || typeof header.cwd !== 'string' || typeof header.timestamp !== 'string' || time(header.timestamp) === undefined) return;
    const known = new Map<string, NativeEntry>();
    for (const entry of entries) {
      if (!entry || typeof entry.type !== 'string' || typeof entry.id !== 'string' || !entry.id
        || known.has(entry.id) || (entry.parentId !== undefined && entry.parentId !== null && typeof entry.parentId !== 'string')) return;
      if (entry.type === 'message') {
        const message = entry.message;
        if (!message || typeof message.role !== 'string') return;
        if (message.role === 'assistant' && (!Array.isArray(message.content) || !validAssistantUsage(message.usage)
          || typeof message.provider !== 'string' || typeof message.model !== 'string' || typeof message.api !== 'string')) return;
        const role = message.role;
        if (role === 'user' || role === 'assistant') {
          if (!(role === 'user' && typeof message.content === 'string')
            && (!Array.isArray(message.content) || !message.content.every((part: unknown) => validConversationPart(part, role)))) return;
        }
      }
      known.set(entry.id, entry);
    }
    const seen = new Set<string>();
    const branch: NativeEntry[] = [];
    let last: NativeEntry | undefined = entries.at(-1);
    while (last) {
      if (seen.has(last.id)) return;
      const message = last.type === 'message' ? last.message : undefined;
      const conversation = message?.role === 'user' || message?.role === 'assistant';
      if ((conversation || importedMetadata(last)) && (typeof last.timestamp !== 'string' || time(last.timestamp) === undefined)) return;
      if (conversation) {
        const timestamp = (message as { timestamp?: unknown }).timestamp;
        if (typeof timestamp !== 'number' || !Number.isFinite(new Date(timestamp).getTime())) return;
      }
      seen.add(last.id);
      branch.push(last);
      // A stock byte trim can remove the parent of the first retained entry.
      last = last.parentId ? known.get(last.parentId) : undefined;
    }
    return { id, name, header, branch: branch.reverse() };
  } catch { return; }
}

/** Only offer the tracked regular blob from the cloned checkout, never a symlink or untracked file. */
export function readCloneHandover(repo: string): (SavedHandover & { blob: string }) | undefined {
  const git = (args: string[], maxBuffer = 64_000) => execFileSync('git', args, {
    cwd: repo, timeout: 5000, maxBuffer, stdio: ['ignore', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' },
  });
  try {
    if (git(['rev-parse', '--show-toplevel']).toString('utf8').trimEnd() !== realpathSync(repo)) return;
    const tree = git(['ls-tree', '-z', 'HEAD:transcript']).toString('utf8').split('\0').filter(Boolean);
    const transcripts = tree.filter(item => item.endsWith('.jsonl'));
    // Reject ambiguous or non-native repositories; do not silently choose one valid file among several.
    if (transcripts.length !== 1) return;
    const entry = /^(?:100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t([^\t/]+)$/.exec(transcripts[0]);
    if (!entry || !FILE_NAME.test(entry[2])) return;
    const [, blob, name] = entry;
    const length = Number(git(['cat-file', '-s', blob]).toString('ascii').trim());
    if (!Number.isSafeInteger(length) || length < 1 || length > MAXIMUM_BYTES) return;
    const candidate = decodeHandover(git(['cat-file', 'blob', blob], MAXIMUM_BYTES), name);
    return candidate && { ...candidate, blob };
  } catch { return; }
}

function localPath(dir: string, id: string): string | undefined {
  try {
    if (realpathSync(dir) !== dir) throw new Error('Local Pi transcript directory changed');
    const files = readdirSync(dir, { withFileTypes: true }).filter(file => file.name.endsWith(`_${id}.jsonl`));
    if (!files.length) return undefined;
    if (files.length !== 1 || !files[0].isFile()) throw new Error('Local Pi handover transcript is ambiguous');
    return join(dir, files[0].name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Read only comparison metadata from an unloaded native transcript, regardless of its size. */
export async function findLocalHandover(dir: string, id: string): Promise<{ path: string; saved: Conversation } | undefined> {
  const path = localPath(dir, id);
  if (!path) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let first = true;
  let current: string | undefined;
  const known = new Map<string, { parentId: string | null; entry?: TranscriptEntry }>();
  try {
    if (!(await file.stat()).isFile()) throw new Error('Local Pi handover transcript is not a regular file');
    for await (const line of file.readLines()) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      if (first) {
        if (row?.type !== 'session' || row.id !== id || row.parentSession !== undefined) throw new Error('Local Pi transcript identity changed');
        first = false;
        continue;
      }
      if (!row || typeof row.id !== 'string' || known.has(row.id)) throw new Error('Local Pi transcript is malformed');
      const entry = row.type === 'message' && (row.message?.role === 'user' || row.message?.role === 'assistant')
        ? { type: 'message', id: row.id, timestamp: row.timestamp, message: { role: row.message.role } } : undefined;
      known.set(row.id, { parentId: typeof row.parentId === 'string' ? row.parentId : null, entry });
      current = row.id;
    }
    if (first) throw new Error('Local Pi transcript has no native header');
    const seen = new Set<string>();
    const branch: TranscriptEntry[] = [];
    while (current) {
      const match = known.get(current);
      if (!match) break; // Stock trim can remove the initial parent.
      if (seen.has(current)) throw new Error('Local Pi transcript is malformed');
      seen.add(current);
      if (match.entry) branch.push(match.entry);
      current = match.parentId ?? undefined;
    }
    return { path, saved: { id, branch: branch.reverse() } };
  } finally {
    await file.close();
  }
}

/** Capture the receiving target before comparison, not after answering the dialog. */
export function snapshotHandoverTarget(dir: string, id: string) {
  const path = localPath(dir, id);
  if (!path) return { path, stamp: '', identity: '', size: 0 };
  const info = lstatSync(path, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) throw new Error('Local Pi transcript changed during handover');
  const identity = `${info.dev}:${info.ino}`;
  return { path, identity, size: Number(info.size), stamp: `${identity}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` };
}

/** Only the interrupted response and the branch receipt may appear after Yes. */
function isReleaseAppend(path: string, start: number, size: number, leaf: string | null): boolean {
  const length = size - start;
  if (length <= 0 || length > 1_048_576) return false;
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const tail = Buffer.alloc(length);
    for (let at = 0; at < length;) {
      const count = readSync(file, tail, at, length - at, start + at);
      if (!count) return false;
      at += count;
    }
    if (tail.at(-1) !== 10) return false;
    const rows = new TextDecoder('utf-8', { fatal: true }).decode(tail).slice(0, -1).split('\n');
    let aborted = false;
    for (const [index, line] of rows.entries()) {
      const row = JSON.parse(line);
      if (typeof row?.id !== 'string' || !row.id || row.parentId !== leaf || row.id === leaf) return false;
      if (!aborted && row.type === 'message' && row.message?.role === 'assistant' && row.message.stopReason === 'aborted') {
        aborted = true;
        leaf = row.id;
      } else if (index !== rows.length - 1 || row.type !== 'custom' || row.customType !== 'codeflare-handoff-branch'
        || row.data?.leaf !== leaf) return false;
    }
    return true;
  } catch { return false; }
  finally { closeSync(file); }
}

export function prepareHandoverTarget(saved: SavedHandover, dir: string, cwd: string, action: Exclude<TranscriptHandover, 'none'>,
  comparedStamp: string, activeLeaf?: string | null) {
  if (FILE_NAME.exec(saved.name)?.[1] !== saved.id || realpathSync(dir) !== dir) throw new Error('Invalid Pi handover target');
  const previous = snapshotHandoverTarget(dir, saved.id);
  if (previous.stamp !== comparedStamp || (action === 'import') === !!previous.path) throw new Error('Local Pi transcript changed before handover');
  const path = previous.path ?? join(dir, saved.name);
  const contents = action === 'resume-local' ? undefined : buildImportedTranscript(saved, cwd);
  const prefix = action === 'replace-local' && activeLeaf !== undefined ? hashTranscriptPrefix(path, previous.size) : undefined;
  const validate = (released = false) => {
    const current = snapshotHandoverTarget(dir, saved.id);
    if (current.path === previous.path && current.stamp === previous.stamp) return;
    // Prove both the original prefix and the exact permitted release suffix.
    if (released && prefix !== undefined && activeLeaf !== undefined && current.path === previous.path
      && current.identity === previous.identity && isReleaseAppend(path, previous.size, current.size, activeLeaf)
      && hashTranscriptPrefix(path, previous.size) === prefix && snapshotHandoverTarget(dir, saved.id).stamp === current.stamp) return;
    throw new Error('Local Pi transcript changed during handover');
  };
  validate();
  const install = () => {
    if (contents === undefined) {
      validate(true);
      return { id: saved.id, path, cwd };
    }
    const staged = join(dir, `.pi-handover-${randomUUID()}.tmp`);
    writeFileSync(staged, contents, { flag: 'wx', mode: 0o600 });
    try {
      validate(true);
      if (previous.path) renameSync(staged, path);
      else linkSync(staged, path);
    } finally {
      try { unlinkSync(staged); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return { id: saved.id, path, cwd };
  };
  return Object.assign(install, { validate: () => validate() });
}

// An imported transcript carries conversation, not extension or tool authority.
// Local materialization happens only after the receiving writer has stopped.
export function buildImportedTranscript(saved: SavedHandover, cwd: string): string {
  const { type, version, id, timestamp } = saved.header;
  const rows: unknown[] = [{ type, version, id, timestamp, cwd }];
  let parentId: string | null = null;
  for (const entry of saved.branch) {
    const base = { type: entry.type, id: entry.id, parentId, timestamp: entry.timestamp };
    const metadata = importedMetadata(entry);
    if (metadata) rows.push({ ...base, ...metadata });
    else if (entry.type === 'message' && entry.message) {
      const message = entry.message as Record<string, unknown>;
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      const parts = Array.isArray(message.content) ? message.content : [];
      const text = parts.flatMap(part => part?.type === 'text' && typeof part.text === 'string'
        ? [{ type: 'text', text: part.text }] : []);
      if (message.role === 'user') {
        const content = typeof message.content === 'string' ? message.content : parts.flatMap<
          { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        >(part => {
          if (part?.type === 'text' && typeof part.text === 'string') return [{ type: 'text', text: part.text }];
          if (part?.type === 'image' && typeof part.data === 'string'
            && handoverImageMime.test(part.mimeType)) return [{ type: 'image', data: part.data, mimeType: part.mimeType }];
          return [];
        });
        rows.push({ ...base, message: { role: 'user', content, timestamp: message.timestamp } });
      } else {
        const { api, provider, model, usage } = message;
        rows.push({ ...base, message: { role: 'assistant', content: text, api, provider, model, usage,
          stopReason: 'stop', timestamp: message.timestamp } });
      }
    } else continue;
    parentId = entry.id;
  }
  return rows.map(row => JSON.stringify(row)).join('\n') + '\n';
}

export function requestHandoverMailbox<T>(runtime: string, input: Record<string, unknown>): Promise<T | undefined> {
  return new Promise(resolve => {
    const socket = createConnection(join(runtime, 'pi-web-attention.sock'));
    let body = '';
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => resolve(undefined));
    socket.on('connect', () => socket.end(JSON.stringify(input)));
    socket.on('data', chunk => { body += chunk; if (body.length > 4096) socket.destroy(); });
    socket.on('end', () => { try { resolve(JSON.parse(body) ?? undefined); } catch { resolve(undefined); } });
  });
}

/** Pi opens a switchSession target before retiring the source. Use its post-teardown
 * context for replacement, with no prompt, persistence, or extra native session file. */
export async function resumeAfterNativeTeardown(ctx: Pick<ExtensionCommandContext, 'newSession'>,
  install: () => { path: string }): Promise<boolean> {
  let resumed = false;
  const retired = await ctx.newSession({ withSession: async next => {
    const path = next.sessionManager.getSessionFile();
    if (path && existsSync(path)) throw new Error('Temporary Pi session was unexpectedly persisted');
    resumed = !(await next.switchSession(install().path)).cancelled;
  } });
  return !retired.cancelled && resumed;
}

/** Legacy Herdr does not use a Host-owned writer; the native Pi owns its switch. */
const herdrBaselinesKey = Symbol.for('codeflare.pi.herdr-handover-baselines');
const herdrState = globalThis as typeof globalThis & {
  [herdrBaselinesKey]?: WeakMap<object, ReturnType<typeof createHandoverBaseline>>;
};
// Native session managers survive extension reload, but not a native replacement.
const herdrBaselines = herdrState[herdrBaselinesKey] ??= new WeakMap();

export default function registerHerdrHandover(pi: ExtensionAPI): void {
  const session = process.env.SESSION_ID;
  if (process.env.SESSION_MODE !== 'advanced' || process.env.CODEFLARE_TERMINAL_MODE !== 'herdr'
    || process.env.TERMINAL_ID !== '1' || process.env.MANUAL_TAB || process.env.CODEFLARE_OPERATOR_SESSION
    || process.env.CODEFLARE_PI_TERMINAL_PID || !session) return;
  const runtime = process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare';
  const offers = new Set<string>();
  const abort = new AbortController();
  const command = 'codeflare-resume-clone';
  let timer: ReturnType<typeof setInterval> | undefined;
  let offering = false;
  let approved: { context: ExtensionContext; token: string; install: ReturnType<typeof prepareHandoverTarget>; write: boolean } | undefined;

  pi.registerCommand(command, {
    description: 'Finish a manually authorized Git transcript handover',
    async handler(token, context) {
      const intent = approved;
      if (!intent || context.sessionManager !== intent.context.sessionManager || token.trim() !== intent.token || abort.signal.aborted) return;
      approved = undefined;
      try {
        intent.install.validate();
        if (intent.write) await resumeAfterNativeTeardown(context, intent.install);
        else await context.switchSession(intent.install().path);
      } catch {
        // The original persisted conversation remains resumable when validation refuses.
        try { context.ui.notify('Pi transcript handover could not be completed.', 'warning'); } catch { /* Context was already retired. */ }
      }
    },
  });
  const unsubscribe = pi.events.on('codeflare:repository-cloned', path => {
    if (typeof path === 'string' && offers.size < 8) offers.add(path);
  });

  async function offer(context: ExtensionContext) {
    if (offering || approved || abort.signal.aborted) return;
    offering = true;
    try {
      const direct = offers.values().next().value;
      if (direct) offers.delete(direct);
      const repo = direct ?? await requestHandoverMailbox<string>(runtime, { op: 'next-native-clone', session });
      if (!repo || abort.signal.aborted) return;
      const saved = readCloneHandover(repo);
      if (!saved) return;
      const manager = context.sessionManager;
      const active = manager.getSessionId() === saved.id;
      const dir = manager.getSessionDir();
      const leaf = manager.getLeafId();
      const compared = snapshotHandoverTarget(dir, saved.id);
      const local = active ? { id: saved.id, branch: manager.getBranch(), openedOldest: herdrBaselines.get(manager)?.get(saved.id) }
        : (await findLocalHandover(dir, saved.id))?.saved;
      const action = decideTranscriptHandover(saved, local && { ...local, active });
      if (action === 'none') return;
      const install = prepareHandoverTarget(saved, dir, manager.getCwd(), action, compared.stamp, active ? leaf : undefined);
      if (!await confirmTranscriptHandover(context.ui, action, repo, abort.signal)) return;
      if (readCloneHandover(repo)?.blob !== saved.blob || abort.signal.aborted || (active && manager.getLeafId() !== leaf)) return;
      install.validate();
      const token = randomUUID();
      approved = { context, token, install, write: action !== 'resume-local' };
      // Dispatch a native extension command, not a model turn; do not await it in the clone tool hook.
      pi.sendUserMessage(`/${command} ${token}`, { expandPromptTemplates: true });
    } catch { /* An optional import never fails an otherwise successful Git clone. */ }
    finally { offering = false; }
  }

  pi.on('session_start', (event, context) => {
    if (!context.hasUI || context.mode !== 'tui' || context.sessionManager.getHeader()?.parentSession) return;
    if (event.reason !== 'reload') {
      const manager = context.sessionManager;
      const baseline = createHandoverBaseline();
      baseline.open(manager.getSessionId(), manager.getBranch(), true);
      herdrBaselines.set(manager, baseline);
    }
    timer = setInterval(() => { void offer(context); }, 1500);
    timer.unref();
  });
  pi.on('session_shutdown', () => { abort.abort(); clearInterval(timer); approved = undefined; unsubscribe(); });
}
