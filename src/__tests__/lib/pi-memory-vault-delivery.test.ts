import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { substituteGraphEngine } from '../../../host/__fixtures__/vault-graph-engine.mjs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildPublicExtractionRequest,
  extractionDue,
  extractionTranscriptFacts,
  parseActiveExtractionRequest,
  parseMemoryCaptureRequest,
  parseSessionEntries,
  realUserPromptCount,
  parseVaultExtractRequest,
  vaultEvidenceSpoolRoot,
  type ExtractionJob,
  type PublicExtractionRequest,
  capTurn,
  compactMessages,
  MEMORY_CAPTURE_MAX_RESCUED_REFS,
  MEMORY_CAPTURE_MAX_TOTAL_CHARS,
  MEMORY_CAPTURE_MAX_TURN_CHARS,
} from '../../../preseed/agents/pi/extensions/memory-vault-helpers';
import {
  registerMemoryVault,
  type MemoryVaultDependencies,
  type MemoryVaultPi,
} from '../../../preseed/agents/pi/extensions/memory-vault';
import { runVaultEvidence } from '../../../preseed/agents/pi/scripts/vault-extraction-evidence.mjs';
import { readVaultManifest } from '../../../preseed/agents/pi/extensions/vault-manifest-fs';
import { recallBlock } from '../../../preseed/agents/pi/extensions/post-compaction-recall-helpers';

// Model an unreadable eligible file without relying on chmod under root.
const scanRace = vi.hoisted(() => ({ path: '', duringRead: undefined as (() => void) | undefined }));
const readFailure = vi.hoisted(() => ({ path: '' }));
const retirementFailure = vi.hoisted(() => ({ unlink: '', replace: '' }));
const pointerRace = vi.hoisted(() => ({
  path: '', beforeUnlink: undefined as (() => void) | undefined,
  pendingRead: undefined as { path: string; bytes: string } | undefined,
}));
const sweep = vi.hoisted(() => ({ path: '', afterRemoval: undefined as (() => void) | undefined }));
const spoolFailure = vi.hoisted(() => ({ path: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readFileSync: (path: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) => {
    if (pointerRace.pendingRead && path === pointerRace.pendingRead.path) {
      const { bytes } = pointerRace.pendingRead;
      pointerRace.pendingRead = undefined;
      return bytes;
    }
    if (path === scanRace.path && scanRace.duringRead) {
      const run = scanRace.duringRead;
      scanRace.duringRead = undefined;
      run();
    }
    if (path === readFailure.path) throw Object.assign(new Error('fixture eligible-file read failed'), { code: 'EIO' });
    return Reflect.apply(fs.readFileSync, fs, [path, ...args]);
  }, unlinkSync: (path: Parameters<typeof fs.unlinkSync>[0]) => {
    if (path === retirementFailure.unlink) throw Object.assign(new Error('snapshot unlink failed'), { code: 'EIO' });
    if (path === pointerRace.path) {
      const compete = pointerRace.beforeUnlink;
      pointerRace.beforeUnlink = undefined;
      compete?.();
    }
    fs.unlinkSync(path);
  }, renameSync: (...args: Parameters<typeof fs.renameSync>) => {
    if (args[1] === retirementFailure.replace) throw Object.assign(new Error('snapshot replacement failed'), { code: 'EIO' });
    fs.renameSync(...args);
  }, rmSync: (path: Parameters<typeof fs.rmSync>[0], ...args: unknown[]) => {
    if (path === spoolFailure.path) throw Object.assign(new Error('fixture spool cleanup failed'), { code: 'EIO' });
    Reflect.apply(fs.rmSync, fs, [path, ...args]);
    if (path === sweep.path) {
      const atBoundary = sweep.afterRemoval;
      sweep.afterRemoval = undefined;
      atBoundary?.();
    }
  } };
});

const NOW = Date.parse('2026-07-14T10:00:00.000Z');
const UUIDS = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000005',
];
const roots: string[] = [];
let entrySequence = 0;

interface SentMessage {
  message: {
    customType: string;
    content?: string;
    display?: boolean;
    details?: { items?: Array<Record<string, unknown>> };
  };
  options?: { deliverAs?: 'followUp' | 'steer'; triggerTurn?: boolean };
}

type DeliveryJob = ExtractionJob | 'transcript-trim';
type Handler = (event: unknown, ctx: TestContext) => void | Promise<void>;
interface TestContext {
  cwd: string;
  sessionManager: {
    getSessionFile(): string;
    getSessionId(): string;
    getHeader(): Record<string, unknown>;
    getBranch?(): readonly Record<string, unknown>[];
    getEntries?(): readonly Record<string, unknown>[];
  };
}

class FakePi implements MemoryVaultPi {
  readonly handlers = new Map<string, Handler[]>();
  readonly sent: SentMessage[] = [];
  readonly operations: string[] = [];
  private activeTools = ['read', 'bash'];
  private readonly allTools = [
    { name: 'read', description: 'Read files' },
    { name: 'bash', description: 'Run shell commands' },
    { name: 'subagent', description: 'Launch a background specialist' },
  ];

  constructor(private readonly sessionFile: string) {}

  on(event: string, handler: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }

  getActiveTools(): string[] {
    return [...this.activeTools];
  }

  getAllTools(): Array<{ name: string; description: string }> {
    return this.allTools.map((tool) => ({ ...tool }));
  }

  setActiveTools(names: string[]): void {
    this.activeTools = [...names];
    this.operations.push(`activate:${names.join(',')}`);
  }

  sendMessage(message: SentMessage['message'], options?: SentMessage['options']): void {
    this.operations.push(`send:${message.customType}`);
    this.sent.push({ message, options });
    appendEntry(this.sessionFile, {
      type: 'custom_message',
      id: nextId('custom'),
      parentId: null,
      timestamp: new Date(NOW).toISOString(),
      ...message,
    });
  }

  async emit(event: string, payload: unknown, ctx: TestContext): Promise<void> {
    for (const handler of this.handlers.get(event) ?? []) await handler(payload, ctx);
  }
}

interface Harness {
  root: string;
  paths: MemoryVaultDependencies['paths'];
  sessionFile: string;
  sessionId: string;
  pi: FakePi;
  ctx: TestContext;
  setNow(value: number): void;
  emit(event: string, payload?: unknown): Promise<void>;
}

function nextId(prefix: string): string {
  entrySequence += 1;
  return `${prefix}-${entrySequence}`;
}

function appendEntry(path: string, ...entries: Array<Record<string, unknown>>): void {
  appendFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
}

function userMessage(content: string, timestamp = '2026-07-14T09:00:00.000Z'): Record<string, unknown> {
  return {
    type: 'message',
    id: nextId('user'),
    parentId: null,
    timestamp,
    message: { role: 'user', content, timestamp: Date.parse(timestamp) },
  };
}

function toolCall(
  toolUseId: string,
  job: DeliveryJob,
  request: PublicExtractionRequest,
  timestamp = '2026-07-14T09:45:00.000Z',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: 'message',
    id: nextId('assistant'),
    parentId: null,
    timestamp,
    message: {
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: toolUseId,
        name: 'subagent',
        arguments: { ...request, subagent_type: job, ...overrides },
      }],
      timestamp: Date.parse(timestamp),
    },
  };
}

function notification(toolUseId: string, status = 'Done'): Record<string, unknown> {
  return {
    type: 'custom_message',
    id: nextId('notification'),
    parentId: null,
    timestamp: '2026-07-14T09:46:00.000Z',
    customType: 'subagent-notification',
    content: `<task-notification>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n</task-notification>`,
    display: true,
  };
}

function launchEntry(
  requestId: string,
  job: ExtractionJob,
  reminder: number,
  request: PublicExtractionRequest,
): Record<string, unknown> {
  return {
    type: 'custom_message',
    id: nextId('launch'),
    parentId: null,
    timestamp: '2026-07-14T09:20:00.000Z',
    customType: 'background-extraction-launch',
    content: 'launch',
    display: true,
    details: { items: [{ requestId, jobType: job, reminder, request }] },
  };
}

function makeHarness(options: { child?: boolean; existingVault?: boolean } = {}): Harness {
  const root = mkdtempSync(join(tmpdir(), 'pi-memory-vault-'));
  roots.push(root);
  const vaultRoot = join(root, 'Vault');
  const cacheDir = join(root, 'cache');
  const memoryCounterDir = join(root, 'counters');
  const promptsDir = join(root, 'prompts');
  const sessionFile = join(root, 'session.jsonl');
  const sessionId = 'session-1';
  const paths = {
    vaultRoot,
    cacheDir,
    memoryCounterDir,
    memoryPromptFile: join(promptsDir, 'memory-agent-prompt.md'),
    vaultPromptFile: join(promptsDir, 'vault-extract-prompt.md'),
    vaultManifestFile: join(vaultRoot, 'graphify-out', 'vault-extract-manifest.json'),
    vaultInitializationFile: join(vaultRoot, 'graphify-out', 'vault-extract-initialized'),
    vaultMarkerFile: join(cacheDir, 'vault-extract.last'),
  };
  if (options.existingVault) mkdirSync(join(vaultRoot, 'Notes'), { recursive: true });
  mkdirSync(promptsDir, { recursive: true });
  writeFileSync(paths.memoryPromptFile, '# memory fixture\n', 'utf8');
  writeFileSync(paths.vaultPromptFile, '# vault fixture\n', 'utf8');
  writeFileSync(sessionFile, `${JSON.stringify({
    type: 'session',
    version: 3,
    id: sessionId,
    cwd: root,
    ...(options.child ? { parentSession: '/tmp/parent.jsonl' } : {}),
  })}\n`, 'utf8');

  let now = NOW;
  let uuidIndex = 0;
  const dependencies: MemoryVaultDependencies = {
    paths,
    now: () => now,
    randomUUID: () => UUIDS[uuidIndex++] ?? UUIDS.at(-1)!,
  };
  const pi = new FakePi(sessionFile);
  const ctx: TestContext = {
    cwd: root,
    sessionManager: {
      getSessionFile: () => sessionFile,
      getSessionId: () => sessionId,
      getHeader: () => options.child ? { parentSession: '/tmp/parent.jsonl' } : { id: sessionId },
    },
  };
  registerMemoryVault(pi, dependencies);
  return {
    root,
    paths,
    sessionFile,
    sessionId,
    pi,
    ctx,
    setNow: (value) => { now = value; },
    emit: async (event, payload = {}) => pi.emit(event, payload, ctx),
  };
}

function memoryPointerPath(harness: Harness): string {
  return join(harness.paths.memoryCounterDir, `${harness.sessionId}.vars`);
}

function memoryCounterPath(harness: Harness): string {
  return join(harness.paths.memoryCounterDir, `${harness.sessionId}.count`);
}

function vaultCheckCounterPath(harness: Harness): string {
  return join(harness.paths.memoryCounterDir, `${harness.sessionId}.vault-count`);
}

function vaultPointerPath(harness: Harness): string {
  return join(harness.paths.cacheDir, 'vault-extract.pi.vars');
}

function vaultChunkPath(harness: Harness, requestId: string): string {
  return join(harness.paths.vaultRoot, 'graphify-out', `.graphify_chunk_${requestId}.json`);
}

function vaultChunk(requestId: string, sourceFiles: string[]): string {
  return `${JSON.stringify({
    nodes: sourceFiles.map((sourceFile, index) => ({
      id: `document_${requestId}_${index}`,
      label: 'captured document',
      file_type: 'document',
      source_file: sourceFile,
      source_location: null,
      source_url: null,
      captured_at: null,
      author: null,
      contributor: null,
    })),
    edges: [],
    hyperedges: [],
    input_tokens: 0,
    output_tokens: 0,
  })}\n`;
}

function writePostCommitChunk(harness: Harness, requestId: string, sourceFiles: string[]): void {
  writeFileSync(vaultChunkPath(harness, requestId), vaultChunk(requestId, sourceFiles), 'utf8');
}

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
}

function memoryExecutionPath(harness: Harness, requestId: string): string {
  return join(harness.paths.cacheDir, `memory-capture.${harness.sessionId}.${requestId}.vars`);
}

function legacyMemoryExecutionPath(harness: Harness, requestId: string): string {
  return join(harness.paths.memoryCounterDir, `${harness.sessionId}.${requestId}.vars`);
}

function activeExecutionPath(harness: Harness, job: ExtractionJob): string {
  const pointerPath = job === 'memory-capture' ? memoryPointerPath(harness) : vaultPointerPath(harness);
  const requestId = String(readJson(pointerPath).requestId);
  return job === 'memory-capture'
    ? memoryExecutionPath(harness, requestId)
    : join(harness.paths.cacheDir, `vault-extract.pi.${requestId}.vars`);
}

function latestLaunchMessage(pi: FakePi, job: DeliveryJob): SentMessage {
  const sent = [...pi.sent].reverse().find((candidate) =>
    candidate.message.customType === 'background-extraction-launch'
    && candidate.message.details?.items?.some((item) => item.jobType === job));
  if (!sent) throw new Error(`missing ${job} launch message`);
  return sent;
}

function modelVisibleLaunchItems(sent: SentMessage): Array<Record<string, unknown>> {
  const match = sent.message.content?.match(/<extraction-items-json>\n(.+)\n<\/extraction-items-json>/s);
  if (!match) throw new Error('missing model-visible extraction items');
  return JSON.parse(match[1]) as Array<Record<string, unknown>>;
}

function markdownHeadings(content: string | undefined): string[] {
  return String(content ?? '').split('\n').filter((line) => /^#{2,3} /.test(line));
}

function extractionJobLines(content: string | undefined): string[] {
  return String(content ?? '').split('\n').filter((line) => /^- `(?:memory-capture|vault-extract)`/.test(line));
}

function latestLaunch(pi: FakePi, job: DeliveryJob): { requestId: string; reminder: number; request: PublicExtractionRequest } {
  const sent = latestLaunchMessage(pi, job);
  const item = sent.message.details?.items?.find((candidate) => candidate.jobType === job);
  if (!item) throw new Error(`missing ${job} launch`);
  return item as unknown as { requestId: string; reminder: number; request: PublicExtractionRequest };
}

async function appendPrompt(harness: Harness, ordinal: number): Promise<void> {
  const content = `real prompt ${ordinal}`;
  appendEntry(harness.sessionFile, userMessage(content));
  await harness.emit('before_agent_start', { prompt: content });
}

async function triggerVaultCheck(harness: Harness): Promise<void> {
  mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
  if (!existsSync(memoryCounterPath(harness))) writeFileSync(memoryCounterPath(harness), '0', 'utf8');
  // Reuse the memory cadence even when its earlier request is still pending.
  const messages = parseSessionEntries(readFileSync(harness.sessionFile, 'utf8'))
    .map((entry: any) => entry.message).filter(Boolean);
  const currentCount = realUserPromptCount(messages);
  for (let ordinal = currentCount + 1; ordinal <= currentCount + 20; ordinal += 1) {
    await appendPrompt(harness, ordinal);
  }
}

function launchedMemoryRequest(harness: Harness, pi = harness.pi): Record<string, any> {
  const launch = latestLaunch(pi, 'memory-capture');
  const varsFile = launch.request.prompt.match(/^VARS_FILE=(.+)$/m)?.[1];
  if (!varsFile) throw new Error('missing public memory request variables path');
  return readJson(varsFile);
}

function writeCaptureNote(harness: Harness, request: Record<string, any>): string {
  const target = join(harness.paths.vaultRoot, 'Raw', 'Sessions', request.captureFilename);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, [
    '---',
    `session_id: ${harness.sessionId}`,
    `captured_at: ${JSON.stringify(request.captureTimestamp)}`,
    `captured_prompt_count: ${request.promptCount}`,
    '---',
    '# Captured conversation',
    request.transcript,
  ].join('\n'), 'utf8');
  return target;
}

function writeHistoricalCapture(harness: Harness): string {
  const target = join(harness.paths.vaultRoot, 'Raw', 'Sessions', 'historical-1013.md');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, [
    '---',
    `session_id: ${harness.sessionId}`,
    'captured_prompt_count: 1013',
    '---',
    '# Historical conversation must remain available',
  ].join('\n'), 'utf8');
  return target;
}

async function startRebasedCapture(harness: Harness): Promise<void> {
  mkdirSync(harness.paths.memoryCounterDir, { recursive: true });
  writeFileSync(memoryCounterPath(harness), '1013', 'utf8');
  for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
    appendEntry(harness.sessionFile, userMessage(`retained conversation ${ordinal}`));
  }
  await harness.emit('before_agent_start', { prompt: 'retained conversation 3' });
  await harness.emit('agent_settled');
}

async function completeMemoryCapture(harness: Harness): Promise<string> {
  const launch = latestLaunch(harness.pi, 'memory-capture');
  const request = launchedMemoryRequest(harness);
  const toolUseId = nextId('successful-memory');
  appendEntry(harness.sessionFile, toolCall(toolUseId, 'memory-capture', launch.request));
  const target = writeCaptureNote(harness, request);
  appendEntry(harness.sessionFile, notification(toolUseId));
  await harness.emit('agent_settled');
  return target;
}

async function failExactAttempts(harness: Harness, job: DeliveryJob): Promise<void> {
  await harness.emit('agent_settled');
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const launch = latestLaunch(harness.pi, job);
    const toolUseId = nextId(`${job}-attempt`);
    appendEntry(harness.sessionFile, toolCall(toolUseId, job, launch.request), notification(toolUseId, 'Error'));
    await harness.emit('agent_settled');
  }
}

// Only request delivery is exercised: no worker or real transcript replacement.
function makeTrimEligible(harness: Harness): void {
  const line = `${JSON.stringify({ type: 'custom', customType: 'fixture-padding', data: 'x'.repeat(1_000_000) })}\n`;
  for (let index = 0; index < 50; index += 1) appendFileSync(harness.sessionFile, line);
  harness.ctx.sessionManager.getBranch = () => [];
  harness.ctx.sessionManager.getEntries = () => parseSessionEntries(readFileSync(harness.sessionFile, 'utf8'));
}

function deliveredItems(harness: Harness): Array<Record<string, unknown>> {
  return harness.pi.sent.filter((sent) => sent.message.customType === 'background-extraction-launch')
    .flatMap((sent) => modelVisibleLaunchItems(sent));
}

async function completeVaultCapture(harness: Harness): Promise<void> {
  const launch = latestLaunch(harness.pi, 'vault-extract');
  const callId = nextId('successful-vault');
  writePostCommitChunk(harness, launch.requestId, readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles);
  appendEntry(harness.sessionFile, toolCall(callId, 'vault-extract', launch.request), notification(callId));
  await harness.emit('agent_settled');
}

afterEach(() => {
  vi.unstubAllEnvs();
  pointerRace.path = '';
  pointerRace.beforeUnlink = undefined;
  pointerRace.pendingRead = undefined;
  sweep.path = '';
  sweep.afterRemoval = undefined;
  readFailure.path = '';
  retirementFailure.unlink = '';
  retirementFailure.replace = '';
  delete process.env.CODEFLARE_MEMORY_MODEL;
  delete process.env.USER_TIMEZONE;
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('@gotgenes/pi-subagents:service')];
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('REQ-MEM-034: explicit publication only', () => {
  it('REQ-MEM-034: startup and first prompt do not publish restored Vault or checkout graphs', async () => {
    const harness = makeHarness({ existingVault: true });
    const graphDir = join(harness.paths.vaultRoot, 'graphify-out');
    mkdirSync(graphDir, { recursive: true });
    const cumulative = join(graphDir, 'vault-graph.json');
    const derived = join(graphDir, 'graph.json');
    writeFileSync(cumulative, '{"nodes":[{"id":"retained"}],"links":[]}');
    writeFileSync(derived, '{"nodes":[],"links":[]}');
    mkdirSync(harness.paths.cacheDir, { recursive: true });
    const sentinel = join(harness.paths.cacheDir, 'graphify-active-cwd');
    writeFileSync(sentinel, `${harness.paths.vaultRoot}\n`);
    const bin = join(harness.root, 'bin');
    mkdirSync(bin);
    const publishedTag = join(harness.root, 'published-tag');
    writeFileSync(join(bin, 'flock'), '#!/bin/sh\nshift 3\nexec "$@"\n');
    writeFileSync(join(bin, 'graphify'), `#!/bin/sh\nprintf '%s\\n' "$5" > '${publishedTag}'\n`);
    chmodSync(join(bin, 'flock'), 0o755);
    chmodSync(join(bin, 'graphify'), 0o755);
    vi.stubEnv('CODEFLARE_GRAPH_PUBLICATION_ON_READY', undefined);
    const inheritedPath = process.env.PATH;
    process.env.PATH = `${bin}:${inheritedPath ?? ''}`;
    try {
      await harness.emit('session_start');
      expect(existsSync(publishedTag)).toBe(false);
      expect(readFileSync(sentinel, 'utf8')).toBe(`${harness.paths.vaultRoot}\n`);
      expect(readFileSync(cumulative, 'utf8')).toBe('{"nodes":[{"id":"retained"}],"links":[]}');
      expect(readFileSync(derived, 'utf8')).toBe('{"nodes":[],"links":[]}');

      const ordinary = join(harness.root, 'ordinary');
      mkdirSync(join(ordinary, 'graphify-out'), { recursive: true });
      writeFileSync(join(ordinary, 'graphify-out', 'graph.json'), '{"nodes":[]}');
      writeFileSync(sentinel, `${ordinary}\n`);
      await harness.emit('session_start');
      await appendPrompt(harness, 1);
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('1');
      expect(existsSync(publishedTag)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      process.env.PATH = inheritedPath;
    }
  });

  it('REQ-MEM-017: a saved capture becomes semantic input at the next ordinary Vault check', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    await startRebasedCapture(harness);
    const capture = await completeMemoryCapture(harness);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('3');
    expect(existsSync(join(harness.paths.vaultRoot, 'graphify-out', 'vault-graph.json'))).toBe(false);
    const before = deliveredItems(harness).length;
    for (let ordinal = 4; ordinal <= 23; ordinal++) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).slice(before).map(item => item.jobType)).toEqual(['memory-capture', 'vault-extract']);
    expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([capture]);
  });
});

describe('REQ-MEM-014/REQ-MEM-015: public extraction transcript contracts', () => {
  it('validates active, memory, and Vault request boundaries', () => {
    const memory = {
      version: 1,
      requestId: UUIDS[0],
      sessionId: 'session-1',
      promptCount: 20,
      captureTimestamp: '2026-07-14T10-00-00',
      captureFilename: '2026-07-14T10-00-00-session-1.md',
      transcript: '## user\nhello',
    };
    const vault = {
      version: 1,
      requestId: UUIDS[1],
      changedFiles: ['/vault/a.md', '/vault/b.md'],
      stagedManifestHash: 'a'.repeat(64),
    };

    expect(parseActiveExtractionRequest({ version: 1, requestId: UUIDS[0] })).toEqual({ version: 1, requestId: UUIDS[0] });
    expect(parseMemoryCaptureRequest(memory)).toEqual(memory);
    expect(parseVaultExtractRequest({ ...vault, changedFiles: [...vault.changedFiles].reverse() })).toEqual(vault);
    expect(parseMemoryCaptureRequest({ ...memory, sessionId: '../escape' })).toBeUndefined();
    expect(parseMemoryCaptureRequest({ ...memory, captureFilename: '../capture.md' })).toBeUndefined();
    expect(parseVaultExtractRequest({ ...vault, stagedManifestHash: 'not-a-hash' })).toBeUndefined();
  });

  it('REQ-MEM-016: builds one bounded medium-reasoning public background request', () => {
    const base = {
      job: 'memory-capture' as const,
      requestId: UUIDS[0],
      promptFile: '/prompts/memory.md',
      varsFile: '/vars/request.json',
    };
    expect(buildPublicExtractionRequest(base)).toMatchObject({
      subagent_type: 'memory-capture',
      description: 'Capture session memory',
      run_in_background: true,
      inherit_context: false,
      thinking: 'medium',
      max_turns: 10,
    });
    expect(buildPublicExtractionRequest({ ...base, job: 'vault-extract' })).toMatchObject({
      subagent_type: 'vault-extract',
      run_in_background: true,
      inherit_context: false,
      thinking: 'medium',
      max_turns: 7,
    });
    expect(buildPublicExtractionRequest({ ...base, model: '  ' })).not.toHaveProperty('model');
    expect(buildPublicExtractionRequest({ ...base, model: 'provider/model' })).toHaveProperty('model', 'provider/model');
  });

  it('correlates exact public calls and reconstructs running, failed, and successful state', () => {
    const request = buildPublicExtractionRequest({
      job: 'memory-capture',
      requestId: UUIDS[0],
      promptFile: '/prompt',
      varsFile: '/vars',
    });
    const entries = [
      launchEntry(UUIDS[0], 'memory-capture', 0, request),
      toolCall('wrong-background', 'memory-capture', request, undefined, { run_in_background: false }),
      toolCall('wrong-thinking', 'memory-capture', request, undefined, { thinking: 'high' }),
      toolCall('wrong-turn-limit', 'memory-capture', request, undefined, { max_turns: 70 }),
      toolCall('wrong-prompt-path', 'memory-capture', request, undefined, {
        prompt: request.prompt.replace('VARS_FILE=/vars', 'VARS_FILE=/other'),
      }),
      toolCall('exact-call', 'memory-capture', request),
    ];
    expect(extractionTranscriptFacts({
      entries,
      requestId: UUIDS[0],
      job: 'memory-capture',
      now: NOW,
      successQualifies: () => true,
    })).toMatchObject({ launchCount: 1, attemptCount: 1, pendingLaunch: false, state: 'running', giveup: false });

    const awaitingPublicCall = extractionTranscriptFacts({
      entries: [launchEntry(UUIDS[0], 'memory-capture', 0, request)],
      requestId: UUIDS[0],
      job: 'memory-capture',
      now: NOW,
      successQualifies: () => true,
    });
    expect(awaitingPublicCall).toMatchObject({ launchCount: 1, attemptCount: 0, pendingLaunch: true, state: 'missing' });
    expect(extractionDue(awaitingPublicCall)).toEqual({ kind: 'none' });

    expect(extractionTranscriptFacts({
      entries,
      requestId: UUIDS[0],
      job: 'memory-capture',
      now: NOW + (30 * 60 * 1000),
      successQualifies: () => true,
    }).state).toBe('running');

    expect(extractionTranscriptFacts({
      entries: [...entries, notification('exact-call')],
      requestId: UUIDS[0],
      job: 'memory-capture',
      now: NOW,
      successQualifies: () => true,
    }).state).toBe('succeeded');
    expect(extractionTranscriptFacts({
      entries: [...entries, notification('exact-call')],
      requestId: UUIDS[0],
      job: 'memory-capture',
      now: NOW,
      successQualifies: () => false,
    }).state).toBe('failed');

    for (const status of ['Wrapped up (turn limit)', 'Wrapped up (reached turn limit)', 'Wrapped up (after turn-budget warning)']) {
      const turnLimited = [...entries, notification('exact-call', status)];
      expect(extractionTranscriptFacts({
        entries: turnLimited,
        requestId: UUIDS[0],
        job: 'memory-capture',
        now: NOW,
        successQualifies: () => true,
      }).state).toBe('succeeded');
      expect(extractionTranscriptFacts({
        entries: turnLimited,
        requestId: UUIDS[0],
        job: 'memory-capture',
        now: NOW,
        successQualifies: () => false,
      }).state).toBe('failed');
    }
  });

  it.each([7, 10])('REQ-MEM-016: correlates an exact memory call with supported %i-turn budget', (budget) => {
    const request = {
      ...buildPublicExtractionRequest({
        job: 'memory-capture', requestId: UUIDS[0], promptFile: '/prompt', varsFile: '/frozen.vars',
      }),
      max_turns: budget,
    } as PublicExtractionRequest;
    const entries = [launchEntry(UUIDS[0], 'memory-capture', 0, request), toolCall('supported', 'memory-capture', request)];
    const input = { requestId: UUIDS[0], job: 'memory-capture' as const, now: NOW, successQualifies: () => true };
    expect(extractionTranscriptFacts({ ...input, entries })).toMatchObject({
      launchCount: 1, attemptCount: 1, pendingLaunch: false, state: 'running',
    });
    expect(extractionTranscriptFacts({ ...input, entries: [...entries, notification('supported', 'Completed')] }))
      .toMatchObject({ attemptCount: 1, state: 'succeeded' });
  });

  it('REQ-MEM-016: rejects unsupported memory budgets and a ten-turn Vault budget', () => {
    for (const job of ['memory-capture', 'vault-extract'] as const) {
      const request = buildPublicExtractionRequest({ job, requestId: UUIDS[0], promptFile: '/prompt', varsFile: '/frozen.vars' });
      const budgets = [0, 4, 6, 8, 9, 11, 70, '7', '10', null, ...(job === 'vault-extract' ? [10] : [])];
      for (const max_turns of budgets) {
        const invalid = { ...request, max_turns } as PublicExtractionRequest;
        const facts = extractionTranscriptFacts({
          entries: [launchEntry(UUIDS[0], job, 0, invalid), toolCall('invalid-budget', job, invalid), notification('invalid-budget', 'Completed')],
          requestId: UUIDS[0], job, now: NOW, successQualifies: () => true,
        });
        expect(facts, `${job}: ${String(max_turns)}`).toMatchObject({ launchCount: 0, attemptCount: 0, state: 'missing' });
      }
    }
  });

  it('REQ-MEM-014: supported budgets do not relax exact frozen request and native completion correlation', () => {
    for (const budget of [7, 10]) {
      const request = {
        ...buildPublicExtractionRequest({ job: 'memory-capture', requestId: UUIDS[0], promptFile: '/prompt', varsFile: '/frozen.vars' }),
        max_turns: budget,
      } as PublicExtractionRequest;
      for (const overrides of [
        { prompt: request.prompt.replace('/frozen.vars', '/different.vars') },
        { prompt: request.prompt.replace(UUIDS[0], UUIDS[1]) },
        { max_turns: budget === 7 ? 10 : 7 },
        { inherit_context: true },
        { thinking: 'high' },
      ]) {
        expect(extractionTranscriptFacts({
          entries: [launchEntry(UUIDS[0], 'memory-capture', 0, request), toolCall('not-exact', 'memory-capture', request, undefined, overrides), notification('not-exact', 'Completed')],
          requestId: UUIDS[0], job: 'memory-capture', now: NOW, successQualifies: () => true,
        })).toMatchObject({ launchCount: 1, attemptCount: 0, pendingLaunch: true, state: 'missing' });
      }
      expect(extractionTranscriptFacts({
        entries: [launchEntry(UUIDS[0], 'memory-capture', 0, request), toolCall('exact', 'memory-capture', request), notification('unrelated', 'Completed')],
        requestId: UUIDS[0], job: 'memory-capture', now: NOW, successQualifies: () => true,
      })).toMatchObject({ attemptCount: 1, state: 'running' });
    }
  });

  it('uses actual public attempts for reminders zero through five and then latches GIVEUP', () => {
    for (let attemptCount = 0; attemptCount < 6; attemptCount += 1) {
      expect(extractionDue({ launchCount: attemptCount, attemptCount, pendingLaunch: false, giveup: false, state: 'failed' })).toEqual({
        kind: 'launch',
        reminder: attemptCount,
      });
    }
    expect(extractionDue({ launchCount: 6, attemptCount: 6, pendingLaunch: false, giveup: false, state: 'failed' })).toEqual({ kind: 'giveup' });
    expect(extractionDue({ launchCount: 6, attemptCount: 6, pendingLaunch: false, giveup: true, state: 'failed' })).toEqual({ kind: 'none' });
    expect(extractionDue({ launchCount: 1, attemptCount: 1, pendingLaunch: false, giveup: false, state: 'running' })).toEqual({ kind: 'none' });
    expect(extractionDue({ launchCount: 1, attemptCount: 0, pendingLaunch: true, giveup: false, state: 'missing' })).toEqual({ kind: 'none' });
  });

  it('parses session JSONL without losing custom messages or valid entries around malformed lines', () => {
    const entries = parseSessionEntries(`${JSON.stringify(userMessage('before'))}\nnot-json\n${JSON.stringify(notification('tool-1'))}\n`);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry: any) => entry.type)).toEqual(['message', 'custom_message']);
  });
});

describe('REQ-MEM-001/REQ-MEM-002: root-owned memory delivery lifecycle', () => {
  it('prefers USER_TIMEZONE over TZ when both are present', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-01T12:00:00Z'));
    const priorTz = process.env.TZ;
    process.env.USER_TIMEZONE = 'America/New_York';
    process.env.TZ = 'UTC';
    try {
      const harness = makeHarness();
      await harness.emit('session_start');
      mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
      writeFileSync(memoryCounterPath(harness), '0', 'utf8');
      for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);

      expect(readJson(activeExecutionPath(harness, 'memory-capture')).captureTimestamp).toMatch(/-0400$/);
    } finally {
      vi.useRealTimers();
      if (priorTz === undefined) delete process.env.TZ;
      else process.env.TZ = priorTz;
    }
  });

  it('creates work on the twentieth real prompt and emits a model follow-up without private spawn', async () => {
    const harness = makeHarness();
    let privateSpawnCalls = 0;
    (globalThis as Record<symbol, unknown>)[Symbol.for('@gotgenes/pi-subagents:service')] = {
      spawn: () => { privateSpawnCalls += 1; throw new Error('private spawn forbidden'); },
    };
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');

    for (let ordinal = 1; ordinal <= 19; ordinal += 1) await appendPrompt(harness, ordinal);
    expect(existsSync(memoryPointerPath(harness))).toBe(false);

    await appendPrompt(harness, 20);
    expect(existsSync(memoryPointerPath(harness))).toBe(true);
    await harness.emit('agent_settled');

    const launch = latestLaunch(harness.pi, 'memory-capture');
    expect(harness.pi.operations.slice(-2)).toEqual([
      'activate:read,bash,subagent',
      'send:background-extraction-launch',
    ]);
    expect(launch.reminder).toBe(0);
    expect(launch.request).toMatchObject({
      subagent_type: 'memory-capture',
      run_in_background: true,
      inherit_context: false,
      thinking: 'medium',
      max_turns: 10,
    });
    expect(launch.request.prompt).toContain(`CODEFLARE_EXTRACTION_REQUEST=${launch.requestId}`);
    const executionPath = memoryExecutionPath(harness, launch.requestId);
    expect(launch.request.prompt).toContain(`VARS_FILE=${executionPath}`);
    expect(readJson(executionPath).requestId).toBe(launch.requestId);
    expect(privateSpawnCalls).toBe(0);
    expect(harness.pi.sent.at(-1)?.options).toEqual({ deliverAs: 'followUp', triggerTurn: true });
  });

  it('migrates an active legacy temp snapshot to the shared path before delivery', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);

    const requestId = String(readJson(memoryPointerPath(harness)).requestId);
    const sharedPath = memoryExecutionPath(harness, requestId);
    const legacyPath = legacyMemoryExecutionPath(harness, requestId);
    if (existsSync(sharedPath)) renameSync(sharedPath, legacyPath);

    const reloadedPi = new FakePi(harness.sessionFile);
    registerMemoryVault(reloadedPi, {
      paths: harness.paths,
      now: () => NOW,
      randomUUID: () => UUIDS[1],
    });
    await reloadedPi.emit('agent_settled', {}, harness.ctx);

    const launch = latestLaunch(reloadedPi, 'memory-capture');
    expect(launch.request.prompt).toContain(`VARS_FILE=${sharedPath}`);
    expect(readJson(sharedPath).requestId).toBe(requestId);
    expect(existsSync(legacyPath)).toBe(false);
  });

  it('REQ-MEM-049 AC1: memory and trim proceed independently when joint Vault delivery fails', async () => {
    const h = makeHarness();
    await h.emit('session_start');
    writeFileSync(join(h.paths.vaultRoot, 'Notes/first.md'), 'pending');
    for (let n = 1; n <= 20; n++) appendEntry(h.sessionFile, userMessage(`prompt ${n}`));
    makeTrimEligible(h);
    await h.emit('before_agent_start', { prompt: 'prompt 20' });
    const send = h.pi.sendMessage.bind(h.pi);
    let rejected: unknown;
    h.pi.sendMessage = (message, options) => {
      if (message.details?.items?.some(item => item.jobType === 'vault-extract')) {
        rejected = modelVisibleLaunchItems({ message }).map(item => item.jobType);
        throw Error('combined delivery unavailable');
      }
      send(message, options);
    };
    await h.emit('agent_settled');
    expect(rejected).toEqual(['memory-capture', 'vault-extract', 'transcript-trim']);
    expect(deliveredItems(h).map(item => item.jobType)).toEqual(['memory-capture', 'transcript-trim']);
    h.pi.sendMessage = send;
    await h.emit('agent_settled');
    expect(deliveredItems(h).map(item => item.jobType)).toEqual(['memory-capture', 'transcript-trim', 'vault-extract']);
    expect(latestLaunch(h.pi, 'vault-extract').reminder).toBe(0);
  });

  it('REQ-MEM-049 AC1: memory and trim proceed while an unresolved Vault send defers delivery', async () => {
    const h = makeHarness();
    await h.emit('session_start');
    writeFileSync(join(h.paths.vaultRoot, 'Notes/first.md'), 'pending');
    for (let n = 1; n <= 20; n++) appendEntry(h.sessionFile, userMessage(`prompt ${n}`));
    makeTrimEligible(h);
    await h.emit('before_agent_start', { prompt: 'prompt 20' });
    const execution = activeExecutionPath(h, 'vault-extract');
    const frozen = readFileSync(execution);
    // The first send is prepared but not yet confirmed in the owner's history.
    writeFileSync(`${execution}.attempt.pending`, '0');
    await h.emit('agent_settled');
    expect(deliveredItems(h).map(item => item.jobType)).toEqual(['memory-capture', 'transcript-trim']);
    expect(readFileSync(activeExecutionPath(h, 'vault-extract'))).toEqual(frozen);
    expect(readFileSync(`${execution}.attempt.pending`, 'utf8')).toBe('0');
  });

  it('REQ-MEM-015 AC4: exposes identical extraction items to the model and durable metadata', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'visible.md'), 'visible\n', 'utf8');

    await harness.emit('agent_settled');
    const sent = latestLaunchMessage(harness.pi, 'memory-capture');
    expect(sent.message.details?.items?.map((item) => item.jobType))
      .toEqual(['memory-capture']);
    const visibleItems = modelVisibleLaunchItems(sent);
    expect(visibleItems).toEqual(sent.message.details?.items);
    const memoryItem = visibleItems.find((item) => item.jobType === 'memory-capture');
    if (!memoryItem) throw new Error('missing model-visible memory request');
    expect((memoryItem.request as PublicExtractionRequest).prompt).toMatch(/\nPROMPT_FILE=/);
    expect(markdownHeadings(sent.message.content)).toEqual(['## Extraction jobs ready']);
    expect(extractionJobLines(sent.message.content)).toEqual([
      '- `memory-capture` · delivery 1/6',
    ]);
    expect(sent.message.content).toContain('<extraction-items-json>\n[\n  {');
  });

  it('captures only prompts after the root-owned successful counter', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '20', 'utf8');
    for (let ordinal = 1; ordinal <= 39; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`real prompt ${ordinal}`));
    }

    await appendPrompt(harness, 40);
    const execution = readJson(activeExecutionPath(harness, 'memory-capture'));
    expect(execution.promptCount).toBe(40);
    expect(execution.transcript).not.toContain('real prompt 20\n');
    expect(execution.transcript).toContain('real prompt 21');
    expect(execution.transcript).toContain('real prompt 40');
  });

  it('excludes synthetic task, Agent, prompt-file, and extraction directive entries from the cadence', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 19; ordinal += 1) await appendPrompt(harness, ordinal);
    for (const content of [
      '<task-notification>done</task-notification>',
      'Agent({ subagent_type: "memory-capture" })',
      'PROMPT_FILE=/tmp/prompt',
      '[codeflare-extraction] launch',
    ]) appendEntry(harness.sessionFile, userMessage(content));

    await appendPrompt(harness, 20);
    const execution = readJson(activeExecutionPath(harness, 'memory-capture'));
    expect(execution.promptCount).toBe(20);
  });

  it('REQ-MEM-015 AC5: keeps an emitted request pending until an exact public call', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);

    for (let settlement = 0; settlement < 7; settlement += 1) await harness.emit('agent_settled');
    expect(harness.pi.sent.filter((sent) => sent.message.customType === 'background-extraction-launch')).toHaveLength(1);
    expect(latestLaunch(harness.pi, 'memory-capture').reminder).toBe(0);

    const reloadedPi = new FakePi(harness.sessionFile);
    registerMemoryVault(reloadedPi, {
      paths: harness.paths,
      now: () => NOW,
      randomUUID: () => UUIDS[1],
    });
    await reloadedPi.emit('agent_settled', {}, harness.ctx);
    expect(reloadedPi.sent).toHaveLength(0);
  });

  it('REQ-MEM-015 AC6: advances one delivery attempt after each failed exact call', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);

    await failExactAttempts(harness, 'memory-capture');
    const launchMessages = harness.pi.sent
      .filter((sent) => sent.message.customType === 'background-extraction-launch');
    expect(launchMessages.flatMap((sent) => sent.message.details?.items ?? []).map((item) => item.reminder))
      .toEqual([0, 1, 2, 3, 4, 5]);
    for (const sent of launchMessages) {
      expect(sent.message.display).toBe(false);
      expect(sent.options).toEqual({ deliverAs: 'followUp', triggerTurn: true });
      expect(modelVisibleLaunchItems(sent)).toEqual(sent.message.details?.items);
    }
    expect(harness.pi.sent.filter((sent) => sent.message.customType === 'background-extraction-giveup')).toHaveLength(1);
  });

  it('REQ-MEM-015 AC7: three consecutive stalls emit one visible terminal notice', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal++) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    for (let i = 0; i < 3; i++) {
      const launch = latestLaunch(harness.pi, 'memory-capture');
      expect(launch.reminder).toBe(i);
      const id = nextId('stalled');
      const status = 'Error: Watchdog timeout: first tool';
      appendEntry(harness.sessionFile, toolCall(id, 'memory-capture', launch.request), notification(id, status), notification(id, status));
      await harness.emit('agent_settled');
    }
    await harness.emit('agent_settled');
    expect(latestLaunch(harness.pi, 'memory-capture').reminder).toBe(2);
    const notices = harness.pi.sent.filter(sent => sent.message.customType === 'background-extraction-giveup');
    expect(notices).toHaveLength(1);
    expect(notices[0]?.message.display).toBe(true);
    expect(notices[0]?.message.content).toMatch(/memory-capture.*3 consecutive watchdog timeouts[\s\S]*20 later real user prompts/);
  });

  it('REQ-MEM-015 AC7: identifies the failed job and next automatic opportunity', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);

    await failExactAttempts(harness, 'memory-capture');
    const giveups = harness.pi.sent.filter((sent) => sent.message.customType === 'background-extraction-giveup');
    expect(giveups).toHaveLength(1);
    expect(giveups[0]?.message.display).toBe(true);
    expect(giveups[0]?.options).toEqual({ deliverAs: 'followUp', triggerTurn: false });
    expect(markdownHeadings(giveups[0]?.message.content)).toEqual(['## Extraction delivery stopped']);
    expect(extractionJobLines(giveups[0]?.message.content)).toEqual([
      expect.stringMatching(/^- `memory-capture` · request `[^`]+` · 6\/6 failed calls$/),
      expect.stringMatching(/^- `memory-capture`: a new request may re-arm after 20 later real user prompts$/),
    ]);
    expect(giveups[0]?.message.content).toMatch(/\*\*Next automatic opportunity\*\*[\s\S]+20 later real user prompts/);
  });

  it('requires a nonempty regular note but no graph chunk for exact capture success', async () => {
    for (const status of ['Done', 'Wrapped up (after turn-budget warning)']) {
      const harness = makeHarness();
      await harness.emit('session_start');
      mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
      writeFileSync(memoryCounterPath(harness), '0', 'utf8');
      for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
      await harness.emit('agent_settled');
      const launch = latestLaunch(harness.pi, 'memory-capture');
      appendEntry(harness.sessionFile, toolCall('memory-call', 'memory-capture', launch.request), notification('memory-call', status));

      await harness.emit('agent_settled');
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
      expect(latestLaunch(harness.pi, 'memory-capture').reminder).toBe(1);

      const execution = readJson(activeExecutionPath(harness, 'memory-capture'));
      const target = join(harness.paths.vaultRoot, 'Raw', 'Sessions', execution.captureFilename);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(harness.sessionFile, target);
      await harness.emit('agent_settled');
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
      expect(existsSync(memoryPointerPath(harness))).toBe(true);

      rmSync(target);
      writeFileSync(target, '# capture\n', 'utf8');
      await harness.emit('agent_settled');

      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
      expect(existsSync(memoryPointerPath(harness))).toBe(false);
      expect(existsSync(vaultChunkPath(harness, execution.requestId))).toBe(false);
      expect(existsSync(memoryExecutionPath(harness, launch.requestId))).toBe(false);
    }
  });

  it('REQ-MEM-020 / REQ-MEM-021: published artifacts after a legacy abort wait for an exact completed retry', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    const executionPath = activeExecutionPath(harness, 'memory-capture');
    const executionBytes = readFileSync(executionPath);
    const execution = readJson(executionPath);
    const legacy = {
      ...buildPublicExtractionRequest({
        job: 'memory-capture', requestId: execution.requestId,
        promptFile: harness.paths.memoryPromptFile, varsFile: executionPath,
      }),
      max_turns: 7,
    } as PublicExtractionRequest;
    // The persisted public launch predates the budget upgrade; its worker published before aborting.
    appendEntry(harness.sessionFile,
      launchEntry(execution.requestId, 'memory-capture', 0, legacy),
      toolCall('legacy-published-abort', 'memory-capture', legacy),
      notification('legacy-published-abort', 'Aborted'),
    );
    const target = writeCaptureNote(harness, execution);
    const noteBytes = readFileSync(target);
    const pointerBytes = readFileSync(memoryPointerPath(harness));

    await harness.emit('agent_settled');
    const retry = latestLaunch(harness.pi, 'memory-capture');
    expect(retry).toMatchObject({ requestId: execution.requestId, reminder: 1, request: { max_turns: 10 } });
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    expect(readFileSync(memoryPointerPath(harness))).toEqual(pointerBytes);
    expect(readFileSync(executionPath)).toEqual(executionBytes);
    expect(launchedMemoryRequest(harness)).toEqual(execution);
    expect(readFileSync(target)).toEqual(noteBytes);

    appendEntry(harness.sessionFile,
      toolCall('recovered-retry', 'memory-capture', retry.request),
      notification('some-other-worker', 'Completed'),
    );
    await harness.emit('agent_settled');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    expect(readFileSync(executionPath)).toEqual(executionBytes);
    expect(readFileSync(target)).toEqual(noteBytes);

    appendEntry(harness.sessionFile, notification('recovered-retry', 'Completed'));
    await harness.emit('agent_settled');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
    expect(existsSync(memoryPointerPath(harness))).toBe(false);
    expect(existsSync(executionPath)).toBe(false);
    expect(existsSync(vaultChunkPath(harness, execution.requestId))).toBe(false);
    expect(readFileSync(target, 'utf8')).toContain('# Captured conversation');
  });

  it('REQ-MEM-016 / REQ-MEM-021: an in-flight legacy seven-turn terminal success still commits after upgrade', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    const executionPath = activeExecutionPath(harness, 'memory-capture');
    const execution = readJson(executionPath);
    const legacy = {
      ...buildPublicExtractionRequest({
        job: 'memory-capture', requestId: execution.requestId,
        promptFile: harness.paths.memoryPromptFile, varsFile: executionPath,
      }),
      max_turns: 7,
    } as PublicExtractionRequest;
    appendEntry(harness.sessionFile,
      launchEntry(execution.requestId, 'memory-capture', 0, legacy),
      toolCall('legacy-completed', 'memory-capture', legacy),
      notification('legacy-completed', 'Completed'),
    );
    const target = writeCaptureNote(harness, execution);
    await harness.emit('agent_settled');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
    expect(existsSync(memoryPointerPath(harness))).toBe(false);
    expect(existsSync(executionPath)).toBe(false);
    expect(readFileSync(target, 'utf8')).toContain('# Captured conversation');
    expect(harness.pi.sent.filter((sent) => sent.message.customType === 'background-extraction-launch')).toHaveLength(0);
  });

  it('captures only the uncaptured tail and hash-checks Vault on the first resumed prompt', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Raw', 'Sessions', 'prior-session.md');
    writeFileSync(note, [
      '---',
      `session_id: ${harness.sessionId}`,
      'captured_prompt_count: 20',
      '---',
      '# Prior capture',
    ].join('\n'), 'utf8');
    for (let ordinal = 1; ordinal <= 60; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`resumed prompt ${ordinal}`));
    }
    const changed = join(harness.paths.vaultRoot, 'Notes', 'resumed-change.md');
    writeFileSync(changed, 'changed while session slept\n', 'utf8');

    await appendPrompt(harness, 61);

    const memory = readJson(activeExecutionPath(harness, 'memory-capture'));
    expect(memory.promptCount).toBe(61);
    expect(memory.transcript).not.toContain('resumed prompt 20\n');
    expect(memory.transcript).toContain('resumed prompt 21');
    expect(memory.transcript).toContain('real prompt 61');
    expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([changed, note]);
  });

  it('REQ-MEM-025: rebases a legacy 1013 counter onto three retained prompts', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const historicalNote = writeHistoricalCapture(harness);

    await startRebasedCapture(harness);

    const request = launchedMemoryRequest(harness);
    expect(request.promptCount).toBe(3);
    expect(request.transcript).toContain('retained conversation 1');
    expect(request.transcript).toContain('retained conversation 3');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('1013');
    expect(readFileSync(historicalNote, 'utf8')).toContain('# Historical conversation must remain available');
    expect(readFileSync(harness.sessionFile, 'utf8')).toContain('retained conversation 1');
  });

  it('REQ-MEM-015 AC1: an empty durable transcript never captures volatile agent_end history', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeHistoricalCapture(harness);
    await harness.emit('agent_end', { messages: Array.from({ length: 21 }, (_, index) =>
      ({ role: 'user', content: `volatile private conversation ${index}` })) });
    await harness.emit('before_agent_start', { prompt: 'only current durable prompt' });
    await harness.emit('agent_settled');
    expect(harness.pi.sent.filter(item => item.message.customType === 'background-extraction-launch')).toEqual([]);
    expect(existsSync(join(harness.paths.memoryCounterDir, `${harness.sessionId}.vars`))).toBe(false);
    expect(JSON.stringify(harness.pi.sent)).not.toContain('volatile private conversation');
  });

  it('REQ-MEM-025: resumes retained history when only a durable 1013 capture count survives', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const historicalNote = writeHistoricalCapture(harness);
    for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`restored conversation ${ordinal}`));
    }

    await harness.emit('before_agent_start', { prompt: 'restored conversation 3' });
    await harness.emit('agent_settled');

    const request = launchedMemoryRequest(harness);
    expect(request.promptCount).toBe(3);
    expect(request.transcript).toContain('restored conversation 1');
    expect(request.transcript).toContain('restored conversation 3');
    expect(existsSync(memoryCounterPath(harness))).toBe(false);
    expect(readFileSync(historicalNote, 'utf8')).toContain('# Historical conversation must remain available');
  });

  it('REQ-MEM-026: restores successful rebased progress ahead of an older larger count after restart', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const historicalNote = writeHistoricalCapture(harness);
    await startRebasedCapture(harness);
    const capturedNote = await completeMemoryCapture(harness);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('3');

    // Lose all ephemeral cursor state, but keep the transcript and both durable notes.
    rmSync(harness.paths.memoryCounterDir, { recursive: true, force: true });
    rmSync(harness.paths.cacheDir, { recursive: true, force: true });
    const reloadedPi = new FakePi(harness.sessionFile);
    registerMemoryVault(reloadedPi, {
      paths: harness.paths,
      now: () => NOW,
      randomUUID: () => UUIDS[3],
    });
    await reloadedPi.emit('session_start', {}, harness.ctx);
    appendEntry(harness.sessionFile, userMessage('later uncaptured conversation'));
    await reloadedPi.emit('before_agent_start', { prompt: 'later uncaptured conversation' }, harness.ctx);
    await reloadedPi.emit('agent_settled', {}, harness.ctx);

    const resumed = launchedMemoryRequest(harness, reloadedPi);
    expect(resumed.promptCount).toBe(4);
    expect(resumed.transcript).toContain('later uncaptured conversation');
    expect(resumed.transcript).not.toContain('retained conversation');
    expect(readFileSync(capturedNote, 'utf8')).toContain('retained conversation 1');
    expect(readFileSync(historicalNote, 'utf8')).toContain('# Historical conversation must remain available');
  });

  it.each([20, 21, 40])('REQ-MEM-025: captures rewritten content with %i prompts under the same session ID', async (rewrittenCount) => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(harness.paths.memoryCounterDir, { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    const capturedNote = await completeMemoryCapture(harness);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');

    // Simulate an external transcript rewrite, not a new session.
    writeFileSync(harness.sessionFile, `${JSON.stringify({ type: 'session', id: harness.sessionId, cwd: harness.root })}\n`, 'utf8');
    for (let ordinal = 1; ordinal <= rewrittenCount; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`rewritten conversation ${ordinal}`));
    }
    await harness.emit('before_agent_start', { prompt: `rewritten conversation ${rewrittenCount}` });
    await harness.emit('agent_settled');

    const rewritten = launchedMemoryRequest(harness);
    expect(rewritten.promptCount).toBe(rewrittenCount);
    expect(rewritten.transcript).toContain('rewritten conversation 1\n');
    expect(rewritten.transcript).toContain(`rewritten conversation ${rewrittenCount}`);
    expect(rewritten.transcript).not.toContain('real prompt');
    expect(readFileSync(capturedNote, 'utf8')).toContain('real prompt 1');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
  });

  it('REQ-MEM-026: keeps the twenty-prompt cadence for an unchanged captured prefix after rebasing', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    await startRebasedCapture(harness);
    await completeMemoryCapture(harness);
    const deliveredBeforeAppend = harness.pi.sent.length;

    for (let ordinal = 4; ordinal <= 22; ordinal += 1) {
      await appendPrompt(harness, ordinal);
      await harness.emit('agent_settled');
    }
    expect(harness.pi.sent.slice(deliveredBeforeAppend).filter((sent) =>
      sent.message.details?.items?.some((item) => item.jobType === 'memory-capture'))).toEqual([]);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('3');

    await appendPrompt(harness, 23);
    await harness.emit('agent_settled');
    const next = launchedMemoryRequest(harness);
    expect(next.promptCount).toBe(23);
    expect(next.transcript).toContain('real prompt 4');
    expect(next.transcript).toContain('real prompt 23');
    expect(next.transcript).not.toContain('retained conversation');
  });

  it.each(['unstarted', 'running', 'unrelated-success', 'failed', 'missing-note', 'empty-note'])(
    'REQ-MEM-026: does not commit rebased progress for a %s request',
    async (outcome) => {
      const harness = makeHarness();
      await harness.emit('session_start');
      await startRebasedCapture(harness);
      const launch = latestLaunch(harness.pi, 'memory-capture');
      const request = launchedMemoryRequest(harness);
      if (outcome !== 'unstarted') {
        appendEntry(harness.sessionFile, toolCall('rebased-call', 'memory-capture', launch.request));
      }
      if (outcome !== 'missing-note') writeCaptureNote(harness, request);
      if (outcome === 'empty-note') writeFileSync(join(harness.paths.vaultRoot, 'Raw', 'Sessions', request.captureFilename), '');
      if (outcome === 'unrelated-success') appendEntry(harness.sessionFile, notification('another-call'));
      if (outcome === 'failed') appendEntry(harness.sessionFile, notification('rebased-call', 'Error'));
      if (outcome === 'missing-note' || outcome === 'empty-note') {
        appendEntry(harness.sessionFile, notification('rebased-call'));
      }

      await harness.emit('agent_settled');

      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('1013');
      expect(latestLaunch(harness.pi, 'memory-capture').requestId).toBe(launch.requestId);
      expect(launchedMemoryRequest(harness).transcript).toContain('retained conversation 1');
      if (outcome === 'failed' || outcome === 'missing-note' || outcome === 'empty-note') {
        expect(latestLaunch(harness.pi, 'memory-capture').reminder).toBe(1);
      } else {
        expect(latestLaunch(harness.pi, 'memory-capture').reminder).toBe(0);
      }
    },
  );

  it('REQ-MEM-025: keeps an exact in-flight rebased request frozen when the transcript changes again', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    await startRebasedCapture(harness);
    const launch = latestLaunch(harness.pi, 'memory-capture');
    const originalTranscript = launchedMemoryRequest(harness).transcript;
    appendEntry(harness.sessionFile, toolCall('running-rebased-call', 'memory-capture', launch.request));
    const entries = parseSessionEntries(readFileSync(harness.sessionFile, 'utf8'));
    // Preserve launch/call correlation while replacing the user history externally.
    writeFileSync(harness.sessionFile, `${entries.filter((entry: any) =>
      entry.type !== 'message' || entry.message?.role !== 'user').map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
    appendEntry(harness.sessionFile, userMessage('replacement while capture is running'));

    await harness.emit('before_agent_start', { prompt: 'replacement while capture is running' });
    await harness.emit('agent_settled');

    expect(latestLaunch(harness.pi, 'memory-capture').requestId).toBe(launch.requestId);
    expect(launchedMemoryRequest(harness).transcript).toBe(originalTranscript);
    expect(launchedMemoryRequest(harness).transcript).not.toContain('replacement while capture is running');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('1013');
  });

  it('REQ-MEM-025: replaces exhausted work from an earlier transcript epoch', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(harness.paths.memoryCounterDir, { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await failExactAttempts(harness, 'memory-capture');
    const exhausted = latestLaunch(harness.pi, 'memory-capture');
    const entries = parseSessionEntries(readFileSync(harness.sessionFile, 'utf8'));
    writeFileSync(harness.sessionFile, `${entries.filter((entry: any) =>
      entry.type !== 'message' || entry.message?.role !== 'user').map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
    for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`retained after exhaustion ${ordinal}`));
    }

    await harness.emit('before_agent_start', { prompt: 'retained after exhaustion 3' });
    await harness.emit('agent_settled');

    expect(latestLaunch(harness.pi, 'memory-capture').requestId).not.toBe(exhausted.requestId);
    expect(launchedMemoryRequest(harness).transcript).toContain('retained after exhaustion 1');
    expect(launchedMemoryRequest(harness).transcript).not.toContain('real prompt');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
  });

  it('REQ-MEM-002 AC5: re-arms only after twenty later real prompts', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    mkdirSync(dirname(memoryCounterPath(harness)), { recursive: true });
    writeFileSync(memoryCounterPath(harness), '0', 'utf8');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await failExactAttempts(harness, 'memory-capture');
    const extractionFollowUp = latestLaunchMessage(harness.pi, 'memory-capture').message.content;
    const oldPointer = readJson(memoryPointerPath(harness));
    const oldExecution = activeExecutionPath(harness, 'memory-capture');

    for (let ordinal = 21; ordinal <= 39; ordinal += 1) await appendPrompt(harness, ordinal);
    expect(readJson(memoryPointerPath(harness)).requestId).toBe(oldPointer.requestId);
    await harness.emit('before_agent_start', { prompt: extractionFollowUp });
    expect(readJson(memoryPointerPath(harness)).requestId).toBe(oldPointer.requestId);
    await appendPrompt(harness, 40);

    const replacement = readJson(memoryPointerPath(harness));
    expect(replacement.requestId).not.toBe(oldPointer.requestId);
    expect(activeExecutionPath(harness, 'memory-capture')).not.toBe(oldExecution);
    expect(existsSync(oldExecution)).toBe(false);

    appendEntry(harness.sessionFile, notification('late-old-call'));
    await harness.emit('agent_settled');
    expect(readJson(memoryPointerPath(harness)).requestId).toBe(replacement.requestId);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
  });
});

describe('Pi memory-owned extraction cadence', () => {
  it('REQ-VAULT-031 AC2: shared memory cadence checks companions while capture remains pending', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(memoryCounterPath(harness), '0');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    const frozen = launchedMemoryRequest(harness);
    const before = deliveredItems(harness).length;
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'pending-change.md'), 'changed\n');
    makeTrimEligible(harness);
    for (let ordinal = 21; ordinal <= 40; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`real prompt ${ordinal}`));
    }
    for (let repeat = 0; repeat < 2; repeat += 1) {
      await harness.emit('before_agent_start', { prompt: 'real prompt 40' });
      await harness.emit('agent_settled');
    }
    expect(deliveredItems(harness).slice(before).map(item => item.jobType)).toEqual(['vault-extract', 'transcript-trim']);
    expect(launchedMemoryRequest(harness)).toEqual(frozen);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    await harness.emit('session_shutdown');
  });

  it.each([3, 20])('REQ-MEM-025 AC3: re-arms all three jobs when exhausted history is replaced with %i prompts', async retainedCount => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(memoryCounterPath(harness), '0');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await failExactAttempts(harness, 'memory-capture');
    const exhausted = latestLaunch(harness.pi, 'memory-capture');
    const before = deliveredItems(harness).length;
    const entries = parseSessionEntries(readFileSync(harness.sessionFile, 'utf8'));
    writeFileSync(harness.sessionFile, `${entries.filter((entry: any) =>
      entry.type !== 'message' || entry.message?.role !== 'user').map((entry) => JSON.stringify(entry)).join('\n')}\n`);
    for (let ordinal = 1; ordinal <= retainedCount; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`replacement history ${ordinal}`));
    }
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'replacement.md'), 'changed\n');
    makeTrimEligible(harness);
    await harness.emit('before_agent_start', { prompt: `replacement history ${retainedCount}` });
    await harness.emit('agent_settled');
    const batch = deliveredItems(harness).slice(before);
    expect(batch.map((item) => item.jobType)).toEqual(['memory-capture', 'vault-extract', 'transcript-trim']);
    expect(latestLaunch(harness.pi, 'memory-capture').requestId).not.toBe(exhausted.requestId);
    expect(launchedMemoryRequest(harness).promptCount).toBe(retainedCount);
    expect(launchedMemoryRequest(harness).transcript).toContain('replacement history 1');
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).slice(before)).toEqual(batch);
    await harness.emit('session_shutdown');
  });

  it('REQ-MEM-002 AC4: baselines the first prompt and batches size-eligible trim with capture after twenty new prompts', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'changed.md'), 'changed\n');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    expect(deliveredItems(harness)).toEqual([]);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('1');

    makeTrimEligible(harness);
    await appendPrompt(harness, 21);
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).map((item) => item.jobType))
      .toEqual(['memory-capture', 'vault-extract', 'transcript-trim']);
    expect(harness.pi.sent.filter(sent => sent.message.customType === 'background-extraction-launch')
      .map(sent => modelVisibleLaunchItems(sent).map(item => item.jobType)))
      .toEqual([['memory-capture', 'vault-extract', 'transcript-trim']]);
    expect(launchedMemoryRequest(harness).promptCount).toBe(21);
    expect(launchedMemoryRequest(harness).transcript).not.toContain('real prompt 1\n');
    await harness.emit('session_shutdown');
  });

  it.each(['shortened', 'rewritten'])(
    'REQ-MEM-025 AC3: arms all three jobs for %s history despite a legacy Vault count of 741',
    async (history) => {
      const harness = makeHarness();
      await harness.emit('session_start');
      let priorCapture: string | undefined;
      if (history === 'rewritten') {
        writeFileSync(memoryCounterPath(harness), '0');
        for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
        await harness.emit('agent_settled');
        priorCapture = await completeMemoryCapture(harness);
      } else {
        writeFileSync(memoryCounterPath(harness), '1013');
      }
      const before = deliveredItems(harness).length;
      writeFileSync(vaultCheckCounterPath(harness), '741');
      writeFileSync(harness.sessionFile, `${JSON.stringify({ type: 'session', version: 3, id: harness.sessionId })}\n`);
      const count = history === 'shortened' ? 3 : 20;
      for (let ordinal = 1; ordinal <= count; ordinal += 1) {
        appendEntry(harness.sessionFile, userMessage(`retained history ${ordinal}`));
      }
      const changed = join(harness.paths.vaultRoot, 'Notes', 'after-rewrite.md');
      writeFileSync(changed, 'changed\n');
      makeTrimEligible(harness);
      await harness.emit('before_agent_start', { prompt: `retained history ${count}` });
      await harness.emit('agent_settled');
      const batch = deliveredItems(harness).slice(before);
      expect(batch.map((item) => item.jobType)).toEqual(['memory-capture', 'vault-extract', 'transcript-trim']);
      expect(launchedMemoryRequest(harness)).toMatchObject({ promptCount: count });
      expect(launchedMemoryRequest(harness).transcript).toContain('retained history 1');
      expect(launchedMemoryRequest(harness).transcript).not.toContain('real prompt');
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual(priorCapture ? [changed, priorCapture] : [changed]);
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe(history === 'shortened' ? '1013' : '20');
      expect(readFileSync(vaultCheckCounterPath(harness), 'utf8')).toBe('741');
      await harness.emit('agent_settled');
      await harness.emit('before_agent_start', { prompt: `retained history ${count}` });
      await harness.emit('agent_settled');
      expect(deliveredItems(harness).slice(before)).toEqual(batch);
      await harness.emit('session_shutdown');
    },
  );

  it('REQ-VAULT-031 AC2: uses twenty prompts from memory success rather than an absolute bucket', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    await startRebasedCapture(harness);
    await completeMemoryCapture(harness);
    const before = deliveredItems(harness).length;
    writeFileSync(vaultCheckCounterPath(harness), '741');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'next-batch.md');
    writeFileSync(changed, 'changed\n');
    for (let ordinal = 4; ordinal <= 22; ordinal += 1) await appendPrompt(harness, ordinal);
    for (const content of ['<task-notification>done</task-notification>', 'PROMPT_FILE=/tmp/fixture']) {
      appendEntry(harness.sessionFile, userMessage(content), notification('unrelated-worker'));
      await harness.emit('before_agent_start', { prompt: content });
    }
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).slice(before)).toEqual([]);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('3');

    makeTrimEligible(harness);
    await appendPrompt(harness, 23);
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).slice(before).map((item) => item.jobType))
      .toEqual(['memory-capture', 'vault-extract', 'transcript-trim']);
    expect(launchedMemoryRequest(harness).promptCount).toBe(23);
    expect(launchedMemoryRequest(harness).transcript).toContain('real prompt 4');
    expect(launchedMemoryRequest(harness).transcript).not.toContain('retained conversation');
    const trim = latestLaunch(harness.pi, 'transcript-trim');
    const varsFile = trim.request.prompt.match(/^VARS_FILE=(.+)$/m)![1];
    expect(readJson(varsFile)).toMatchObject({ targetBytes: 20_000_000, candidateBudget: 25_000_000 });
    await harness.emit('session_shutdown');
  });

  it('REQ-MEM-002 AC5 / REQ-MEM-028 AC1: size triggers trim during retries; only Vault waits for twenty prompts after GIVEUP', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(memoryCounterPath(harness), '0');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'retry-batch.md');
    writeFileSync(changed, 'first\n');
    for (let ordinal = 1; ordinal <= 20; ordinal += 1) await appendPrompt(harness, ordinal);
    await harness.emit('agent_settled');
    await completeVaultCapture(harness);
    // The size crossing is independent of the memory retry budget. Vault edits
    // still wait for the next eligible memory window.
    makeTrimEligible(harness);
    writeFileSync(changed, 'second\n');
    const beforeFailure = deliveredItems(harness).length;
    await failExactAttempts(harness, 'memory-capture');
    expect(deliveredItems(harness).slice(beforeFailure).filter((item) => item.jobType !== 'memory-capture'))
      .toEqual([expect.objectContaining({ jobType: 'transcript-trim', reminder: 0 })]);
    const exhausted = latestLaunch(harness.pi, 'memory-capture');
    const before = deliveredItems(harness).length;
    for (let ordinal = 21; ordinal <= 39; ordinal += 1) {
      appendEntry(harness.sessionFile, userMessage(`real prompt ${ordinal}`));
    }
    await harness.emit('before_agent_start', { prompt: 'real prompt 39' });
    for (let repeat = 0; repeat < 2; repeat += 1) {
      appendEntry(harness.sessionFile, notification('synthetic'), userMessage('<task-notification>done</task-notification>'));
      await harness.emit('before_agent_start', { prompt: '<task-notification>done</task-notification>' });
      await harness.emit('agent_settled');
    }
    expect(deliveredItems(harness).slice(before)).toEqual([]);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    await appendPrompt(harness, 40);
    await harness.emit('agent_settled');
    const batch = deliveredItems(harness).slice(before);
    expect(batch.map((item) => item.jobType)).toEqual(['memory-capture', 'vault-extract']);
    expect(latestLaunch(harness.pi, 'memory-capture').requestId).not.toBe(exhausted.requestId);
    expect(launchedMemoryRequest(harness).promptCount).toBe(40);
    await completeVaultCapture(harness);
    writeFileSync(changed, 'third\n');
    await harness.emit('before_agent_start', { prompt: 'real prompt 40' });
    await harness.emit('agent_settled');
    expect(deliveredItems(harness).slice(before)).toEqual(batch);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('0');
    await harness.emit('session_shutdown');
  });
});

describe('REQ-VAULT-027: transactional Pi Vault extraction delivery / REQ-VAULT-028 (vault-edit isolation after launch)', () => {
  it('hash-checks after twenty new memory prompts and launches only when Vault content changed', async () => {
    const unchanged = makeHarness();
    await unchanged.emit('session_start');
    await triggerVaultCheck(unchanged);
    await unchanged.emit('agent_settled');
    expect(unchanged.pi.sent.some((sent) => sent.message.details?.items?.some((item) => item.jobType === 'vault-extract'))).toBe(false);

    const changed = makeHarness();
    await changed.emit('session_start');
    const path = join(changed.paths.vaultRoot, 'Notes', 'prompt-20.md');
    writeFileSync(path, 'changed\n', 'utf8');
    await triggerVaultCheck(changed);
    await changed.emit('agent_settled');
    expect(readJson(activeExecutionPath(changed, 'vault-extract')).changedFiles).toEqual([path]);
    expect(latestLaunch(changed.pi, 'vault-extract').reminder).toBe(0);
  });

  it.each([false, true])('REQ-VAULT-026 AC5: retries a failed scan without blocking memory even when warning fails=%s', async (warningFails) => {
    const harness = makeHarness();
    Object.assign(harness.ctx, { ui: { notify() { if (warningFails) throw new Error('warning unavailable'); } } });
    await harness.emit('session_start');
    const committedBefore = readFileSync(harness.paths.vaultManifestFile);
    const first = join(harness.paths.vaultRoot, 'Notes', 'readable.md');
    const unreadable = join(harness.paths.vaultRoot, 'Notes', 'unreadable.md');
    writeFileSync(first, 'readable change\n');
    writeFileSync(unreadable, 'temporarily unreadable change\n');
    readFailure.path = unreadable;
    try {
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
      expect(existsSync(vaultPointerPath(harness))).toBe(false);
      expect(deliveredItems(harness).map(item => item.jobType)).toEqual(['memory-capture']);
      expect(launchedMemoryRequest(harness)).toMatchObject({ promptCount: 20 });
      expect(launchedMemoryRequest(harness).transcript).toContain('real prompt 20');
    } finally {
      readFailure.path = '';
    }

    // No new user prompt and no new 20-prompt window: the failed scan is retryable.
    await harness.emit('agent_settled');
    const execution = readJson(activeExecutionPath(harness, 'vault-extract'));
    expect(execution.changedFiles).toEqual([first, unreadable]);
    expect(latestLaunch(harness.pi, 'vault-extract')).toMatchObject({ requestId: execution.requestId, reminder: 0 });
    expect(deliveredItems(harness).map(item => item.jobType)).toEqual(['memory-capture', 'vault-extract']);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
    await completeMemoryCapture(harness);
    expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
  });

  it('REQ-VAULT-026 AC5: a failed prelaunch refresh preserves the pending request and stage while memory completes', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const first = join(harness.paths.vaultRoot, 'Notes', 'first.md');
    const second = join(harness.paths.vaultRoot, 'Notes', 'second.md');
    writeFileSync(first, 'first version\n');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const requestId = readJson(executionPath).requestId;
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${requestId}.pending.json`);
    const pointerBefore = readFileSync(vaultPointerPath(harness));
    const requestBefore = readFileSync(executionPath);
    const stagedBefore = readFileSync(stage);
    const committedBefore = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(first, 'edited before launch\n');
    writeFileSync(second, 'new file before launch\n');
    readFailure.path = second;
    let capture: string;
    try {
      await appendPrompt(harness, 21);
      capture = await completeMemoryCapture(harness);
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
      expect(existsSync(memoryPointerPath(harness))).toBe(false);
      expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
      expect(readFileSync(executionPath)).toEqual(requestBefore);
      expect(readFileSync(stage)).toEqual(stagedBefore);
      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
    } finally {
      readFailure.path = '';
    }

    await harness.emit('agent_settled');
    expect(readJson(executionPath)).toMatchObject({ requestId, changedFiles: [first, second, capture] });
    const refreshed = readJson(stage).files;
    expect(refreshed['Notes/first.md']).toBe(createHash('sha256').update('edited before launch\n').digest('hex'));
    expect(refreshed['Notes/second.md']).toBe(createHash('sha256').update('new file before launch\n').digest('hex'));
    expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
  });

  it('REQ-VAULT-026 AC5: failed replacement scanning retains a stale foreign request until a complete retry', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'foreign.md');
    writeFileSync(changed, 'existing change\n');
    await triggerVaultCheck(harness);
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const stale = readJson(executionPath);
    writeFileSync(executionPath, JSON.stringify({ ...stale, ownerSessionId: 'foreign-session', createdAt: 0 }));
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${stale.requestId}.pending.json`);
    const pointerBefore = readFileSync(vaultPointerPath(harness));
    const requestBefore = readFileSync(executionPath);
    const stagedBefore = readFileSync(stage);
    const committedBefore = readFileSync(harness.paths.vaultManifestFile);
    readFailure.path = changed;
    try {
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
      expect(readFileSync(executionPath)).toEqual(requestBefore);
      expect(readFileSync(stage)).toEqual(stagedBefore);
      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
      expect(launchedMemoryRequest(harness).promptCount).toBe(20);
    } finally {
      readFailure.path = '';
    }

    await harness.emit('agent_settled');
    const replacement = readJson(activeExecutionPath(harness, 'vault-extract'));
    expect(replacement).toMatchObject({ changedFiles: [changed], ownerSessionId: harness.sessionId, createdAt: NOW });
    expect(replacement.requestId).not.toBe(stale.requestId);
    expect(latestLaunch(harness.pi, 'vault-extract').requestId).toBe(replacement.requestId);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
  });

  it('keeps a staged Vault request owned by the root session that detected it', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'owned.md'), 'changed\n', 'utf8');
    await triggerVaultCheck(harness);

    const secondSessionFile = join(harness.root, 'second-session.jsonl');
    writeFileSync(secondSessionFile, `${JSON.stringify({ type: 'session', id: 'session-2', cwd: harness.root })}\n`, 'utf8');
    const secondPi = new FakePi(secondSessionFile);
    const secondContext: TestContext = {
      cwd: harness.root,
      sessionManager: {
        getSessionFile: () => secondSessionFile,
        getSessionId: () => 'session-2',
        getHeader: () => ({ id: 'session-2' }),
      },
    };
    registerMemoryVault(secondPi, {
      paths: harness.paths,
      now: () => NOW,
      randomUUID: () => UUIDS[1],
    });

    await secondPi.emit('agent_settled', {}, secondContext);
    expect(secondPi.sent).toHaveLength(0);

    await harness.emit('agent_settled');
    expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(0);
  });

  it('replaces a stale Vault request owned by another root session', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'stale-owner.md'), 'changed\n', 'utf8');
    await triggerVaultCheck(harness);
    const stale = readJson(activeExecutionPath(harness, 'vault-extract'));
    writeFileSync(activeExecutionPath(harness, 'vault-extract'), JSON.stringify({
      ...stale,
      ownerSessionId: 'foreign-session',
      createdAt: 0,
    }), 'utf8');

    await triggerVaultCheck(harness);

    const replacement = readJson(activeExecutionPath(harness, 'vault-extract'));
    expect(replacement.requestId).not.toBe(stale.requestId);
    expect(replacement.ownerSessionId).toBe('session-1');
    expect(replacement.createdAt).toBe(NOW);
  });

  it('REQ-VAULT-027 AC2: reconstructs Vault retry state from root JSONL after reload', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'retry.md'), 'retry\n', 'utf8');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    appendEntry(harness.sessionFile,
      toolCall('vault-failed-call', 'vault-extract', launch.request),
      notification('vault-failed-call', 'Error'),
    );

    const reloadedPi = new FakePi(harness.sessionFile);
    registerMemoryVault(reloadedPi, {
      paths: harness.paths,
      now: () => NOW,
      randomUUID: () => UUIDS[1],
    });
    await reloadedPi.emit('agent_settled', {}, harness.ctx);

    expect(latestLaunch(reloadedPi, 'vault-extract').reminder).toBe(1);
  });

  // REQ-VAULT-028: Vault edits remain isolated after extraction starts
  it('coalesces edits before launch and freezes the request after its first exact call', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const first = join(harness.paths.vaultRoot, 'Notes', 'first.md');
    writeFileSync(first, 'first\n', 'utf8');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');

    const pointer = readJson(vaultPointerPath(harness));
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const second = join(harness.paths.vaultRoot, 'Notes', 'second.md');
    writeFileSync(second, 'second\n', 'utf8');
    appendEntry(harness.sessionFile, userMessage('coalesce pending vault edits'));
    await harness.emit('before_agent_start', { prompt: 'coalesce pending vault edits' });

    const coalesced = readJson(executionPath);
    expect(readJson(vaultPointerPath(harness)).requestId).toBe(pointer.requestId);
    expect(coalesced.changedFiles).toEqual([first, second]);

    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    expect(launch.request).toMatchObject({
      subagent_type: 'vault-extract',
      run_in_background: true,
      inherit_context: false,
      thinking: 'medium',
      max_turns: 7,
    });
    appendEntry(harness.sessionFile, toolCall('vault-call', 'vault-extract', launch.request));
    const frozenBytes = readFileSync(executionPath, 'utf8');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'third.md'), 'third\n', 'utf8');
    appendEntry(harness.sessionFile, userMessage('do not mutate launched work'));
    await harness.emit('before_agent_start', { prompt: 'do not mutate launched work' });
    expect(readFileSync(executionPath, 'utf8')).toBe(frozenBytes);
  });

  it('keeps the committed manifest byte-identical on failure and emits the next reminder', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const committedBefore = readFileSync(harness.paths.vaultManifestFile, 'utf8');
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'failure.md'), 'changed\n', 'utf8');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    appendEntry(harness.sessionFile, toolCall('failed-vault', 'vault-extract', launch.request), notification('failed-vault', 'Failed'));

    await harness.emit('agent_settled');
    expect(readFileSync(harness.paths.vaultManifestFile, 'utf8')).toBe(committedBefore);
    expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(1);
    expect(existsSync(vaultPointerPath(harness))).toBe(true);
  });

  async function checkRecovery(mode: string) {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    const { vaultRoot, vaultPromptFile, vaultManifestFile, cacheDir } = h.paths;
    await h.emit('session_start');
    const policy = join(vaultRoot, 'policy.md');
    writeFileSync(join(vaultRoot, 'Notes/new.md'), 'new');
    writeFileSync(policy, mode === 'empty' ? '' : mode === 'invalid' ? Buffer.from([0xff])
      : mode === 'oversized' ? 'x'.repeat(8 * 1024 * 1024 + 1) : 'Review and release are listed separately.');
    const fallback = join(vaultRoot, 'fallback.md');
    const atLimit = mode === '64 paths' || mode === '64 verified';
    const useFallback = mode === 'fallback' || atLimit || mode === '65 paths';
    if (useFallback) {
      writeFileSync(policy, 'Review only.');
      writeFileSync(fallback, 'Both review and release are mentioned.');
    }
    // One rejected policy plus short, distinct extracted misses and one selectable fallback.
    // Keep the serialized preview well below the independent 16 KiB limit.
    const misses = Array.from({ length: mode === '65 paths' ? 63 : atLimit ? 62 : 0 }, (_, n) => {
      const path = join(vaultRoot, `${n}.md`);
      writeFileSync(path, 'Unrelated text.');
      return { id: `m${n}`, file_type: 'document', source_file: path };
    });
    const graph = join(vaultRoot, 'graphify-out/vault-graph.json');
    writeFileSync(graph, JSON.stringify({ nodes: [
      ...misses,
      ...(useFallback ? [{ id: 'fallback', file_type: 'document', source_file: fallback }] : []),
      { id: 'policy', file_type: 'document', source_file: policy },
      ...['review', 'release'].map(id => ({ id, file_type: 'concept', source_file: null })),
    ], links: [
      ...['review', 'release'].map(target => ({ source: 'policy', target, relation: 'references', confidence: 'EXTRACTED', source_file: policy })),
      ...misses.flatMap(doc => ['review', 'release'].map(target => ({ source: doc.id, target, relation: 'references', confidence: 'EXTRACTED', source_file: doc.source_file }))),
      ...(useFallback ? ['review', 'release'].map(target => ({ source: 'fallback', target, relation: 'references', confidence: 'INFERRED', source_file: fallback })) : []),
      ...Array.from({ length: mode === 'budget' ? 300 : 1 }, () => ({ source: 'review', target: 'release', relation: 'conceptually_related_to', confidence: 'INFERRED', source_file: null })),
    ] }));
    const original = readFileSync(graph), committed = readFileSync(vaultManifestFile);
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    const launch = latestLaunch(h.pi, 'vault-extract');
    const execution = activeExecutionPath(h, 'vault-extract');
    let output = '';
    const run = (args: string[], chunk = '') => runVaultEvidence(args, { vaultRoot, tempRoot: h.root, cacheDir,
      emit: (s: string) => { output += s; }, chunk: () => chunk });
    const start = () => run(['start', vaultPromptFile, execution, launch.requestId]);
    const overBudget = mode === 'budget' || mode === 'oversized' || mode === '65 paths';
    const unreadable = mode === 'empty' || mode === 'invalid';
    if (overBudget) expect(start).toThrow(/budget/);
    else if (unreadable) expect(start).toThrow(/unreadable/);
    else {
      start();
      const spool = /^VAULT SPOOL (.+)$/m.exec(output)![1];
      const receipt = /^VAULT EVIDENCE 1\/1 (\w+)$/m.exec(output)![1];
      if (useFallback) {
        const review = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(output)![1]);
        expect(review.questions.map((q: { sources: string[] }) => q.sources)).toEqual([[fallback]]);
        if (mode === '64 verified') {
          const chunk = JSON.parse(vaultChunk(launch.requestId, readJson(execution).changedFiles));
          chunk.recovery = { digest: review.digest, choices: [0] };
          run(['prepare', spool, receipt], JSON.stringify(chunk));
          expect(Object.keys(readJson(`${vaultChunkPath(h, launch.requestId)}.work`).recovery.revisions)).toEqual([fallback]);
          return;
        }
      }
      expect(() => run(['unsupported', spool, 'wrong'])).toThrow(/receipt/);
      run(['unsupported', spool, receipt]);
    }
    appendEntry(h.sessionFile, toolCall('review', 'vault-extract', launch.request), notification('review', 'Error'));
    await h.emit('agent_settled');
    writeFileSync(join(vaultRoot, 'Notes/unrelated.md'), 'unrelated');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    expect(deliveredItems(h).filter(i => i.jobType === 'vault-extract')).toHaveLength(1);
    const notices = h.pi.sent.filter(s => s.message.customType === 'background-extraction-blocked');
    expect(notices).toHaveLength(1);
    expect(notices[0].message.content).toMatch(overBudget ? /budget/ : unreadable ? /unreadable/ : /human review/i);
    expect(readFileSync(graph)).toEqual(original);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
    if (mode === '65 paths') {
      expect(output).toBe('');
      const marker = readJson(join(cacheDir, 'vault-extract.pi.blocked.json'));
      expect(marker.reason).toBe('budget');
      expect(marker.revisions).toEqual({});
      writeFileSync(policy, 'Each release requires review.');
      await triggerVaultCheck(h);
      await h.emit('agent_settled');
      expect(deliveredItems(h).filter(i => i.jobType === 'vault-extract')).toHaveLength(1);
    }
    if (mode === 'explicit' || mode === 'budget' || mode === '65 paths') run(['recheck']);
    else writeFileSync(policy, 'Each release requires review.');
    await h.emit('agent_settled');
    const fresh = latestLaunch(h.pi, 'vault-extract');
    expect(fresh.requestId).not.toBe(launch.requestId);
    if (mode === 'fallback') {
      await h.emit('agent_settled');
      expect(deliveredItems(h).filter(i => i.jobType === 'vault-extract')).toHaveLength(2);
    }
    expect(fresh.reminder).toBe(0);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
  }

  it.each(['empty', 'unsupported', 'explicit', 'budget', 'oversized', 'invalid', 'fallback', '64 paths', '65 paths'])('REQ-VAULT-040: suppress repeated recovery failures until relevant change: %s', checkRecovery);
  it('REQ-VAULT-042: exclude private witnesses from verified revisions at the 64-path limit', () => checkRecovery('64 verified'));

  it.each([undefined, 'context', 'unsupported'])('REQ-VAULT-040: apply upgrade retry policy to legacy pause: %s', async reason => {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    const { vaultRoot, cacheDir, vaultManifestFile } = h.paths;
    await h.emit('session_start');
    const graph = join(vaultRoot, 'graphify-out/vault-graph.json');
    writeFileSync(graph, JSON.stringify({ nodes: [], links: [] }));
    const stat = statSync(graph, { bigint: true });
    appendEntry(h.sessionFile, userMessage('resume indexing'));
    const note = join(vaultRoot, 'Notes/new.md');
    writeFileSync(note, 'pending');
    const committed = readFileSync(vaultManifestFile);
    writeFileSync(join(cacheDir, 'vault-extract.pi.blocked.json'), JSON.stringify({
      version: 1, requestId: UUIDS[3], reminder: 0, pending: false, reason, revisions: {}, counts: { node: 1 },
      revision: `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}`,
    }));
    if (reason === 'unsupported') {
      await h.emit('session_start');
      await triggerVaultCheck(h);
      await h.emit('agent_settled');
      expect(deliveredItems(h).filter(i => i.jobType === 'vault-extract')).toHaveLength(0);
      expect(readFileSync(vaultManifestFile)).toEqual(committed);
      return;
    }
    await h.emit('agent_settled');
    await h.emit('agent_settled');
    expect(deliveredItems(h).filter(i => i.jobType === 'vault-extract')).toHaveLength(1);
    expect(readJson(activeExecutionPath(h, 'vault-extract')).changedFiles).toEqual([note]);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
  });

  it('REQ-VAULT-040: block unresolved evidence once across reload and cadence, then recheck a changed graph', async () => {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    await h.emit('session_start');
    const { vaultRoot, vaultPromptFile, vaultManifestFile } = h.paths;
    const committed = readFileSync(vaultManifestFile);
    const graph = join(vaultRoot, 'graphify-out/vault-graph.json');
    const broken = JSON.stringify({ nodes: [{ id: 'ref', file_type: null, source_file: null }],
      links: [{ source: 'ref', target: 'ref', relation: 'references', source_file: '' }] });
    writeFileSync(graph, broken);
    const note = join(vaultRoot, 'Notes/first.md');
    writeFileSync(note, 'pending');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    const failAudit = async (owner: Harness) => {
      const launch = latestLaunch(owner.pi, 'vault-extract');
      const execution = activeExecutionPath(owner, 'vault-extract');
      expect(() => runVaultEvidence(['start', vaultPromptFile, execution, launch.requestId], {
        vaultRoot, tempRoot: h.root, emit: () => { throw Error('unexpected evidence'); }, chunk: () => '',
      })).toThrow(/Missing Vault evidence source/);
      const id = nextId('audit');
      appendEntry(h.sessionFile, toolCall(id, 'vault-extract', launch.request), notification(id, 'Done'));
      await owner.emit('agent_settled');
      expect(existsSync(vaultPointerPath(h))).toBe(false);
      expect(readFileSync(vaultManifestFile)).toEqual(committed);
    };
    await failAudit(h);
    const blocked = h.pi.sent.filter(s => s.message.customType === 'background-extraction-blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0].message.content).toMatch(/node=1.*edge=1.*--audit/s);
    expect(blocked[0].options?.triggerTurn).toBe(false);
    const capture = await completeMemoryCapture(h);
    expect(existsSync(capture)).toBe(true);
    const pi = new FakePi(h.sessionFile);
    let next = 2;
    registerMemoryVault(pi, { paths: h.paths, now: () => NOW, randomUUID: () => UUIDS[next++] });
    const again: Harness = { ...h, pi, emit: (event, payload) => pi.emit(event, payload, h.ctx) };
    await again.emit('session_start');
    await triggerVaultCheck(again);
    await again.emit('agent_settled');
    expect(deliveredItems(again).filter(i => i.jobType === 'vault-extract')).toHaveLength(0);
    expect(pi.sent.filter(s => s.message.customType === 'background-extraction-blocked')).toHaveLength(0);
    writeFileSync(graph, broken + ' ');
    await again.emit('agent_settled');
    await failAudit(again);
    writeFileSync(graph, JSON.stringify({ nodes: [], links: [] }));
    await again.emit('agent_settled');
    const fresh = latestLaunch(pi, 'vault-extract');
    expect(fresh.reminder).toBe(0);
    expect(readJson(activeExecutionPath(h, 'vault-extract')).changedFiles).toEqual([note, capture]);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
    await completeVaultCapture(again);
    expect(readVaultManifest(vaultManifestFile).files['Notes/first.md']).toBeTruthy();
  });

  it.each([0, 1])('REQ-VAULT-027: delayed history preserves both frozen inputs after committed delivery %i', async reminder => {
    const h = makeHarness();
    await h.emit('session_start');
    writeFileSync(join(h.paths.vaultRoot, 'Notes/first.md'), 'pending');
    await triggerVaultCheck(h);
    const delayed = readFileSync(h.sessionFile);
    await h.emit('agent_settled');
    if (reminder) {
      const first = latestLaunch(h.pi, 'vault-extract');
      appendEntry(h.sessionFile, toolCall('first', 'vault-extract', first.request), notification('first', 'Error'));
      await h.emit('agent_settled');
    }
    const sent = latestLaunch(h.pi, 'vault-extract');
    expect(sent.reminder).toBe(reminder);
    appendEntry(h.sessionFile, toolCall('running', 'vault-extract', sent.request));
    const complete = readFileSync(h.sessionFile);
    const execution = activeExecutionPath(h, 'vault-extract');
    const stage = join(h.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${sent.requestId}.pending.json`);
    const frozen = [readFileSync(execution), readFileSync(stage)];
    writeFileSync(join(h.paths.vaultRoot, 'Notes/later.md'), 'later');
    writeFileSync(h.sessionFile, delayed);
    const owner = new FakePi(h.sessionFile);
    registerMemoryVault(owner, { paths: h.paths, now: () => NOW, randomUUID: () => UUIDS[3] });
    await owner.emit('session_start', {}, h.ctx);
    for (const history of [delayed, complete]) {
      writeFileSync(h.sessionFile, history);
      await owner.emit('agent_settled', {}, h.ctx);
      expect([readFileSync(execution), readFileSync(stage)]).toEqual(frozen);
      expect(owner.sent.flatMap(s => s.message.details?.items ?? []).some(i => i.jobType === 'vault-extract')).toBe(false);
    }
    appendEntry(h.sessionFile, notification('running', 'Error'));
    await owner.emit('agent_settled', {}, h.ctx);
    expect(latestLaunch(owner, 'vault-extract')).toMatchObject({ requestId: sent.requestId, reminder: reminder + 1 });
  });

  it.each([0, 1])('REQ-VAULT-030: incomplete history cannot replay unresolved delivery %i or release takeover', async reminder => {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    await h.emit('session_start');
    writeFileSync(join(h.paths.vaultRoot, 'Notes/first.md'), 'pending');
    const committed = readFileSync(h.paths.vaultManifestFile);
    await triggerVaultCheck(h);
    const execution = activeExecutionPath(h, 'vault-extract');
    if (reminder) {
      await h.emit('agent_settled');
      const initial = latestLaunch(h.pi, 'vault-extract');
      appendEntry(h.sessionFile, toolCall('first', 'vault-extract', initial.request), notification('first', 'Error'));
    }
    const delayed = readFileSync(h.sessionFile);
    retirementFailure.replace = `${execution}.attempt`;
    try { await h.emit('agent_settled'); } finally { retirementFailure.replace = ''; }
    const sent = latestLaunch(h.pi, 'vault-extract');
    expect(sent.reminder).toBe(reminder);
    const complete = readFileSync(h.sessionFile);
    const stage = join(h.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${sent.requestId}.pending.json`);
    const frozen = [readFileSync(execution), readFileSync(stage)];
    writeFileSync(join(h.paths.vaultRoot, 'Notes/later.md'), 'later');
    writeFileSync(h.sessionFile, delayed);
    const owner = new FakePi(h.sessionFile);
    registerMemoryVault(owner, { paths: h.paths, now: () => NOW, randomUUID: () => UUIDS[3] });
    await owner.emit('session_start', {}, h.ctx);
    await owner.emit('agent_settled', {}, h.ctx);
    expect(owner.sent.flatMap(s => s.message.details?.items ?? []).filter(i => i.jobType === 'vault-extract')).toEqual([]);
    expect([readFileSync(execution), readFileSync(stage)]).toEqual(frozen);
    const peer = makeHarness();
    peer.ctx.sessionManager.getSessionId = () => 'peer';
    const other = new FakePi(peer.sessionFile);
    registerMemoryVault(other, { paths: h.paths, now: () => NOW + 3600000, randomUUID: () => UUIDS[4] });
    appendEntry(peer.sessionFile, userMessage('one'), userMessage('two'));
    await other.emit('agent_settled', {}, peer.ctx);
    expect(other.sent.flatMap(s => s.message.details?.items ?? []).map(i => i.jobType)).toEqual(['memory-capture']);
    expect([readFileSync(execution), readFileSync(stage)]).toEqual(frozen);
    writeFileSync(h.sessionFile, complete);
    appendEntry(h.sessionFile, toolCall('restored', 'vault-extract', sent.request), notification('restored', 'Error'));
    await owner.emit('agent_settled', {}, h.ctx);
    expect(latestLaunch(owner, 'vault-extract')).toMatchObject({ requestId: sent.requestId, reminder: reminder + 1 });
    expect(readFileSync(h.paths.vaultManifestFile)).toEqual(committed);
  });

  it.each(['unchanged', 'changed', 'undelivered', 'superseded', 'during-scan', 'settled-during-scan',
    'retry-failed-owner', 'retry-failed-peer', 'retry-failed-unlink-peer', 'retry-failed-unlink-owner',
    'retry-failed-rollback-owner', 'retired-first', 'rename-owner', 'rename-peer', 'rename-stale'])('REQ-VAULT-040: reconcile a failed audit across roots: %s', async mode => {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    await h.emit('session_start');
    const { vaultRoot, vaultPromptFile, vaultManifestFile } = h.paths;
    const committed = readFileSync(vaultManifestFile);
    const graph = join(vaultRoot, 'graphify-out/vault-graph.json');
    // An invalid source type still blocks; a witnessless legacy null is now retired.
    writeFileSync(graph, JSON.stringify({ nodes: [{ id: 'ref', file_type: null, source_file: 42 }], links: [] }));
    writeFileSync(join(vaultRoot, 'Notes/first.md'), 'pending');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    const launch = latestLaunch(h.pi, 'vault-extract');
    const execution = activeExecutionPath(h, 'vault-extract');
    const audit = () => runVaultEvidence(['start', vaultPromptFile, execution, launch.requestId], {
      vaultRoot, tempRoot: h.root, emit: () => {}, chunk: () => '',
    });
    appendEntry(h.sessionFile, toolCall('audit', 'vault-extract', launch.request));
    if (mode.startsWith('rename-')) {
      appendEntry(h.sessionFile, notification('audit', 'Error'));
      retirementFailure.replace = `${execution}.attempt`;
      try { await h.emit('agent_settled'); } finally { retirementFailure.replace = ''; }
      const retry = latestLaunch(h.pi, 'vault-extract');
      expect(retry).toMatchObject({ requestId: launch.requestId, reminder: 1 });
      appendEntry(h.sessionFile, toolCall('retry', 'vault-extract', retry.request));
      if (mode !== 'rename-stale') {
        expect(() => runVaultEvidence(['start', vaultPromptFile, execution, `${launch.requestId}.1`], {
          vaultRoot, tempRoot: h.root, emit: () => {}, chunk: () => '',
        })).toThrow(/Missing Vault evidence source/);
      }
    }
    if (mode === 'superseded') {
      appendEntry(h.sessionFile, notification('audit', 'Error'));
      await h.emit('agent_settled');
      expect(latestLaunch(h.pi, 'vault-extract').reminder).toBe(1);
    }
    if (mode.startsWith('retry-failed')) {
      appendEntry(h.sessionFile, notification('audit', 'Error'));
      const send = h.pi.sendMessage.bind(h.pi);
      let rejected: unknown;
      h.pi.sendMessage = message => {
        if (message.customType === 'background-extraction-launch') {
          rejected = modelVisibleLaunchItems({ message });
          throw Error('retry unavailable');
        }
      };
      if (mode.includes('unlink') || mode.includes('rollback')) retirementFailure.unlink = `${execution}.attempt.pending`;
      if (mode.includes('rollback')) retirementFailure.replace = `${execution}.attempt.rejected`;
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await h.emit('agent_settled');
        if (mode.includes('rollback')) {
          expect(warning.mock.calls.flat().join(' ')).toMatch(/Vault.*rejection/i);
          // Delivery works again, but neither rollback operation can succeed yet.
          h.pi.sendMessage = send;
          await h.emit('agent_settled');
          expect(deliveredItems(h).filter(item => item.jobType === 'vault-extract')).toEqual([launch]);
          expect(readFileSync(vaultManifestFile)).toEqual(committed);
        }
      } finally {
        retirementFailure.unlink = retirementFailure.replace = '';
        h.pi.sendMessage = send;
        warning.mockRestore();
      }
      expect(rejected).toMatchObject([{ jobType: 'vault-extract', requestId: launch.requestId, reminder: 1 }]);
      const facts = extractionTranscriptFacts({ entries: parseSessionEntries(readFileSync(h.sessionFile, 'utf8')),
        requestId: launch.requestId, job: 'vault-extract', now: NOW, successQualifies: () => false });
      expect(facts).toMatchObject({ launchCount: 1, pendingLaunch: false, attemptCount: 1 });
    }
    let settlement: Promise<void> | undefined;
    let failure = '';
    if (mode.endsWith('during-scan')) {
      scanRace.path = join(vaultRoot, 'Notes/first.md');
      scanRace.duringRead = () => {
        try { audit(); } catch (error) { failure = String(error); }
        if (mode === 'settled-during-scan') {
          appendEntry(h.sessionFile, notification('audit', 'Done'));
          settlement = h.emit('agent_settled');
        }
      };
    } else if (mode !== 'retired-first') {
      expect(audit).toThrow(/Missing Vault evidence source/);
    }
    if (mode === 'rename-owner') {
      appendEntry(h.sessionFile, notification('retry', 'Error'));
      await h.emit('agent_settled');
      expect(h.pi.sent.filter(s => s.message.customType === 'background-extraction-blocked')).toHaveLength(1);
    }
    if (mode.startsWith('retry-failed') && mode.endsWith('owner')) {
      await h.emit('agent_settled');
      expect(h.pi.sent.filter(s => s.message.customType === 'background-extraction-blocked')).toHaveLength(1);
    }
    if (mode === 'changed') writeFileSync(graph, JSON.stringify({ nodes: [], links: [] }));
    if (mode === 'undelivered') {
      appendEntry(h.sessionFile, notification('audit', 'Done'));
      h.pi.sendMessage = () => { throw Error('delivery unavailable'); };
      await h.emit('agent_settled');
    }
    const peer = makeHarness();
    peer.paths = h.paths;
    peer.sessionId = 'new-owner';
    peer.ctx.sessionManager.getSessionId = () => 'new-owner';
    peer.pi = new FakePi(peer.sessionFile);
    peer.emit = (event, payload) => peer.pi.emit(event, payload, peer.ctx);
    let next = 2;
    registerMemoryVault(peer.pi, { paths: h.paths, now: () => NOW + 3600000, randomUUID: () => UUIDS[next++] });
    await peer.emit('session_start');
    await triggerVaultCheck(peer);
    await peer.emit('agent_settled');
    await peer.emit('agent_settled');
    await settlement;
    if (mode.endsWith('during-scan')) expect(failure).toMatch(/Missing Vault evidence source/);
    if (mode === 'retired-first') expect(audit).toThrow(/ENOENT|retired|snapshot/i);
    const notices = [...h.pi.sent, ...peer.pi.sent].filter(s => s.message.customType === 'background-extraction-blocked');
    if (mode === 'rename-stale') {
      expect(notices).toHaveLength(0);
      expect(deliveredItems(peer).filter(i => i.jobType === 'vault-extract')).toHaveLength(0);
      appendEntry(h.sessionFile, notification('retry', 'Error'));
      const reloaded = new FakePi(h.sessionFile);
      registerMemoryVault(reloaded, { paths: h.paths, now: () => NOW, randomUUID: () => UUIDS[4] });
      await reloaded.emit('agent_settled', {}, h.ctx);
      expect(latestLaunch(reloaded, 'vault-extract')).toMatchObject({ requestId: launch.requestId, reminder: 2 });
      expect(readFileSync(vaultManifestFile)).toEqual(committed);
      return;
    }
    if (mode.startsWith('retry-failed')) expect(notices[0]?.message.details?.items).toMatchObject([{ reminder: 0 }]);
    if (mode.startsWith('rename-')) expect(notices[0]?.message.details?.items).toMatchObject([{ reminder: 1 }]);
    const blocked = !['changed', 'superseded', 'retired-first'].includes(mode);
    expect(notices).toHaveLength(blocked ? 1 : 0);
    if (blocked) expect(notices[0].message.content).toMatch(/node=1.*--audit/s);
    expect(deliveredItems(peer).filter(i => i.jobType === 'vault-extract')).toHaveLength(blocked ? 0 : 1);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
  });

  it('REQ-VAULT-040: operational audit failures retry and cannot permanently block the graph', async () => {
    const h = makeHarness();
    vi.stubEnv('TMPDIR', h.root);
    await h.emit('session_start');
    writeFileSync(join(h.paths.vaultRoot, 'graphify-out/vault-graph.json'), '{');
    const spoof = 'Missing Vault evidence source: node=12; edge=10 vault_graph_missing_sources';
    writeFileSync(join(h.paths.vaultRoot, 'Notes/first.md'), spoof);
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    const launch = latestLaunch(h.pi, 'vault-extract');
    expect(() => runVaultEvidence(['start', h.paths.vaultPromptFile, activeExecutionPath(h, 'vault-extract'), launch.requestId], {
      vaultRoot: h.paths.vaultRoot, tempRoot: h.root, emit: () => {}, chunk: () => '',
    })).toThrow(/malformed/);
    const result = notification('transient', 'Error');
    result.content = String(result.content).replace('</task-notification>', `<result>${spoof}</result></task-notification>`);
    appendEntry(h.sessionFile, toolCall('transient', 'vault-extract', launch.request), result);
    await h.emit('agent_settled');
    const retry = latestLaunch(h.pi, 'vault-extract');
    expect(retry.reminder).toBe(1);
    writeFileSync(join(h.paths.vaultRoot, 'graphify-out/vault-graph.json'), JSON.stringify({ nodes: [], links: [] }));
    let page = '';
    runVaultEvidence(['start', h.paths.vaultPromptFile, activeExecutionPath(h, 'vault-extract'), `${retry.requestId}.1`], {
      vaultRoot: h.paths.vaultRoot, tempRoot: h.root, emit: (text: string) => { page = text; }, chunk: () => '',
    });
    expect(page).toContain(spoof);
    appendEntry(h.sessionFile, toolCall('spoof', 'vault-extract', retry.request), notification('spoof', 'Error'));
    await h.emit('agent_settled');
    expect(latestLaunch(h.pi, 'vault-extract').reminder).toBe(2);
    expect(h.pi.sent.some(s => s.message.customType === 'background-extraction-blocked')).toBe(false);
  });

  it('REQ-VAULT-039: a large backlog drains automatically without promoting undelivered captures', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const { vaultRoot, vaultManifestFile } = harness.paths;
    const files = ['a.md', 'b.md', 'c.md'].map(name => join(vaultRoot, 'Notes', name));
    for (const file of files) writeFileSync(file, 'x'.repeat(130000));
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    for (const [index, file] of files.entries()) {
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([file]);
      await completeVaultCapture(harness);
      const saved = readVaultManifest(vaultManifestFile).files;
      expect(files.filter(path => saved[path.slice(vaultRoot.length + 1)])).toEqual(files.slice(0, index + 1));
    }
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
  });

  it('REQ-VAULT-039: fitting captures advance before oversized changes without acknowledging deferred hashes', async () => {
    const h = makeHarness();
    await h.emit('session_start');
    const { vaultRoot, vaultManifestFile } = h.paths;
    const large = join(vaultRoot, 'Notes/a.md');
    const capture = join(vaultRoot, 'Raw/Sessions/next.md');
    writeFileSync(large, 'x'.repeat(300000));
    writeFileSync(capture, 'small');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    expect(readJson(activeExecutionPath(h, 'vault-extract')).changedFiles).toEqual([capture]);
    await completeVaultCapture(h);
    const committed = readVaultManifest(vaultManifestFile).files;
    expect(committed['Raw/Sessions/next.md']).toBe(createHash('sha256').update('small').digest('hex'));
    expect(committed['Notes/a.md']).toBeUndefined();
    expect(readJson(activeExecutionPath(h, 'vault-extract')).changedFiles).toEqual([large]);
  });

  it('REQ-VAULT-032: a deletion alone requires a successful reconciliation receipt', async () => {
    const h = makeHarness();
    await h.emit('session_start');
    const note = join(h.paths.vaultRoot, 'removed.md');
    writeFileSync(note, 'initial');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    await completeVaultCapture(h);
    const before = readFileSync(h.paths.vaultManifestFile);
    rmSync(note);
    for (let i = 21; i <= 40; i++) await appendPrompt(h, i);
    await h.emit('agent_settled');
    const request = readJson(activeExecutionPath(h, 'vault-extract'));
    expect(request.changedFiles).toEqual([]);
    for (const reminder of [0, 1]) {
      const launch = latestLaunch(h.pi, 'vault-extract');
      expect(launch.reminder).toBe(reminder);
      if (reminder) writeFileSync(vaultChunkPath(h, `${request.requestId}.1`),
        JSON.stringify({ ...JSON.parse(vaultChunk(request.requestId, [])), reconcile: true }));
      const id = nextId('prune');
      appendEntry(h.sessionFile, toolCall(id, 'vault-extract', launch.request), notification(id));
      await h.emit('agent_settled');
      if (!reminder) expect(readFileSync(h.paths.vaultManifestFile)).toEqual(before);
    }
    expect(readVaultManifest(h.paths.vaultManifestFile).files['removed.md']).toBeUndefined();
    expect(existsSync(vaultPointerPath(h))).toBe(false);
  });

  it('REQ-VAULT-032: moving a committed capture into the archive requires a verified relocation receipt', async () => {
    const h = makeHarness();
    await h.emit('session_start');
    const name = '2026-01-01T00-00-00Z-first.md';
    const note = join(h.paths.vaultRoot, 'Raw/Sessions', name);
    writeFileSync(note, 'initial');
    await triggerVaultCheck(h);
    await h.emit('agent_settled');
    await completeVaultCapture(h);
    const committed = readFileSync(h.paths.vaultManifestFile);
    rmSync(note);
    writeFileSync(join(dirname(note), 'Archive.md'), 'machine archive');
    for (let i = 21; i <= 40; i++) await appendPrompt(h, i);
    await h.emit('agent_settled');
    const request = readJson(activeExecutionPath(h, 'vault-extract'));
    expect(request.changedFiles).toEqual([]);
    expect(request.archived).toEqual({ [name]: createHash('sha256').update('initial').digest('hex') });
    for (const [attempt, archived] of [undefined, { [name]: '0'.repeat(64) }, request.archived].entries()) {
      const launch = latestLaunch(h.pi, 'vault-extract');
      expect(launch.reminder).toBe(attempt);
      if (archived) writeFileSync(vaultChunkPath(h, `${request.requestId}.${attempt}`),
        JSON.stringify({ ...JSON.parse(vaultChunk(request.requestId, [])), archived }));
      const id = nextId('relocation');
      appendEntry(h.sessionFile, toolCall(id, 'vault-extract', launch.request), notification(id));
      await h.emit('agent_settled');
      if (attempt < 2) expect(readFileSync(h.paths.vaultManifestFile)).toEqual(committed);
    }
    expect(readVaultManifest(h.paths.vaultManifestFile).files[`Raw/Sessions/${name}`]).toBeUndefined();
    expect(existsSync(vaultPointerPath(h))).toBe(false);
  });

  it('REQ-VAULT-016 AC2: rejected Pi merge preserves graph and committed progress for retry', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const { vaultRoot, vaultManifestFile } = harness.paths;
    const graph = join(vaultRoot, 'graphify-out', 'vault-graph.json');
    const before = JSON.stringify({ directed: true, multigraph: false, nodes: [], links: [] });
    writeFileSync(graph, before);
    const committed = readFileSync(vaultManifestFile);
    const note = join(vaultRoot, 'Notes', 'changed.md');
    writeFileSync(note, 'new evidence');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    const receipt = vaultChunkPath(harness, launch.requestId);
    const stage = join(vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
    const frozen = readFileSync(stage);
    const exporter = substituteGraphEngine(harness.root);
    const good = readFileSync(exporter);
    writeFileSync(exporter, `import json
def to_json(g, c, path, **kwargs):
    g.data['nodes'][0]['source_file'] = 'Notes/wrong.md'
    open(path, 'w').write(json.dumps(g.data))
`);
    const writer = fileURLToPath(new URL('../../../preseed/agents/pi/scripts/merge-vault-graph.py', import.meta.url));
    async function deliver(id: string) {
      const request = latestLaunch(harness.pi, 'vault-extract').request;
      const attempt = request.prompt.match(/^VAULT_ATTEMPT_ID=(.+)$/m)?.[1];
      if (!attempt) throw new Error('Vault worker was not given an attempt ID');
      const target = vaultChunkPath(harness, attempt);
      const work = `${target}.work`;
      writeFileSync(work, vaultChunk(launch.requestId, [note]));
      const result = spawnSync('python3', ['-BS', writer, work, graph], {
        env: { ...process.env, PYTHONPATH: `${harness.root}:${join(harness.root, 'lib')}` }, encoding: 'utf8', timeout: 5000,
      });
      if (result.status === 0) renameSync(work, target);
      appendEntry(harness.sessionFile, toolCall(id, 'vault-extract', request),
        notification(id, result.status === 0 ? 'Done' : 'Failed'));
      await harness.emit('agent_settled');
      return result;
    }
    const rejected = await deliver('damaged');
    expect(rejected.status, rejected.stderr).toBe(1);
    expect(existsSync(receipt)).toBe(false);
    expect(readFileSync(graph, 'utf8')).toBe(before);
    expect(readFileSync(vaultManifestFile)).toEqual(committed);
    expect(latestLaunch(harness.pi, 'vault-extract')).toMatchObject({ requestId: launch.requestId, reminder: 1 });
    writeFileSync(exporter, good);
    const accepted = await deliver('retry');
    expect(accepted.status, accepted.stderr).toBe(0);
    expect(readFileSync(vaultManifestFile)).toEqual(frozen);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
  });

  it.each(['Stopped (user request)', 'Cancelled'])('REQ-VAULT-027: retires cancelled Vault work without retry or promotion: %s', async status => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'stop.md'), 'new');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    appendEntry(harness.sessionFile, toolCall('cancel', 'vault-extract', launch.request), notification('cancel', status));
    await harness.emit('agent_settled');
    await harness.emit('agent_settled');
    expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(0);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
  });

  it('REQ-VAULT-027 AC2: replay cannot consume a pending retry or prevent promotion after reload', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Notes', 'replay.md');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(note, 'new');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const first = latestLaunch(harness.pi, 'vault-extract');
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${first.requestId}.pending.json`);
    const frozen = readFileSync(stage);
    appendEntry(harness.sessionFile, toolCall('expired', 'vault-extract', first.request, '2026-07-14T09:00:00.000Z'), notification('expired', 'Timed out'));
    await harness.emit('agent_settled');
    const retry = latestLaunch(harness.pi, 'vault-extract');
    expect(retry.reminder).toBe(1);
    appendEntry(harness.sessionFile, toolCall('replayed', 'vault-extract', first.request), notification('replayed', 'Failed'));
    await harness.emit('agent_settled');
    expect(latestLaunch(harness.pi, 'vault-extract')).toEqual(retry);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);

    appendEntry(harness.sessionFile, toolCall('valid', 'vault-extract', retry.request), notification('valid'));
    writePostCommitChunk(harness, `${first.requestId}.1`, [note]);
    const reloaded = new FakePi(harness.sessionFile);
    registerMemoryVault(reloaded, { paths: harness.paths, now: () => NOW, randomUUID: () => UUIDS[3] });
    await reloaded.emit('agent_settled', {}, harness.ctx);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(frozen);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
  });

  it('REQ-VAULT-027 AC2: only a call after its Vault launch consumes the delivery', () => {
    const requestId = UUIDS[0];
    const request = buildPublicExtractionRequest({ job: 'vault-extract', requestId, promptFile: '/prompt', varsFile: '/vars' });
    const entries = [toolCall('early', 'vault-extract', request), notification('early'), launchEntry(requestId, 'vault-extract', 0, request)];
    const facts = extractionTranscriptFacts({ entries, requestId, job: 'vault-extract', now: NOW, successQualifies: () => true });
    expect(facts).toMatchObject({ attemptCount: 0, pendingLaunch: true, state: 'missing' });
  });

  it('REQ-VAULT-027: a late receipt cannot qualify a retry after reload', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Notes', 'late.md');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(note, 'new');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const first = latestLaunch(harness.pi, 'vault-extract');
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${first.requestId}.pending.json`);
    const frozen = readFileSync(stage);
    appendEntry(harness.sessionFile, toolCall('expired', 'vault-extract', first.request, '2026-07-14T09:00:00.000Z'), notification('expired', 'Timed out'));
    await harness.emit('agent_settled');
    const retry = latestLaunch(harness.pi, 'vault-extract');
    expect(retry).toMatchObject({ reminder: 1, requestId: first.requestId });
    appendEntry(harness.sessionFile, toolCall('no-receipt', 'vault-extract', retry.request));
    writePostCommitChunk(harness, first.requestId, [note]);
    appendEntry(harness.sessionFile, notification('expired'), notification('no-receipt'));
    const reloaded = new FakePi(harness.sessionFile);
    registerMemoryVault(reloaded, { paths: harness.paths, now: () => NOW, randomUUID: () => UUIDS[3] });
    await reloaded.emit('agent_settled', {}, harness.ctx);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
    expect(readFileSync(stage)).toEqual(frozen);
    const next = latestLaunch(reloaded, 'vault-extract');
    expect(next).toMatchObject({ reminder: 2, requestId: first.requestId });
    const attempt = next.request.prompt.match(/^VAULT_ATTEMPT_ID=(.+)$/m)?.[1];
    expect(attempt).toBe(`${first.requestId}.2`);
    writePostCommitChunk(harness, attempt!, [note]);
    appendEntry(harness.sessionFile, toolCall('valid', 'vault-extract', next.request), notification('valid'));
    await reloaded.emit('agent_settled', {}, harness.ctx);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(frozen);
    expect(existsSync(vaultChunkPath(harness, first.requestId))).toBe(false);
    expect(existsSync(vaultChunkPath(harness, attempt!))).toBe(false);
  });

  it('REQ-VAULT-027: a legacy retry cannot authenticate a shared receipt', () => {
    const requestId = UUIDS[0];
    const request = buildPublicExtractionRequest({ job: 'vault-extract', requestId, promptFile: '/prompt', varsFile: '/vars' });
    const legacy = { ...request, prompt: request.prompt.replace(/^VAULT_ATTEMPT_ID=.*\n/m, '') };
    const entries = [launchEntry(requestId, 'vault-extract', 0, legacy), toolCall('one', 'vault-extract', legacy), notification('one', 'Failed'),
      launchEntry(requestId, 'vault-extract', 1, legacy), toolCall('two', 'vault-extract', legacy), notification('two')];
    const facts = extractionTranscriptFacts({ entries, requestId, job: 'vault-extract', now: NOW, successQualifies: () => true });
    expect(extractionDue(facts)).toEqual({ kind: 'launch', reminder: 2 });
  });

  it('REQ-VAULT-027: a completed retry cannot promote a receipt from an aborted worker', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    const note = join(harness.paths.vaultRoot, 'Notes', 'interrupted.md');
    writeFileSync(note, 'new');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const first = latestLaunch(harness.pi, 'vault-extract');
    writePostCommitChunk(harness, first.requestId, [note]);
    appendEntry(harness.sessionFile, toolCall('limited', 'vault-extract', first.request),
      notification('limited', 'Aborted (turn limit reached, output may be incomplete)'));
    await harness.emit('agent_settled');
    const retry = latestLaunch(harness.pi, 'vault-extract');
    expect(retry.reminder).toBe(1);
    appendEntry(harness.sessionFile, toolCall('retry', 'vault-extract', retry.request), notification('retry', 'Done'));
    await harness.emit('agent_settled');
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
    expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(2);
  });

  it('REQ-VAULT-027: turn exhaustion cannot authenticate an in-flight retry receipt', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    const note = join(harness.paths.vaultRoot, 'Notes', 'retry.md');
    writeFileSync(note, 'new');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const first = latestLaunch(harness.pi, 'vault-extract');
    appendEntry(harness.sessionFile, toolCall('limited', 'vault-extract', first.request), notification('limited', 'Wrapped up (turn limit)'));
    await harness.emit('agent_settled');
    const retry = latestLaunch(harness.pi, 'vault-extract');
    expect(retry).toMatchObject({ reminder: 1, requestId: first.requestId, request: { max_turns: 7 } });
    appendEntry(harness.sessionFile, toolCall('retry', 'vault-extract', retry.request));
    writePostCommitChunk(harness, `${retry.requestId}.1`, [note]);
    await harness.emit('agent_settled');
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
    appendEntry(harness.sessionFile, notification('retry', 'Done'));
    await harness.emit('agent_settled');
    expect(readFileSync(harness.paths.vaultManifestFile)).not.toEqual(committed);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
  });

  function expectDelayedWorkerRejected(harness: Harness, execution: string, requestId: string, reminder: number) {
    const attempt = reminder === 0 ? requestId : `${requestId}.${reminder}`;
    const output: string[] = [];
    expect(() => runVaultEvidence(['start', harness.paths.vaultPromptFile, execution, attempt], {
      vaultRoot: harness.paths.vaultRoot, tempRoot: harness.root,
      emit: (page: string) => output.push(page), chunk: () => '',
    })).toThrow(/ENOENT|snapshot/i);
    expect(output).toEqual([]);
    expect(existsSync(vaultEvidenceSpoolRoot(harness.root, requestId, reminder))).toBe(false);
  }

  it('REQ-VAULT-038: sixth delivery timeout retires the snapshot without a wakeup', () => verifyRetirement(6, 'Timed out'));
  it('REQ-VAULT-038: third watchdog stall retires the snapshot without a wakeup', () => verifyRetirement(3, 'Error: Watchdog timeout: first tool'));

  async function verifyRetirement(limit: number, status: string) {
    const harness = makeHarness();
    vi.stubEnv('TMPDIR', harness.root);
    await harness.emit('session_start');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'private.md'), 'private'.repeat(9000));
    await triggerVaultCheck(harness);
    const execution = activeExecutionPath(harness, 'vault-extract');
    await harness.emit('agent_settled');
    const requestId = latestLaunch(harness.pi, 'vault-extract').requestId;
    const spool = vaultEvidenceSpoolRoot(harness.root, requestId, limit - 1);
    mkdirSync(spool, { recursive: true });
    writeFileSync(join(spool, 'unread'), 'private');
    const output: string[] = [];
    let rejection: unknown;
    sweep.path = spool;
    sweep.afterRemoval = () => {
      try {
        runVaultEvidence(['start', harness.paths.vaultPromptFile, execution, `${requestId}.${limit - 1}`], {
          vaultRoot: harness.paths.vaultRoot, tempRoot: harness.root,
          emit: (page: string) => output.push(page), chunk: () => '',
        });
      } catch (error) { rejection = error; }
    };
    for (let reminder = 0; reminder < limit; reminder++) {
      const launch = latestLaunch(harness.pi, 'vault-extract');
      expect(launch.reminder).toBe(reminder);
      appendEntry(harness.sessionFile, toolCall(`timeout-${reminder}`, 'vault-extract', launch.request, '2026-07-14T09:00:00.000Z'), notification(`timeout-${reminder}`, status));
      await harness.emit('agent_settled');
    }
    const last = latestLaunch(harness.pi, 'vault-extract');
    expect(last.reminder).toBe(limit - 1);
    const notices = harness.pi.sent.filter(sent => sent.message.customType === 'background-extraction-giveup');
    expect(notices).toMatchObject([{ message: { display: true, details: { items: [{ jobType: 'vault-extract', requestId: last.requestId }] } },
      options: { triggerTurn: false } }]);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
    expect(String(rejection)).toMatch(/ENOENT|snapshot/i);
    expect(output).toEqual([]);
    expect(existsSync(spool)).toBe(false);
    expectDelayedWorkerRejected(harness, execution, last.requestId, limit - 1);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);

    await harness.emit('agent_settled');
    expect(harness.pi.sent.filter(sent => sent.message.customType === 'background-extraction-giveup')).toHaveLength(1);
    expect(latestLaunch(harness.pi, 'vault-extract')).toEqual(last);
  }

  it('REQ-VAULT-038: failed revocation retains stopped work for cleanup without relaunch', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const committed = readFileSync(harness.paths.vaultManifestFile);
    writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'stopped.md'), 'uncommitted');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    const execution = activeExecutionPath(harness, 'vault-extract');
    retirementFailure.unlink = execution;
    retirementFailure.replace = execution;
    appendEntry(harness.sessionFile, toolCall('cancelled', 'vault-extract', launch.request), notification('cancelled', 'Cancelled'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await harness.emit('agent_settled');
      expect(readJson(vaultPointerPath(harness)).requestId).toBe(launch.requestId);
      expect(readJson(execution).requestId).toBe(launch.requestId);
      expect(warning.mock.calls.flat().join(' ')).toMatch(/Vault.*retir/i);
    } finally {
      warning.mockRestore();
      retirementFailure.unlink = '';
      retirementFailure.replace = '';
    }
    await harness.emit('agent_settled');
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
    expect(existsSync(execution)).toBe(false);
    expect(deliveredItems(harness).filter(item => item.jobType === 'vault-extract')).toHaveLength(1);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committed);
  });

  it('REQ-VAULT-038: failed unlink cannot authorize evidence after replacement', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Notes', 'private.md');
    writeFileSync(note, 'private'.repeat(9000));
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const old = latestLaunch(harness.pi, 'vault-extract');
    const execution = activeExecutionPath(harness, 'vault-extract');
    writeFileSync(join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${old.requestId}.pending.json`), 'corrupt');
    retirementFailure.unlink = execution;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await completeVaultCapture(harness);
      const replacement = latestLaunch(harness.pi, 'vault-extract');
      expect(replacement.requestId).not.toBe(old.requestId);
      expectDelayedWorkerRejected(harness, execution, old.requestId, 0);
      expect(readJson(activeExecutionPath(harness, 'vault-extract'))).toMatchObject({ requestId: replacement.requestId, changedFiles: [note] });
      await completeVaultCapture(harness);
      expect(readVaultManifest(harness.paths.vaultManifestFile).files['Notes/private.md']).toBeTypeOf('string');
      expect(existsSync(vaultPointerPath(harness))).toBe(false);
    } finally {
      warning.mockRestore();
    }
  });

  it('rediscovers exhausted Vault work only at the next eligible cadence', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'exhausted.md');
    writeFileSync(changed, 'changed\n', 'utf8');
    await triggerVaultCheck(harness);
    await failExactAttempts(harness, 'vault-extract');

    await appendPrompt(harness, 101);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);

    await triggerVaultCheck(harness);
    expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([changed]);
  });

  it('requires a post-commit chunk before native completion can promote the manifest', async () => {
    for (const status of ['Done', 'Wrapped up (after turn-budget warning)', 'Aborted (turn limit reached, output may be incomplete)']) {
      const harness = makeHarness();
      await harness.emit('session_start');
      const committedBefore = readFileSync(harness.paths.vaultManifestFile, 'utf8');
      writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'incomplete.md'), 'changed\n', 'utf8');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const launch = latestLaunch(harness.pi, 'vault-extract');
      appendEntry(
        harness.sessionFile,
        toolCall('incomplete-vault', 'vault-extract', launch.request),
        notification('incomplete-vault', status),
      );

      await harness.emit('agent_settled');
      expect(readFileSync(harness.paths.vaultManifestFile, 'utf8')).toBe(committedBefore);
      expect(existsSync(vaultPointerPath(harness))).toBe(true);
      expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(1);
    }
  });

  it('rejects an empty, malformed, or schema-invalid correlated chunk before manifest promotion', async () => {
    for (const status of ['Done', 'Wrapped up (after turn-budget warning)']) {
      for (const invalidChunk of [
        '',
        '{not-json',
        JSON.stringify({ nodes: [], edges: [] }),
        JSON.stringify({ nodes: [], edges: [], hyperedges: [], input_tokens: 0, output_tokens: 0 }),
      ]) {
        const harness = makeHarness();
        await harness.emit('session_start');
        const committedBefore = readFileSync(harness.paths.vaultManifestFile, 'utf8');
        writeFileSync(join(harness.paths.vaultRoot, 'Notes', 'invalid-chunk.md'), 'changed\n', 'utf8');
        await triggerVaultCheck(harness);
        await harness.emit('agent_settled');
        const launch = latestLaunch(harness.pi, 'vault-extract');
        appendEntry(harness.sessionFile, toolCall('invalid-chunk-vault', 'vault-extract', launch.request), notification('invalid-chunk-vault', status));
        writeFileSync(vaultChunkPath(harness, launch.requestId), invalidChunk, 'utf8');

        await harness.emit('agent_settled');
        expect(readFileSync(harness.paths.vaultManifestFile, 'utf8')).toBe(committedBefore);
        expect(existsSync(vaultPointerPath(harness))).toBe(true);
        expect(latestLaunch(harness.pi, 'vault-extract').reminder).toBe(1);
      }
    }
  });

  it.each(['partial-text', 'partial-second', 'unrelated', 'concept-only', 'duplicate-document'])(
    'REQ-VAULT-027 AC4: %s postcommit provenance cannot promote a multi-file Vault request',
    async (coverage) => {
      const harness = makeHarness();
      await harness.emit('session_start');
      const text = join(harness.paths.vaultRoot, 'Notes', 'required.md');
      const second = join(harness.paths.vaultRoot, 'Notes', 'other.md');
      writeFileSync(text, 'required text\n');
      writeFileSync(second, 'other note');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const launch = latestLaunch(harness.pi, 'vault-extract');
      const executionPath = activeExecutionPath(harness, 'vault-extract');
      const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
      const committedBefore = readFileSync(harness.paths.vaultManifestFile);
      const pointerBefore = readFileSync(vaultPointerPath(harness));
      const requestBefore = readFileSync(executionPath);
      const stagedBefore = readFileSync(stage);
      const sources = coverage === 'partial-text' ? [text]
        : coverage === 'partial-second' ? [second]
          : coverage === 'unrelated' ? [join(harness.paths.vaultRoot, 'Notes', 'unrelated.md')]
            : coverage === 'duplicate-document' ? [text, text] : [text, second];
      writePostCommitChunk(harness, launch.requestId, sources);
      if (coverage === 'concept-only') {
        const chunk = readJson(vaultChunkPath(harness, launch.requestId));
        chunk.nodes = chunk.nodes.map((node: Record<string, unknown>) => ({ ...node, file_type: 'concept' }));
        writeFileSync(vaultChunkPath(harness, launch.requestId), JSON.stringify(chunk));
      }
      const chunkBefore = readFileSync(vaultChunkPath(harness, launch.requestId));
      appendEntry(harness.sessionFile, toolCall('unproven-vault', 'vault-extract', launch.request), notification('unproven-vault'));

      await harness.emit('agent_settled');

      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
      expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
      expect(readFileSync(executionPath)).toEqual(requestBefore);
      expect(readFileSync(stage)).toEqual(stagedBefore);
      expect(readFileSync(vaultChunkPath(harness, launch.requestId))).toEqual(chunkBefore);
      expect(latestLaunch(harness.pi, 'vault-extract')).toMatchObject({ requestId: launch.requestId, reminder: 1 });
    },
  );

  it.each<[string, unknown]>([
    ['null entry', null],
    ['array entry', []],
    ['scalar entry', 'invalid'],
    ['missing id', { id: undefined }],
    ['blank id', { id: ' ' }],
    ['missing label', { label: undefined }],
    ['blank label', { label: ' ' }],
    ['missing members', { nodes: undefined }],
    ['non-array members', { nodes: 'document' }],
    ['empty members', { nodes: [] }],
    ['blank member', { nodes: [' '] }],
    ['non-string member', { nodes: [23] }],
    ['mixed invalid member', { nodes: ['document', null] }],
    ['missing relation', { relation: undefined }],
    ['unknown relation', { relation: 'invented_relation' }],
    ['missing confidence', { confidence: undefined }],
    ['unknown confidence', { confidence: 'CERTAIN' }],
    ['missing score', { confidence_score: undefined }],
    ['string score', { confidence_score: '1' }],
    ['null score', { confidence_score: null }],
    ['negative score', { confidence_score: -0.1 }],
    ['score above one', { confidence_score: 1.1 }],
    ['nonfinite score', { confidence_score: 'overflow-number' }],
    ['missing source', { source_file: undefined }],
    ['blank source', { source_file: ' ' }],
    ['non-string source', { source_file: 42 }],
  ])('REQ-VAULT-027 AC4: rejects a canonical chunk with a malformed hyperedge (%s)', async (_name, invalid) => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const text = join(harness.paths.vaultRoot, 'Notes', 'hyperedge.md');
    writeFileSync(text, 'document with a group\n');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
    const committedBefore = readFileSync(harness.paths.vaultManifestFile);
    const stagedBefore = readFileSync(stage);
    const pointerBefore = readFileSync(vaultPointerPath(harness));
    const requestBefore = readFileSync(executionPath);
    writePostCommitChunk(harness, launch.requestId, [text]);
    const chunk = readJson(vaultChunkPath(harness, launch.requestId));
    const valid = {
      id: 'group', label: 'Document group', nodes: [chunk.nodes[0].id],
      relation: 'form', confidence: 'EXTRACTED', confidence_score: 1, source_file: text,
    };
    chunk.hyperedges = [invalid && typeof invalid === 'object' && !Array.isArray(invalid)
      ? { ...valid, ...invalid } : invalid];
    // JSON can encode an exponent that overflows JS Number; the parser must not accept infinity.
    writeFileSync(vaultChunkPath(harness, launch.requestId), JSON.stringify(chunk).replace('"overflow-number"', '1e400'));
    appendEntry(harness.sessionFile, toolCall('invalid-hyperedge', 'vault-extract', launch.request), notification('invalid-hyperedge'));

    await harness.emit('agent_settled');

    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
    expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
    expect(readFileSync(executionPath)).toEqual(requestBefore);
    expect(readFileSync(stage)).toEqual(stagedBefore);
    expect(latestLaunch(harness.pi, 'vault-extract')).toMatchObject({ requestId: launch.requestId, reminder: 1 });
  });

  it.each<[string, string, number]>([
    ['form', 'EXTRACTED', 1],
    ['implement', 'INFERRED', 0.75],
    ['participate_in', 'INFERRED', 0],
  ])(
    'REQ-VAULT-027 AC4: accepts a canonical singleton hyperedge (%s, %s, score %s)',
    async (relation, confidence, score) => {
      const harness = makeHarness();
      await harness.emit('session_start');
      const text = join(harness.paths.vaultRoot, 'Notes', 'singleton.md');
      writeFileSync(text, 'one document is a valid group member\n');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const launch = latestLaunch(harness.pi, 'vault-extract');
      const executionPath = activeExecutionPath(harness, 'vault-extract');
      const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
      const stagedBefore = readFileSync(stage);
      writePostCommitChunk(harness, launch.requestId, [text]);
      const chunk = readJson(vaultChunkPath(harness, launch.requestId));
      chunk.hyperedges = [{
        id: 'singleton', label: 'Singleton group', nodes: [chunk.nodes[0].id],
        relation, confidence, confidence_score: score, source_file: text,
      }];
      writeFileSync(vaultChunkPath(harness, launch.requestId), JSON.stringify(chunk));
      appendEntry(harness.sessionFile, toolCall('singleton-hyperedge', 'vault-extract', launch.request), notification('singleton-hyperedge'));

      await harness.emit('agent_settled');

      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(stagedBefore);
      expect(existsSync(vaultPointerPath(harness))).toBe(false);
      expect(existsSync(executionPath)).toBe(false);
      expect(existsSync(stage)).toBe(false);
      expect(existsSync(vaultChunkPath(harness, launch.requestId))).toBe(false);
    },
  );

  it('REQ-VAULT-027 AC4: complete Markdown coverage excluding non-Markdown promotes exactly the frozen manifest', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const text = join(harness.paths.vaultRoot, 'Notes', 'complete.md');
    const binary = join(harness.paths.vaultRoot, 'Notes', 'complete.pdf');
    writeFileSync(text, 'complete text\n');
    writeFileSync(binary, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]));
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
    const stagedBefore = readFileSync(stage);
    expect(readJson(executionPath).changedFiles).toEqual([text]);
    writePostCommitChunk(harness, launch.requestId, [text]);
    appendEntry(harness.sessionFile, toolCall('complete-vault', 'vault-extract', launch.request), notification('complete-vault'));

    await harness.emit('agent_settled');

    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(stagedBefore);
    expect(readVaultManifest(harness.paths.vaultManifestFile).files).toMatchObject({
      'Notes/complete.md': createHash('sha256').update(readFileSync(text)).digest('hex'),

    });
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
    expect(existsSync(executionPath)).toBe(false);
    expect(existsSync(stage)).toBe(false);
    expect(existsSync(vaultChunkPath(harness, launch.requestId))).toBe(false);
    expect(existsSync(harness.paths.vaultMarkerFile)).toBe(true);
  });

  it('keeps an existing marker-less Vault full-delta eligible during Pi fallback initialization (REQ-VAULT-026 AC7)', async () => {
    const harness = makeHarness({ existingVault: true });
    const existing = join(harness.paths.vaultRoot, 'Notes', 'pre-marker.md');
    writeFileSync(existing, 'unextracted on an older release\n', 'utf8');

    await harness.emit('session_start');

    expect(readFileSync(harness.paths.vaultInitializationFile, 'utf8')).toBe('1\n');
    expect(existsSync(harness.paths.vaultManifestFile)).toBe(false);
  });

  it('treats a later missing or corrupt restored manifest as a full delta instead of rebaselining current Vault bytes', async () => {
    for (const restoredManifest of [undefined, '{corrupt']) {
      const harness = makeHarness();
      await harness.emit('session_start');
      expect(readFileSync(harness.paths.vaultInitializationFile, 'utf8')).toBe('1\n');
      if (restoredManifest === undefined) rmSync(harness.paths.vaultManifestFile, { force: true });
      else writeFileSync(harness.paths.vaultManifestFile, restoredManifest, 'utf8');
      const changed = join(harness.paths.vaultRoot, 'Notes', 'restored-unextracted.md');
      writeFileSync(changed, 'changed before restore completed\n', 'utf8');

      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([changed]);
      if (restoredManifest === undefined) {
        expect(existsSync(harness.paths.vaultManifestFile)).toBe(false);
      } else {
        expect(readFileSync(harness.paths.vaultManifestFile, 'utf8')).toBe(restoredManifest);
      }
    }
  });

  // REQ-VAULT-028: Vault edits remain isolated after extraction starts
  it('promotes matching staged bytes and defers during-run edits until the next Vault cadence', async () => {
    for (const status of ['Done', 'Wrapped up (after turn-budget warning)']) {
      const harness = makeHarness();
      await harness.emit('session_start');
      const first = join(harness.paths.vaultRoot, 'Notes', 'first.md');
      writeFileSync(first, 'first\n', 'utf8');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const firstPointer = readJson(vaultPointerPath(harness));
      const firstExecutionPath = activeExecutionPath(harness, 'vault-extract');
      const launch = latestLaunch(harness.pi, 'vault-extract');
      const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${firstPointer.requestId}.pending.json`);
      const stagedBefore = readFileSync(stage);
      appendEntry(harness.sessionFile, toolCall('successful-vault', 'vault-extract', launch.request));
      writePostCommitChunk(harness, firstPointer.requestId, readJson(firstExecutionPath).changedFiles);
      writeFileSync(first, 'edited while extraction ran\n', 'utf8');

      const duringRun = join(harness.paths.vaultRoot, 'Notes', 'during-run.md');
      writeFileSync(duringRun, 'later\n', 'utf8');
      appendEntry(harness.sessionFile, notification('successful-vault', status));
      await harness.emit('agent_settled');

      const committed = readVaultManifest(harness.paths.vaultManifestFile);
      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(stagedBefore);
      expect(committed.files['Notes/first.md']).toBe(createHash('sha256').update('first\n').digest('hex'));
      expect(committed.files['Notes/during-run.md']).toBeUndefined();
      expect(existsSync(harness.paths.vaultMarkerFile)).toBe(true);
      expect(existsSync(firstExecutionPath)).toBe(false);
      expect(existsSync(vaultChunkPath(harness, firstPointer.requestId))).toBe(false);

      expect(existsSync(vaultPointerPath(harness))).toBe(false);

      await triggerVaultCheck(harness);
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([duringRun, first]);
    }
  });

  it('REQ-VAULT-026 AC5: a failed recovery scan retains the completed request and corrupt stage without blocking memory', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'recovery.md');
    writeFileSync(changed, 'uncommitted recovery input\n');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const launch = latestLaunch(harness.pi, 'vault-extract');
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${launch.requestId}.pending.json`);
    writeFileSync(stage, 'corrupt stage');
    writePostCommitChunk(harness, launch.requestId, [changed]);
    const committedBefore = readFileSync(harness.paths.vaultManifestFile);
    const pointerBefore = readFileSync(vaultPointerPath(harness));
    const requestBefore = readFileSync(executionPath);
    const chunkBefore = readFileSync(vaultChunkPath(harness, launch.requestId));
    appendEntry(harness.sessionFile, toolCall('recover-vault', 'vault-extract', launch.request), notification('recover-vault'));
    readFailure.path = changed;
    let capture: string;
    try {
      capture = await completeMemoryCapture(harness);
      expect(readFileSync(memoryCounterPath(harness), 'utf8')).toBe('20');
      expect(existsSync(memoryPointerPath(harness))).toBe(false);
      expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
      expect(readFileSync(vaultPointerPath(harness))).toEqual(pointerBefore);
      expect(readFileSync(executionPath)).toEqual(requestBefore);
      expect(readFileSync(stage, 'utf8')).toBe('corrupt stage');
      expect(readFileSync(vaultChunkPath(harness, launch.requestId))).toEqual(chunkBefore);
    } finally {
      readFailure.path = '';
    }

    await harness.emit('agent_settled');
    const replacement = readJson(activeExecutionPath(harness, 'vault-extract'));
    expect(replacement.requestId).not.toBe(launch.requestId);
    expect(replacement.changedFiles).toEqual([changed, capture]);
    expect(latestLaunch(harness.pi, 'vault-extract').requestId).toBe(replacement.requestId);
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(committedBefore);
  });

  it('retires a completed Vault request and launches the next edit even when spool cleanup fails', async () => {
    const harness = makeHarness();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await harness.emit('session_start');
      const first = join(harness.paths.vaultRoot, 'Notes', 'first.md');
      writeFileSync(first, 'first\n', 'utf8');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const launch = latestLaunch(harness.pi, 'vault-extract');
      spoolFailure.path = vaultEvidenceSpoolRoot(tmpdir(), launch.requestId);
      writePostCommitChunk(harness, launch.requestId, [first]);
      appendEntry(harness.sessionFile, toolCall('completed-with-spool-error', 'vault-extract', launch.request), notification('completed-with-spool-error', 'Done'));
      await harness.emit('agent_settled');
      expect(existsSync(vaultPointerPath(harness))).toBe(false);
      expect(readVaultManifest(harness.paths.vaultManifestFile).files['Notes/first.md']).toBeTypeOf('string');
      expect(warning.mock.calls.flat().join(' ')).toContain('Could not remove temporary Vault extraction evidence');

      const next = join(harness.paths.vaultRoot, 'Notes', 'next.md');
      writeFileSync(next, 'next\n', 'utf8');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      expect(latestLaunch(harness.pi, 'vault-extract').requestId).not.toBe(launch.requestId);
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([next]);
    } finally {
      spoolFailure.path = '';
      warning.mockRestore();
    }
  });

  it('REQ-VAULT-027 AC6: a second root reading during retirement cannot cancel recovery', async () => {
    const harness = makeHarness();
    vi.stubEnv('TMPDIR', harness.root);
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Notes', 'recovery.md');
    writeFileSync(note, 'initial');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const original = latestLaunch(harness.pi, 'vault-extract');
    writeFileSync(join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${original.requestId}.pending.json`), 'corrupt');
    const added = join(harness.paths.vaultRoot, 'Notes', 'second.md');
    writeFileSync(added, 'during extraction');

    const reader = makeHarness();
    reader.ctx.sessionManager.getSessionId = () => 'reader';
    const other = new FakePi(reader.sessionFile);
    registerMemoryVault(other, { paths: harness.paths, now: () => NOW, randomUUID: () => UUIDS[4] });
    let read: Promise<void> | undefined;
    sweep.path = vaultEvidenceSpoolRoot(harness.root, original.requestId);
    sweep.afterRemoval = () => { read = other.emit('agent_settled', {}, reader.ctx); };
    await completeVaultCapture(harness);
    expect(read).toBeDefined();
    await read;
    expect(other.sent).toEqual([]);
    const next = latestLaunch(harness.pi, 'vault-extract');
    expect(next.requestId).not.toBe(original.requestId);
    expect(readJson(activeExecutionPath(harness, 'vault-extract'))).toMatchObject({
      requestId: next.requestId, changedFiles: [note, added], ownerSessionId: harness.sessionId,
    });
    await completeVaultCapture(harness);
    expect(Object.keys(readVaultManifest(harness.paths.vaultManifestFile).files)).toEqual(['Notes/recovery.md', 'Notes/second.md']);
  });

  it.each(['retirement', 'reclamation'])('REQ-VAULT-027 AC6: %s retains the successor through competing pointer removal', async first => {
    const owner = makeHarness();
    vi.stubEnv('TMPDIR', owner.root);
    await owner.emit('session_start');
    const note = join(owner.paths.vaultRoot, 'Notes', 'pending.md');
    writeFileSync(note, 'pending');
    await triggerVaultCheck(owner);
    await owner.emit('agent_settled');
    const original = latestLaunch(owner.pi, 'vault-extract');
    const execution = activeExecutionPath(owner, 'vault-extract');
    const bytes = readFileSync(execution, 'utf8');
    writeFileSync(join(owner.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${original.requestId}.pending.json`), 'corrupt');
    writePostCommitChunk(owner, original.requestId, [note]);
    appendEntry(owner.sessionFile, toolCall('completed', 'vault-extract', original.request), notification('completed'));

    // A resumed second root has its own transcript and a due hash check.
    const peer = makeHarness();
    peer.paths = owner.paths;
    peer.sessionId = 'peer';
    peer.ctx.sessionManager.getSessionId = () => peer.sessionId;
    peer.pi = new FakePi(peer.sessionFile);
    peer.emit = (event, payload = {}) => peer.pi.emit(event, payload, peer.ctx);
    let id = 3;
    registerMemoryVault(peer.pi, { paths: peer.paths, now: () => NOW, randomUUID: () => UUIDS[id++] });
    appendEntry(peer.sessionFile, userMessage('one'), userMessage('two'));

    // Interleave after the final check, before deletion. In the reverse order
    // the owner already read the old snapshot before it became unavailable.
    const retiring = first === 'retirement';
    if (!retiring) rmSync(execution);
    const [winner, contender] = retiring ? [owner, peer] : [peer, owner];
    let competing: Promise<void> | undefined;
    pointerRace.path = vaultPointerPath(owner);
    pointerRace.beforeUnlink = () => {
      if (!retiring) pointerRace.pendingRead = { path: execution, bytes };
      competing = contender.emit('agent_settled');
    };
    await winner.emit('agent_settled');
    expect(competing).toBeDefined();
    await competing;
    await contender.emit('agent_settled');
    const next = latestLaunch(winner.pi, 'vault-extract');
    expect(next.requestId).not.toBe(original.requestId);
    expect(readJson(activeExecutionPath(winner, 'vault-extract'))).toMatchObject({
      requestId: next.requestId, ownerSessionId: winner.sessionId, changedFiles: [note],
    });
    const attempts = [owner, peer].flatMap(deliveredItems).filter(item => item.jobType === 'vault-extract');
    expect(attempts.map(item => item.requestId)).toEqual([original.requestId, next.requestId]);
    await completeVaultCapture(winner);
    expect(readVaultManifest(owner.paths.vaultManifestFile).files['Notes/pending.md']).toBeTypeOf('string');
    expect(existsSync(vaultPointerPath(owner))).toBe(false);
  });

  it.each(['absent', 'unreadable', 'malformed', 'other owner'])('REQ-VAULT-027 AC6: protects recovery when the pointer is %s during the sweep', async state => {
    const harness = makeHarness();
    vi.stubEnv('TMPDIR', harness.root);
    await harness.emit('session_start');
    const note = join(harness.paths.vaultRoot, 'Notes', 'pending.md');
    writeFileSync(note, 'pending');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const original = latestLaunch(harness.pi, 'vault-extract');
    const pointer = vaultPointerPath(harness);
    const execution = readJson(activeExecutionPath(harness, 'vault-extract'));
    writeFileSync(join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${original.requestId}.pending.json`), 'corrupt');
    const foreign = { ...execution, ownerSessionId: 'other', requestId: UUIDS[4] };
    sweep.path = vaultEvidenceSpoolRoot(harness.root, original.requestId);
    sweep.afterRemoval = () => {
      if (state === 'absent') rmSync(pointer, { force: true });
      if (state === 'unreadable') readFailure.path = pointer;
      if (state === 'malformed') writeFileSync(pointer, '{');
      if (state === 'other owner') {
        writeFileSync(join(harness.paths.cacheDir, `vault-extract.pi.${foreign.requestId}.vars`), JSON.stringify(foreign));
        writeFileSync(pointer, JSON.stringify({ version: 1, requestId: foreign.requestId }));
      }
    };
    await completeVaultCapture(harness);
    readFailure.path = '';
    await harness.emit('agent_settled');
    if (state === 'other owner') {
      expect(readJson(activeExecutionPath(harness, 'vault-extract'))).toEqual(foreign);
      expect(latestLaunch(harness.pi, 'vault-extract')).toEqual(original);
    } else {
      const next = latestLaunch(harness.pi, 'vault-extract');
      expect(next.requestId).not.toBe(original.requestId);
      expect(readJson(activeExecutionPath(harness, 'vault-extract'))).toMatchObject({ requestId: next.requestId, changedFiles: [note] });
    }
  });

  it('recovers a missing or corrupt successful stage with a new full-delta request', async () => {
    for (const status of ['Done', 'Wrapped up (after turn-budget warning)']) {
      const harness = makeHarness();
      await harness.emit('session_start');
      const changed = join(harness.paths.vaultRoot, 'Notes', 'changed.md');
      writeFileSync(changed, 'changed\n', 'utf8');
      await triggerVaultCheck(harness);
      await harness.emit('agent_settled');
      const original = readJson(vaultPointerPath(harness));
      const launch = latestLaunch(harness.pi, 'vault-extract');
      const staged = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${original.requestId}.pending.json`);
      writeFileSync(staged, 'corrupt', 'utf8');
      writePostCommitChunk(harness, original.requestId, readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles);
      appendEntry(harness.sessionFile, toolCall('corrupt-stage', 'vault-extract', launch.request), notification('corrupt-stage', status));

      await harness.emit('agent_settled');
      const replacement = readJson(vaultPointerPath(harness));
      expect(replacement.requestId).not.toBe(original.requestId);
      expect(readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles).toEqual([changed]);
      const followUp = latestLaunchMessage(harness.pi, 'vault-extract');
      const delivered = modelVisibleLaunchItems(followUp).find(item => item.jobType === 'vault-extract')!;
      expect(delivered.requestId).toBe(replacement.requestId);
      expect(followUp.options).toEqual({ deliverAs: 'followUp', triggerTurn: true });
      expect(delivered.request).toMatchObject({ subagent_type: 'vault-extract', run_in_background: true });
      // The old successful completion stays in the transcript while the new
      // correlated public request is consumed and commits the full delta.
      const recoveredLaunch = latestLaunch(harness.pi, 'vault-extract');
      expect(recoveredLaunch.request).toEqual(delivered.request);
      appendEntry(harness.sessionFile, toolCall('recovered-stage', 'vault-extract', recoveredLaunch.request));
      writePostCommitChunk(harness, replacement.requestId, readJson(activeExecutionPath(harness, 'vault-extract')).changedFiles);
      appendEntry(harness.sessionFile, notification('recovered-stage', 'Done'));
      await harness.emit('agent_settled');
      expect(readVaultManifest(harness.paths.vaultManifestFile).files['Notes/changed.md']).toBeTypeOf('string');
      expect(existsSync(vaultPointerPath(harness))).toBe(false);
    }
  });

  it('keeps an empty prelaunch coalescing result as a valid no-op request', async () => {
    const harness = makeHarness();
    await harness.emit('session_start');
    const changed = join(harness.paths.vaultRoot, 'Notes', 'reverted-before-launch.md');
    writeFileSync(changed, 'temporary\n', 'utf8');
    await triggerVaultCheck(harness);
    await harness.emit('agent_settled');
    const pointer = readJson(vaultPointerPath(harness));
    rmSync(changed, { force: true });
    appendEntry(harness.sessionFile, userMessage('coalesce the revert'));
    await harness.emit('before_agent_start', { prompt: 'coalesce the revert' });

    expect(readJson(vaultPointerPath(harness)).requestId).toBe(pointer.requestId);
    const executionPath = activeExecutionPath(harness, 'vault-extract');
    expect(readJson(executionPath).changedFiles).toEqual([]);
    const stage = join(harness.paths.vaultRoot, 'graphify-out', `vault-extract-manifest.${pointer.requestId}.pending.json`);
    const stagedBefore = readFileSync(stage);
    const launch = latestLaunch(harness.pi, 'vault-extract');
    appendEntry(harness.sessionFile, toolCall('empty-vault', 'vault-extract', launch.request), notification('empty-vault'));

    // No graph chunk is needed when coalescing reverted the entire delta.
    await harness.emit('agent_settled');
    expect(readFileSync(harness.paths.vaultManifestFile)).toEqual(stagedBefore);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
    expect(existsSync(executionPath)).toBe(false);
    expect(existsSync(stage)).toBe(false);
  });

  it('keeps all handlers inert in child sessions', async () => {
    const harness = makeHarness({ child: true });
    await harness.emit('session_start');
    appendEntry(harness.sessionFile, userMessage('child prompt'));
    await harness.emit('before_agent_start', { prompt: 'child prompt' });
    await harness.emit('agent_end', { messages: [{ role: 'user', content: 'child prompt' }] });
    await harness.emit('agent_settled');

    expect(harness.pi.sent).toHaveLength(0);
    expect(existsSync(harness.paths.vaultManifestFile)).toBe(false);
    expect(existsSync(memoryPointerPath(harness))).toBe(false);
    expect(existsSync(vaultPointerPath(harness))).toBe(false);
  });
});

describe('rendered capture byte budget', () => {
  it('bounds complete Pi recall output with multibyte metadata', () => {
    const sourcePath = `/Vault/${'路'.repeat(100)}.md`;
    const recall = recallBlock(
      sourcePath,
      `# ${'é'.repeat(300)}\n\n## Context\n${'界'.repeat(1000)}\n\n## Decisions\n- retained`,
      500,
    )!;
    expect(Buffer.byteLength(recall, 'utf8')).toBeLessThanOrEqual(500);
    expect(recall).not.toContain(String.fromCharCode(0xfffd));
    expect(recall).toContain(`Source: ${sourcePath}`);
    expect(recallBlock(sourcePath, '## Context\nretained', 100)).toBeNull();
  });

  it('REQ-MEM-037 AC2: rescues bounded citations beyond the newest user slice within the rendered byte budget', () => {
    const overflowRefs = Array.from({ length: 70 }, (_, i) => `a${i.toString(16).padStart(6, '0')}`);
    const citations = ['#709', '4899fb6', 'AD58', 'REQ-AGENT-040', ...overflowRefs];
    const newest = `newest user ${'界'.repeat(MEMORY_CAPTURE_MAX_TURN_CHARS)}\n${citations.join(' ')}\nDROPPED-PROSE`;
    const rendered = compactMessages([
      ...Array.from({ length: 20 }, (_, i) => ({ role: 'user', content: `older-${i} ${'界'.repeat(MEMORY_CAPTURE_MAX_TURN_CHARS)}` })),
      { role: 'user', content: newest },
      { role: 'assistant', content: `assistant overflow ${'界'.repeat(MEMORY_CAPTURE_MAX_TURN_CHARS)}` },
    ]);

    // The suffix is outside the code-unit slice, yet these exact searchable
    // references survive in the actual aggregate payload, not just capTurn.
    const rescued = citations.slice(0, MEMORY_CAPTURE_MAX_RESCUED_REFS);
    expect(rendered).toContain(`## user\n${newest.slice(0, MEMORY_CAPTURE_MAX_TURN_CHARS)}\n[refs dropped in truncation: ${rescued.join(', ')}]`);
    for (const citation of citations.slice(MEMORY_CAPTURE_MAX_RESCUED_REFS)) expect(rendered).not.toContain(citation);
    expect(rendered).not.toContain('DROPPED-PROSE');
    expect(rendered).not.toContain('older-0 ');
    expect(rendered).not.toContain('assistant overflow');
    expect(rendered).not.toContain('�');
    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(MEMORY_CAPTURE_MAX_TOTAL_CHARS);
  });

  it('charges role headings, separators, and multibyte text to one byte budget', () => {
    const rendered = compactMessages([
      { role: 'user', content: '界'.repeat(MEMORY_CAPTURE_MAX_TOTAL_CHARS) },
      { role: 'assistant', content: 'é'.repeat(MEMORY_CAPTURE_MAX_TOTAL_CHARS) },
    ]);

    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(MEMORY_CAPTURE_MAX_TOTAL_CHARS);
    expect(rendered).not.toContain(String.fromCharCode(0xfffd));
  });
});

describe('capTurn citation rescue', () => {
  const TAIL = 'closed REQ-AGENT-040 AC5 per AD58 in 4899fb6 and PR #709';

  it('carries citations past the cut instead of dropping them', () => {
    // The cap may cost prose. It may not cost a REQ id, an ADR, a PR number or
    // a SHA: those must be verbatim (AD58) and are what a later graph query
    // searches on, so a byte count must never be what removes them.
    const capped = capTurn('pre '.repeat(4000) + TAIL);
    for (const citation of ['REQ-AGENT-040', 'AD58', '4899fb6', '#709']) {
      expect(capped, `${citation} sat past the cap`).toContain(citation);
    }
    expect(capped.length).toBeGreaterThan(10000);
  });

  it('leaves a turn that fits byte-identical', () => {
    const short = `short turn ${TAIL}`;
    expect(capTurn(short)).toBe(short);
  });

  it('appends nothing when the cut loses no citation', () => {
    // Prose-only overflow must not grow a rescue line it has no use for.
    const capped = capTurn('a'.repeat(12000));
    expect(capped).toBe('a'.repeat(10000));
  });

  it('emits the same rescue line the Claude prefilter emits', () => {
    // Both runtimes cap the same way; a divergence here means one runtime's
    // captures become unsearchable for citations the other kept.
    expect(capTurn('pre '.repeat(4000) + TAIL).split('\n').pop())
      .toBe('[refs dropped in truncation: #709, 4899fb6, AD58, REQ-AGENT-040]');
  });

  it('bounds the rescue list so it cannot outgrow the cap it follows', () => {
    // The rescue line is appended after the cap, so without a bound one turn
    // holding a pasted list of hashes can cost more than the whole payload
    // budget -- and selectTurns, which stops at the first turn that does not
    // fit, would then drop every user prompt in the window.
    const shas = Array.from({ length: 400 }, (_, i) => i.toString(16).padStart(8, 'b'));
    const capped = capTurn(`${'pre '.repeat(3000)}${shas.join(' ')}`);
    expect(capped.split('\n').pop()!.split(', ')).toHaveLength(MEMORY_CAPTURE_MAX_RESCUED_REFS);
    expect(capped.length).toBeLessThan(MEMORY_CAPTURE_MAX_TURN_CHARS + 2000);
  });
});
