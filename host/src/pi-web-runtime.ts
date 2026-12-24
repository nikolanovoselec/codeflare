import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createPiWebHandoff, type PiSurface, type PiSwitchStatus, type PiTranscript } from './pi-web-handoff.js';
import { createPiWebServices, isTransientPiWebRequest, managedPiPackage } from './pi-web-services.js';

interface NativeReceipt extends PiTranscript {
  generation: number;
  pid: number;
  startTime: string;
  instance: string;
  ticket?: string;
  idle: boolean;
  promptRenderedAt?: number;
  sessionStartedAt?: number;
  resourcesReadyAt?: number;
  stopRequested?: string;
  releaseReady?: string;
  released?: boolean;
  quit?: boolean;
  persisted?: boolean;
  header: { type: 'session'; id: string; cwd: string; timestamp: string; version: number };
}
type WorkflowState = {
  running?: number;
  queued?: number;
  todo: 'active' | 'none' | 'unavailable';
  validator: 'enabled' | 'paused' | 'unavailable';
  validatorRepairPending?: boolean;
  loop: 'enabled' | 'paused' | 'unavailable';
  goal: 'active' | 'resumable' | 'none' | 'unavailable';
};
const maxWorkflowReport = 4096;
const maxTodoViewBytes = 64 * 1024;
type TodoTask = {
  id: number; subject: string; status: 'pending' | 'in_progress' | 'completed'; blockedBy: number[];
  validation?: 'checking' | 'accepted' | 'reopened' | 'unverified'; reason?: string;
};

function validTodoTask(task: TodoTask): boolean {
  if (!task || !Number.isSafeInteger(task.id) || typeof task.subject !== 'string'
    || !['pending', 'in_progress', 'completed'].includes(task.status)
    || !Array.isArray(task.blockedBy) || !task.blockedBy.every(Number.isSafeInteger)) return false;
  const { validation, reason } = task;
  if (Object.keys(task).length !== 4 + Number(validation !== undefined) + Number(reason !== undefined)) return false;
  if (validation === undefined) return reason === undefined;
  if (validation === 'checking' || validation === 'accepted') return task.status === 'completed' && reason === undefined;
  if (validation !== 'unverified' && !(validation === 'reopened' && task.status !== 'completed')) return false;
  return reason === undefined || (typeof reason === 'string' && reason.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason));
}

type TodoView = { revision: string; branchEpoch?: string; tasks: TodoTask[] | null };
const workflowFile = 'chat-workflow.json';

function readWorkflowEvidence(path: string, limit = maxWorkflowReport): (NativeReceipt & Partial<WorkflowState> & { todoView?: TodoView }) | undefined {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size > limit) return;
    const bytes = Buffer.alloc(limit + 1);
    const count = readSync(fd, bytes, 0, bytes.length, 0);
    if (count > limit) return;
    return JSON.parse(bytes.toString('utf8', 0, count));
  } finally { closeSync(fd); }
}

const sameNativeWriter = (left: NativeReceipt, right: NativeReceipt) => left.generation === right.generation
  && left.pid === right.pid && left.startTime === right.startTime && left.instance === right.instance
  && left.id === right.id && left.cwd === right.cwd && left.path === right.path;

interface WebStatus {
  sessionId: string;
  isStreaming: boolean;
  isCompacting: boolean;
  isBashRunning: boolean;
  pendingMessageCount: number;
  pendingDialogs?: unknown[];
  persisted: boolean;
}
const nativeId = /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/;
type ChatIntent = { action: 'new' } | { action: 'select'; id: string };
interface StockRow extends PiTranscript {
  persisted?: boolean;
  archived?: boolean;
  agentSubsession?: boolean;
  parentSessionPath?: string;
}
const CHAT_ATTACH_TIMEOUT_MS = 25_000;
const STARTUP_QUESTION_ALLOWANCE_MS = 5 * 60_000; // Stock extension-dialog timeout.

function loadJson<T>(path: string): T | undefined {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}
function atomicWrite(path: string, data: string): void {
  const temp = `${path}.${randomUUID()}`;
  writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
  try { renameSync(temp, path); }
  finally { rmSync(temp, { force: true }); }
}
function processFields(pid: number): string[] {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
}
function processMatches(receipt: Pick<NativeReceipt, 'pid' | 'startTime'>): boolean {
  try {
    const fields = processFields(receipt.pid);
    return fields[0] !== 'Z' && fields[19] === receipt.startTime;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function createPiWebRuntime(options: {
  sessionId: string; generation: number; initialSurface: PiSurface; terminalMode: 'classic' | 'herdr';
  runtimeDir: string; cwd: string; home: string; profileRestored: () => boolean; cloneRestored: () => boolean;
  terminalPtyPid?: () => number | null | undefined;
}) {
  const { sessionId, generation, runtimeDir, cwd, home, initialSurface } = options;
  // Pi’s Chat SDK runs in the supervised daemon process. Revoke observed
  // state on exit even if the native shutdown hook could not remove its file.
  const services = createPiWebServices({ ...options, onProcessClose: () => workflowChanged?.() });
  const sessionDir = join(home, '.pi/agent/sessions', `--${cwd.slice(1).replace(/[/:]/g, '-')}--`);
  const bindingDir = join(home, '.codeflare', options.terminalMode, 'sessions', `cf-${sessionId}`);
  const bindingFile = join(bindingDir, 'agent-session-id');
  const historyFile = join(bindingDir, 'pi-chat-history.json');
  let binding: PiTranscript | undefined;
  let history = new Set<string>();
  let attachment: string | undefined;
  let revokeAttachment: (() => void) | undefined;
  let terminalTicket = initialSurface === 'terminal' ? 'initial' : undefined;
  let codeStartupComplete = false;
  let codeStartupFailed = false;
  let chatUrl: string | undefined;
  const attachmentEvents = new EventTarget();
  let chatStartup: AbortController | undefined;
  let chatAttachDeadline: number | undefined;
  let chatAttachedAt: number | undefined;
  let chatReady = false;
  let chatWriter: NativeReceipt | undefined;
  let workflowChanged: (() => void) | undefined;
  let chatCatalog: string | undefined;
  let preparedChatServices: Promise<void> | undefined;
  let boot: Promise<void> | undefined;
  let bootPhase: 'opening' | 'failed' | undefined = 'opening';
  let legacyHerdr = false;
  let releaseReceipt: NativeReceipt | undefined;
  let firstChatRequest: string | undefined;
  let nativeOpenRequest: string | undefined;
  let handoverOpeningKey = 'initial-terminal';
  let stopDeadline = 0;
  let webRequestUnconfirmed = false;
  let closing: Promise<void> | undefined;
  let wrapperWatch: ReturnType<typeof watch> | undefined;
  let rearmAttemptedFor: string | undefined;
  let rearming: Promise<PiSwitchStatus> | undefined;
  let retiring = false;
  let startupRetirementUnconfirmed = false;
  let closed = false;

  function validate(ref: PiTranscript): void {
    if (!nativeId.test(ref.id) || ref.cwd !== cwd || typeof ref.path !== 'string'
      || ref.path !== join(sessionDir, basename(ref.path)) || !basename(ref.path).endsWith(`_${ref.id}.jsonl`)) {
      throw new Error('Native Pi transcript identity is outside the workspace');
    }
    if (existsSync(ref.path) && (realpathSync(ref.path) !== ref.path || relative(realpathSync(sessionDir), ref.path).startsWith('..'))) {
      throw new Error('Native Pi transcript path changed');
    }
  }
  function exactSaved(id: string): PiTranscript {
    if (!nativeId.test(id)) throw new Error('Saved Pi transcript is unavailable');
    const matches = readdirSync(sessionDir).filter(file => file.endsWith(`_${id}.jsonl`));
    if (matches.length !== 1) throw new Error('Saved Pi transcript is unavailable');
    const ref = { id, cwd, path: join(sessionDir, matches[0]) };
    validate(ref);
    const fd = openSync(ref.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Saved Pi transcript is not a file');
      const bytes = Buffer.alloc(65536);
      const count = readSync(fd, bytes, 0, bytes.length, 0);
      const end = bytes.subarray(0, count).indexOf(10);
      if (end < 0) throw new Error('Saved Pi transcript has no native header');
      const header = JSON.parse(bytes.toString('utf8', 0, end));
      if (header?.type !== 'session' || header.id !== id || header.cwd !== cwd || header.parentSession !== undefined
        || ![1, 2, 3].includes(header.version) || typeof header.timestamp !== 'string' || !Number.isFinite(Date.parse(header.timestamp))) {
        throw new Error('Saved Pi transcript header does not match a workspace root');
      }
      return ref;
    } finally { closeSync(fd); }
  }
  function savedMember(id: string): PiTranscript | undefined {
    if (!history.has(id) && binding?.id !== id) return;
    try { return exactSaved(id); } catch { return; }
  }
  function eligibleRow(row: StockRow): boolean {
    if (row?.cwd !== cwd || row.persisted !== true || row.archived === true || row.agentSubsession === true
      || row.parentSessionPath !== undefined) return false;
    return savedMember(row.id)?.path === row.path;
  }
  function remember(ref: PiTranscript): void {
    if (options.terminalMode !== 'classic') return;
    if (realpathSync(bindingDir) !== bindingDir) throw new Error('Pi history directory changed');
    const next = new Set([...history].filter(id => savedMember(id)));
    next.add(ref.id);
    atomicWrite(historyFile, `${JSON.stringify([...next])}\n`);
    history = next;
  }
  function detachChat(): void {
    attachment = undefined;
    revokeAttachment?.();
    chatUrl = undefined;
    chatCatalog = undefined;
    chatReady = false;
    chatWriter = undefined;
  }
  function receipt(surface: PiSurface): NativeReceipt | undefined {
    const value = loadJson<NativeReceipt>(join(runtimeDir, `${surface}.json`));
    if (!value || value.generation !== generation || !Number.isSafeInteger(value.pid) || value.pid <= 1
      || typeof value.startTime !== 'string' || typeof value.instance !== 'string'
      || surface === 'terminal' && value.ticket !== terminalTicket) return;
    validate(value);
    return value;
  }
  function workflowState(scope: string | undefined): { flags: WorkflowState; todoView?: TodoView } | undefined {
    if (!scope || scope !== attachment || !chatReady || closed || retiring || !wrapperWatch || !services.running()
      || !chatWriter || !binding || !handoff.permits('chat', 'read')) return;
    try {
      if (chatWriter.id !== binding.id || chatWriter.path !== binding.path || !processMatches(chatWriter)) return;
      const observed = readWorkflowEvidence(join(runtimeDir, 'chat.json'));
      if (!observed || observed.released || !sameNativeWriter(observed, chatWriter)) return;
      const report = readWorkflowEvidence(join(runtimeDir, workflowFile), maxWorkflowReport + maxTodoViewBytes);
      if (!report || !sameNativeWriter(report, chatWriter)) return;
      const { loop, goal, todo = 'unavailable' } = report;
      const validator = report.validator === 'enabled' || report.validator === 'paused' ? report.validator : 'unavailable';
      if ((loop === 'enabled' || loop === 'paused' || loop === 'unavailable')
        && (goal === 'active' || goal === 'resumable' || goal === 'none' || goal === 'unavailable')
        && (todo === 'active' || todo === 'none' || todo === 'unavailable')) {
        const view = report.todoView;
        let todoView: TodoView | undefined;
        if (view && typeof view.revision === 'string' && /^[a-f0-9-]{36}$/.test(view.revision)) {
          const tasks = Array.isArray(view.tasks) && Buffer.byteLength(JSON.stringify(view.tasks)) <= maxTodoViewBytes
            && view.tasks.every(task => validTodoTask(task) && (validator !== 'unavailable' || task.validation === undefined))
            ? view.tasks : null;
          const branchEpoch = typeof view.branchEpoch === 'string' && /^[a-f0-9-]{36}$/.test(view.branchEpoch) ? view.branchEpoch : undefined;
          todoView = { revision: view.revision, branchEpoch, tasks };
        }
        const { running, queued } = report;
        const validCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 999999;
        const agents = validCount(running) && validCount(queued) && (running || queued) ? { running, queued } : {};
        const validatorRepairPending = validator === 'paused' && report.validatorRepairPending === true;
        return { flags: { loop, goal, todo, validator, validatorRepairPending, ...agents }, todoView };
      }
    } catch { /* Invalid evidence can never supply workflow state. */ }
  }
  function publish(status: PiSwitchStatus): void {
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    atomicWrite(join(runtimeDir, 'owner.json'), JSON.stringify({ ...status, generation, binding, terminalTicket }));
  }
  function save(ref: PiTranscript, allowUnpersisted = false): void {
    validate(ref);
    if (existsSync(ref.path)) {
      mkdirSync(bindingDir, { recursive: true, mode: 0o700 });
      if (options.terminalMode === 'classic' && (realpathSync(bindingDir) !== bindingDir || exactSaved(ref.id).path !== ref.path)) {
        throw new Error('Saved Pi path changed');
      }
      atomicWrite(bindingFile, `${ref.id}\n`);
    } else if (!allowUnpersisted) {
      throw new Error('Expected Pi transcript is unavailable');
    }
    binding = { id: ref.id, cwd: ref.cwd, path: ref.path };
  }
  async function until<T>(probe: () => T | undefined | Promise<T | undefined>, signal?: AbortSignal, timeout?: number): Promise<T> {
    const expires = timeout === undefined ? Infinity : Date.now() + timeout;
    while (!closed && Date.now() < expires) {
      signal?.throwIfAborted();
      const value = await probe();
      signal?.throwIfAborted();
      if (value !== undefined) return value;
      await sleep(150, undefined, { signal });
    }
    throw new Error('Native Pi writer could not be confirmed');
  }
  const cwdQuery = new URLSearchParams({ cwd });
  const sessionList = `/api/sessions?${cwdQuery}`;
  const statusPath = (id: string) => `/api/sessions/${encodeURIComponent(id)}/status?${cwdQuery}`;
  const idle = (status: WebStatus) => !status.isStreaming && !status.isCompacting && !status.isBashRunning
    && status.pendingMessageCount === 0 && !status.pendingDialogs?.length;

  async function abortChat(ref: PiTranscript): Promise<void> {
    // Stock Abort cancels an existing writer; it never opens a writer or
    // admits work. A lost acknowledgment must not latch user-work uncertainty.
    const result = await services.request<{ aborted: boolean }>(`/api/sessions/${encodeURIComponent(ref.id)}/abort`, { cwd });
    if (result?.aborted !== true) throw new Error('Chat cancellation was not acknowledged');
  }

  async function webSettled(ref: PiTranscript, cancelNewActivity = false): Promise<boolean> {
    if (webRequestUnconfirmed) throw new Error('A previous Chat operation has no transfer-safe settlement receipt');
    if (!chatCatalog || binding?.id !== ref.id || binding.path !== ref.path || !services.running()) {
      throw new Error('Chat writer identity is unavailable');
    }
    const row = await services.request<{ id: string; cwd: string; archived: boolean; runtime: string }>(chatCatalog);
    if (row?.id !== ref.id || row.cwd !== cwd || row.archived !== false || !['busy', 'idle'].includes(row.runtime)) {
      throw new Error('Stock catalog did not confirm the exact hosted Chat writer');
    }
    const status = await services.request<WebStatus>(statusPath(ref.id));
    if (status.sessionId !== ref.id || status.persisted !== true) throw new Error('Stock Chat status changed identity');
    // Abort may acknowledge before an admitted input hook reaches streaming.
    // Apply native Abort again if that work becomes cancellable, but never
    // use the abort acknowledgment or ordinary idle status as release proof.
    if (cancelNewActivity && (status.isStreaming || status.isCompacting || status.isBashRunning || status.pendingMessageCount > 0)) {
      await abortChat(ref);
      return false;
    }
    return row.runtime === 'idle' && idle(status);
  }

  function ensureSessionDirectory(): void {
    // Pi 1.8 creates its session directory on its first write. For Host-owned
    // writes, create only the canonical path and never traverse restored links.
    if (realpathSync(home) !== home) throw new Error('Native Pi home path changed');
    let directory = home;
    for (const part of relative(home, sessionDir).split('/')) {
      directory = join(directory, part);
      if (!lstatSync(directory, { throwIfNoEntry: false })) {
        try { mkdirSync(directory, { mode: 0o700 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      if (!lstatSync(directory).isDirectory() || realpathSync(directory) !== directory) {
        throw new Error('Native Pi session directory changed');
      }
    }
  }

  async function seedChat(): Promise<PiTranscript> {
    const sdk = await import(pathToFileURL(join(managedPiPackage(), 'dist/index.js')).href) as {
      SessionManager: { create(cwd: string, sessionDir: string): {
        getHeader(): NativeReceipt['header'] | null; getSessionFile(): string | undefined; getSessionId(): string;
        appendCustomEntry(customType: string): void; getEntries(): unknown[];
      } };
    };
    const manager = sdk.SessionManager.create(cwd, sessionDir);
    const header = manager.getHeader();
    const path = manager.getSessionFile();
    const id = manager.getSessionId();
    if (!header || !path || header.id !== id || header.cwd !== cwd || header.type !== 'session') {
      throw new Error('Managed SDK did not create an exact native session header');
    }
    const ref = { id, cwd, path };
    validate(ref);
    // Make the known row discoverable before session_start runs. Only stock
    // pi-web will open a runtime for this file; this is not a second writer.
    if (existsSync(join(process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare', 'enterprise-pi-startup.json'))) {
      manager.appendCustomEntry('codeflare:implicit-chat-start');
    }
    ensureSessionDirectory();
    writeFileSync(path, `${[header, ...manager.getEntries()].map(entry => JSON.stringify(entry)).join('\n')}\n`, { mode: 0o600, flag: 'wx' });
    return ref;
  }

  function waitingOnStartupQuestion(ref: PiTranscript, requestId: string | undefined): boolean {
    if (!requestId) return false;
    try {
      const evidence = loadJson<PiTranscript & Pick<NativeReceipt, 'generation' | 'pid' | 'startTime'> & {
        requestId: string; waiting: boolean;
      }>(join(runtimeDir, 'chat-startup-question.json'));
      return evidence?.waiting === true && evidence.generation === generation && evidence.requestId === requestId
        && evidence.id === ref.id && evidence.path === ref.path && evidence.cwd === ref.cwd
        && Number.isSafeInteger(evidence.pid) && evidence.pid > 1 && processMatches(evidence);
    } catch { return false; }
  }

  async function openChat(ref: PiTranscript): Promise<boolean> {
    const startedAt = performance.now();
    const committed = binding;
    chatStartup = new AbortController();
    chatAttachDeadline = undefined;
    chatAttachedAt = undefined;
    const requestId = handoff.status().requestId;
    let questionPauseStarted: number | undefined;
    let questionAllowance = STARTUP_QUESTION_ALLOWANCE_MS;
    let startupStage = 'service preparation';
    try {
      const preparation = preparedChatServices;
      preparedChatServices = undefined;
      await (preparation ?? services.start());
      const servicesReadyAt = performance.now();
      startupStage = 'project and workspace setup';
      // The persisted transcript is already bound. Its read-only catalog lookup
      // doesn't depend on the project list, so start both reads together.
      const locateWorkspace = async () => {
        const projects = await services.request<Array<{ path: string; id: string }>>('/api/projects');
        const project = projects.find(row => row.path === cwd)
          ?? await services.request<{ path: string; id: string }>('/api/projects', { path: cwd });
        if (!project || project.path !== cwd) throw new Error('Stock Chat project is unavailable');
        const { workspaces } = await services.request<{ workspaces: Array<{ path: string; id: string; isMain: boolean }> }>(
          `/api/projects/${encodeURIComponent(project.id)}/workspaces`);
        const workspace = workspaces.find(row => row.isMain && row.path === cwd);
        if (!workspace) throw new Error('Stock Chat workspace is unavailable');
        return { project, workspace };
      };
      const [{ project, workspace }, sessions] = await Promise.all([locateWorkspace(), services.request<StockRow[]>(sessionList)]);
      if (retiring) throw new Error('Pi workspace is retiring');
      // A stock row is discovery, not authority. Validate the exact canonical
      // file and the pinned stock root/nonarchived projection before admission.
      const rows = sessions.filter(row => row.id === ref.id);
      const [row] = rows;
      if (rows.length !== 1 || row.cwd !== cwd || row.path !== exactSaved(ref.id).path || row.path !== ref.path
        || !row.persisted || row.archived || row.agentSubsession || row.parentSessionPath !== undefined) {
        throw new Error('Exact stock Chat transcript is unavailable');
      }
      chatStartup.signal.throwIfAborted();
      binding = ref;
      publish(handoff.status());
      chatCatalog = `/api/plugin-catalog/projects/${encodeURIComponent(project.id)}/workspaces/${encodeURIComponent(workspace.id)}/sessions/${encodeURIComponent(ref.id)}`;
      attachment = randomUUID();
      const query = new URLSearchParams({ project: project.id, workspace: workspace.id, session: ref.id, view: 'chat', cfWorkflow: '2' });
      chatUrl = `/api/pi-web/${sessionId}/g/${generation}/a/${attachment}/?${query}`;
      const urlPublishedAt = performance.now();
      attachmentEvents.dispatchEvent(new Event('published'));
      startupStage = 'writer attachment';
      // The Ready screen may wait indefinitely for Open. Start the writer
      // confirmation budget only when the scoped browser frame attaches.
      const confirmed = await until(() => {
        if (!services.running()) throw new Error('Stock Chat exited during startup');
        const observed = receipt('chat');
        const writerConfirmed = observed?.id === ref.id && observed.path === ref.path && observed.persisted === true
          && !observed.released && processMatches(observed);
        if (chatAttachDeadline !== undefined) {
          const now = Date.now();
          // Pi's UI notifications are best-effort. A real writer receipt
          // ends the pause even if the question-end notification was missed.
          const waiting = !writerConfirmed && questionAllowance > 0 && waitingOnStartupQuestion(ref, requestId);
          if (waiting && questionPauseStarted === undefined && now < chatAttachDeadline) questionPauseStarted = now;
          if (questionPauseStarted !== undefined) {
            const elapsed = now - questionPauseStarted;
            if (waiting && elapsed < questionAllowance) return undefined;
            const pause = Math.min(elapsed, questionAllowance);
            chatAttachDeadline += pause;
            questionAllowance -= pause;
            questionPauseStarted = undefined;
          }
          if (now >= chatAttachDeadline) throw new Error('Native Chat writer could not be confirmed');
        }
        return writerConfirmed ? observed : undefined;
      }, chatStartup.signal);
      const writerConfirmedAt = performance.now();
      save(ref);
      chatWriter = confirmed;
      chatReady = true;
      const attachedAt = chatAttachedAt;
      // Only report milestones from this attachment, not an earlier writer or reload.
      const writerMilestoneMs = (timestamp: unknown) => {
        if (attachedAt === undefined || typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
        const at = timestamp - performance.timeOrigin;
        return at >= attachedAt && at <= writerConfirmedAt ? Math.round(at - attachedAt) : null;
      };
      console.info(`[pi-web] Chat open timing ${JSON.stringify({
        serviceWaitMs: Math.round(servicesReadyAt - startedAt),
        projectWorkspaceMs: Math.round(urlPublishedAt - servicesReadyAt),
        frameAdmissionMs: attachedAt === undefined ? null : Math.round(attachedAt - urlPublishedAt),
        writerSessionStartMs: writerMilestoneMs(confirmed.sessionStartedAt),
        writerResourcesReadyMs: writerMilestoneMs(confirmed.resourcesReadyAt),
        writerReceiptMs: attachedAt === undefined ? null : Math.round(writerConfirmedAt - attachedAt),
      })}`);
      return true;
    } catch (error) {
      if (!chatStartup.signal.aborted) {
        const portConflict = (error as NodeJS.ErrnoException | undefined)?.code === 'EADDRINUSE';
        console.warn(`[pi-web] Chat startup failed during ${startupStage}${portConflict ? ': gateway port occupied' : ''}`);
      }
      chatStartup.abort();
      // Close browser admission before joining both owned processes. No active
      // writer or pending startup dialog can survive a confirmed daemon exit.
      detachChat();
      binding = committed;
      await services.reset(); // Throws into the coordinator's uncertain state if not confirmed.
      webRequestUnconfirmed = false;
      return false;
    } finally {
      // Shutdown must only abort an in-progress attachment, not the startup
      // of a writer that has since been confirmed and cleanly released.
      chatStartup = undefined;
    }
  }

  function quitTerminal(observed: NativeReceipt): boolean {
    return observed.quit === true && observed.idle === true && !observed.released && !processMatches(observed);
  }

  function waitingWrapper(previous: NativeReceipt) {
    if (!previous.ticket || !quitTerminal(previous)) return;
    const wrapper = loadJson<Pick<NativeReceipt, 'generation' | 'pid' | 'startTime'> & { rearmTicket?: string }>(
      join(runtimeDir, 'wrapper.json'));
    if (wrapper && wrapper.generation === generation && wrapper.rearmTicket === previous.ticket
      && Number.isSafeInteger(wrapper.pid) && wrapper.pid > 1 && typeof wrapper.startTime === 'string' && processMatches(wrapper)) return wrapper;
  }

  async function rearmSelectedTerminal(): Promise<void> {
    if (retiring || closed || rearming || bootPhase !== undefined) return;
    const state = handoff.status();
    const pendingReturn = state.phase === 'failed' && state.surface === null && state.target === 'terminal' && state.requestId;
    if (!pendingReturn && (state.surface !== 'terminal' || !['active', 'complete', 'cancelled', 'failed'].includes(state.phase))) return;
    const previous = receipt('terminal');
    const wrapper = previous && waitingWrapper(previous);
    if (!wrapper) return;
    const registration = `${wrapper.rearmTicket}:${wrapper.pid}:${wrapper.startTime}`;
    if (rearmAttemptedFor === registration) return;
    rearmAttemptedFor = registration;
    rearming = pendingReturn ? handoff.switchWorkspace({ generation, requestId: pendingReturn, target: 'terminal' })
      : handoff.switchTo({ generation, requestId: randomUUID(), target: 'terminal' }, true);
    try { await rearming; }
    finally { rearming = undefined; }
  }

  const handoff = createPiWebHandoff({ generation, initialSurface,
    canRetryStop: error => !webRequestUnconfirmed && isTransientPiWebRequest(error),
    // The HTTP fence closes now, but do not tell the Chat extension to anchor
    // its branch until all admitted answers and reads have actually drained.
    onChange: state => {
      publish(state.phase === 'releasing' && state.surface === 'chat' ? { ...state, phase: 'stopping' } : state);
      // Surface attachment preserves the last genuine opening, even if it never polled.
      if (state.phase === 'complete' && state.surface && state.requestId
        && (state.requestId === firstChatRequest || state.requestId === nativeOpenRequest)) {
        handoverOpeningKey = state.requestId;
      }
      if (state.phase === 'releasing' && state.surface === 'chat') revokeAttachment?.();
    },
    async terminateChat() {
      const source = binding;
      if (!source || exactSaved(source.id).path !== source.path) throw new Error('Saved Chat transcript is unavailable');
      detachChat();
      // The existing supervisor joins the workspace-owned gateway and daemon,
      // escalating only if they do not exit. Reopen only the persisted file.
      await services.reset();
      const saved = exactSaved(source.id);
      if (saved.path !== source.path) throw new Error('Saved Chat transcript changed identity');
      webRequestUnconfirmed = false;
      save(saved);
      remember(saved);
      return saved;
    },
    async stopWork(surface) {
      stopDeadline = Date.now() + (retiring ? 8_000 : 45_000);
      if (surface === 'chat') {
        if (!binding || !chatReady) throw new Error('Chat writer is not ready');
        await abortChat(binding);
      } else {
        // A first native conversation (or an ordinary /resume) may have
        // assigned a new ID before the Host has read a binding from disk.
        const source = await until(() => {
          const observed = receipt('terminal');
          return observed && (quitTerminal(observed) || !observed.quit && !observed.released && processMatches(observed)) ? observed : undefined;
        }, undefined, retiring ? 3000 : 20_000);
        save(source, source.persisted !== true);
        // The native extension issues Abort on this exact stopping ticket.
        publish(handoff.status());
      }
    },
    async waitForIdle(surface, signal) {
      const requestId = handoff.status().requestId;
      releaseReceipt = await until(async () => {
        const observed = receipt(surface);
        if (!observed) return;
        if (surface === 'terminal' && quitTerminal(observed)) return observed;
        if (observed.quit || observed.released || !processMatches(observed)) return;
        if (surface === 'terminal' && observed.stopRequested !== requestId) return;
        if (surface === 'chat' && !await webSettled(observed, true)) {
          await sleep(750, undefined, { signal });
          return;
        }
        return observed.idle ? observed : undefined;
      }, signal, Math.max(0, stopDeadline - Date.now()));
      // The extension must see the exact identity when it anchors the active
      // leaf and signals release readiness for this attempt.
      save(releaseReceipt, surface === 'terminal' && releaseReceipt.persisted !== true);
    },
    async release(surface) {
      const source = releaseReceipt;
      const requestId = handoff.status().requestId;
      if (!source || !requestId) throw new Error('Missing outgoing Pi writer');
      const persisted = source.persisted === true || existsSync(source.path);
      const releasedBy = (observed: NativeReceipt | undefined) => observed?.pid === source.pid
        && observed.startTime === source.startTime && observed.instance === source.instance
        && observed.id === source.id && observed.path === source.path && observed.releaseReady === requestId;
      if (surface === 'chat') {
        if (!await webSettled(source)) return undefined;
        publish(handoff.status());
        await until(() => releasedBy(receipt('chat')) ? true : undefined, undefined, 15_000);
        if (!await webSettled(source) || !receipt('chat')?.idle) return undefined;
        const result = await services.request<{ stopped: boolean }>(`/api/sessions/${encodeURIComponent(source.id)}/stop`, { cwd });
        const after = receipt('chat');
        if (!result.stopped || !releasedBy(after) || !after?.released
          || (await services.request<{activeSessions: number}>('/api/sessiond/health')).activeSessions !== 0) {
          throw new Error('Chat writer did not release its transcript');
        }
        detachChat();
      } else if (!quitTerminal(source)) {
        await until(() => {
          const after = receipt('terminal');
          return releasedBy(after) && after?.released && !processMatches(source) ? true : undefined;
        }, undefined, retiring ? 4000 : 15_000);
      }
      validate(source);
      if (!existsSync(source.path)) {
        if (persisted || source.header?.type !== 'session' || source.header.id !== source.id || source.header.cwd !== cwd) {
          throw new Error('Expected Pi transcript is unavailable');
        }
        ensureSessionDirectory();
        writeFileSync(source.path, `${JSON.stringify(source.header)}\n`, { mode: 0o600, flag: 'wx' });
      }
      save(source);
      if (!retiring) remember(source);
      return binding!;
    },
    confirmOpen(surface, ref) {
      if (closed || surface !== 'terminal') return false;
      try {
        const next = receipt('terminal');
        if (!next || next.id !== ref.id || next.path !== ref.path || next.quit || next.released || !processMatches(next)) return false;
        if (handoff.status().rebindTerminal) save(ref);
        return true;
      } catch { return false; }
    },
    async open(surface, ref) {
      if (closed || retiring) return false;
      if (surface === 'chat') return openChat(ref);
      const previous = receipt('terminal');
      const wrapper = previous?.quit === true ? waitingWrapper(previous) : undefined;
      if (previous?.quit === true && !wrapper) return false;
      const previousTicket = terminalTicket;
      const ticket = terminalTicket = randomUUID();
      const claim = join(runtimeDir, 'terminal-tickets', String(generation), ticket);
      function revokeUnclaimed(): boolean {
        if (!wrapper) return false;
        // The wrapper also uses exclusive creation for this path before
        // spawning Pi. Creating it here fences even a cached grant; an
        // existing claim is ambiguous and must never be removed or retried.
        try { writeFileSync(claim, 'revoked\n', { mode: 0o600, flag: 'wx' }); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
          throw error;
        }
        terminalTicket = previousTicket;
        return true;
      }
      const opening = handoff.status();
      if (opening.rebindTerminal) {
        // The retiring process is gone; grant the wrapper this exact path,
        // without committing the durable binding before the new receipt.
        validate(ref);
        binding = ref;
      }
      publish(opening);
      try {
        return await until(() => {
          const next = receipt('terminal');
          if (next?.id === ref.id && next.path === ref.path && !next.released && processMatches(next)) {
            if (handoff.status().rebindTerminal) save(ref);
            return true;
          }
          if (wrapper && (retiring || !processMatches(wrapper)) && revokeUnclaimed()) return false;
        }, undefined, 20_000);
      } catch (error) {
        if (revokeUnclaimed()) return false;
        throw error;
      }
    },
  });

  function restoredTranscript(): PiTranscript | undefined {
    const metadata = lstatSync(bindingFile, { throwIfNoEntry: false });
    if (!metadata) return;
    if (!metadata.isFile() || metadata.size > 256 || realpathSync(bindingDir) !== bindingDir) {
      throw new Error('Saved Pi binding is not a valid session record');
    }
    const id = readFileSync(bindingFile, 'utf8').trim();
    if (options.terminalMode === 'classic') return exactSaved(id);
    if (!nativeId.test(id) || !existsSync(sessionDir)) throw new Error('Saved Pi transcript is unavailable');
    const matches = readdirSync(sessionDir).filter(file => file.endsWith(`_${id}.jsonl`));
    if (matches.length !== 1) throw new Error('Saved Pi transcript is unavailable');
    const ref = { id, cwd, path: join(sessionDir, matches[0]) };
    validate(ref);
    return ref;
  }

  async function chatIntent(expectedAttachment: string, intent: ChatIntent): Promise<'unchanged' | 'switching'> {
    if (retiring || options.terminalMode !== 'classic' || expectedAttachment !== attachment || !chatReady
      || !handoff.permits('chat', 'work')) throw new Error('Chat attachment is not active');
    const selected = intent.action === 'select' ? savedMember(intent.id) : undefined;
    if (intent.action === 'select') {
      if (!selected) throw new Error('Saved Pi conversation is unavailable');
      if (selected.id === binding?.id) return 'unchanged';
    }
    const requestId = randomUUID();
    let rejected = false;
    // The coordinator fences synchronously. The originating frame can go
    // away without cancelling an accepted transaction; the parent observes it.
    void handoff.rebindChat({ generation, requestId }, async () => {
      const target = selected ?? await seedChat();
      nativeOpenRequest = requestId;
      return target;
    }).catch(() => { rejected = true; });
    await Promise.resolve();
    if (rejected) throw new Error('Chat selection was not accepted');
    return 'switching';
  }

  function verifyNativeHandoverWriter(source: { generation: number; id: string; instance: string }, peer?: number): PiSurface {
    const surface = handoff.status().surface;
    if (retiring || closed || bootPhase || legacyHerdr || source.generation !== generation || !surface
      || !handoff.permits(surface, 'work') || (surface === 'chat' && !chatReady)) {
      throw new Error('Pi workspace is no longer active');
    }
    const current = receipt(surface);
    if (!current || current.id !== source.id || current.instance !== source.instance
      || current.quit || current.released || !processMatches(current)
      || (surface === 'chat' && (!chatWriter || !sameNativeWriter(current, chatWriter)))) {
      throw new Error('Pi writer changed before the handover');
    }
    if (peer !== undefined) {
      if (current.pid !== peer) throw new Error('Pi handover peer is not the native dialog owner');
      if (surface === 'terminal') {
        const pty = options.terminalPtyPid?.();
        const wrapper = loadJson<Pick<NativeReceipt, 'pid' | 'generation' | 'startTime'>>(join(runtimeDir, 'wrapper.json'));
        // The socket peer must be the managed wrapper's foreground child in the Host's PTY.
        if (!pty || !wrapper || wrapper.generation !== generation || !Number.isSafeInteger(wrapper.pid) || wrapper.pid <= 1
          || !processMatches(wrapper) || Number(processFields(peer)[1]) !== wrapper.pid
          || Number(processFields(wrapper.pid)[3]) !== pty
          || readFileSync(join(runtimeDir, 'terminal-tickets', String(generation), terminalTicket!), 'utf8').trim() !== String(peer)) {
          throw new Error('Pi handover peer is not the native dialog owner');
        }
      }
    }
    return surface;
  }

  function nativeHandoverOpening(surface: PiSurface) {
    const state = handoff.status();
    return { key: handoverOpeningKey, capture: state.requestId === handoverOpeningKey
      || (surface === 'terminal' && terminalTicket === 'initial' && handoverOpeningKey === 'initial-terminal') };
  }

  /** Called by private Host composition only after a manual consent for this native writer. */
  function rebindNativeTranscript(source: { generation: number; id: string; instance: string }, candidate: () => Promise<PiTranscript>) {
    const surface = verifyNativeHandoverWriter(source);
    const rebind = surface === 'chat' ? handoff.rebindChat : handoff.rebindTerminal;
    const requestId = randomUUID();
    return rebind({ generation, requestId }, async () => {
      const target = await candidate();
      if (exactSaved(target.id).path !== target.path || target.cwd !== cwd) throw new Error('Pi handover target is unavailable');
      nativeOpenRequest = requestId;
      return target;
    });
  }

  async function close(): Promise<void> {
    try {
      // close() has already fenced new registrations. If a re-entry was
      // accepted, join it before deciding which writer Stop must retire.
      await rearming;
      if (options.terminalMode === 'classic') {
        if (bootPhase !== undefined) throw new Error('Classic Pi ownership was not confirmed at shutdown');
        await handoff.retire(randomUUID());
        if (startupRetirementUnconfirmed) throw new Error('Could not retire a possibly started Chat writer with transcript evidence');
      }
      if (options.terminalMode === 'herdr' && !legacyHerdr && bootPhase === undefined) {
        const state = handoff.status();
        if (state.surface === 'terminal') {
          // Normal Stop uses the same native Abort and exact release evidence
          // as a switch, but never opens a replacement writer.
          const verdict = await handoff.switchTo({ generation, requestId: randomUUID(), target: 'chat' });
          if (verdict.surface !== null || verdict.phase !== 'failed') throw new Error('Managed Herdr Pi did not retire');
        } else if (state.surface !== 'chat') {
          throw new Error('Managed Herdr writer was not confirmed at shutdown');
        }
        // After ordinary quit the pane returns to the shell. The old Pi
        // reporter's role can disappear on Herdr's final exit observation.
        const lastTerminal = receipt('terminal');
        const parkedShell = lastTerminal && quitTerminal(lastTerminal) ? lastTerminal : undefined;
        const quitTime = parkedShell ? statSync(join(runtimeDir, 'terminal.json')).mtimeMs : undefined;
        // Herdr can acknowledge a report without storing its resume argv.
        // Require the unique saved role. Allow the wrapper's bounded reporter
        // transition and Herdr 0.9.5's five-second snapshot debounce.
        const snapshot = join(bindingDir, 'session.json');
        await until(() => {
          const wrapper = loadJson<{ generation: number; pane: string }>(join(runtimeDir, 'wrapper.json'));
          const original = wrapper?.generation === generation && typeof wrapper.pane === 'string'
            ? /^(.+):p([123456789ABCDEFGHJKMNPQRSTVWXYZ0]+)$/.exec(wrapper.pane) : null;
          if (!original) return;
          const [, workspaceId, encodedPane] = original;
          // Herdr 0.9.5 stores raw pane keys and a separate bijective base-32 public number map.
          const alphabet = '123456789ABCDEFGHJKMNPQRSTVWXYZ0';
          const paneNumber = [...encodedPane].reduce((number, char) => number * alphabet.length + alphabet.indexOf(char) + 1, 0);
          if (!Number.isSafeInteger(paneNumber)) return;
          if (parkedShell && quitTime !== undefined) {
            const parked = loadJson<NativeReceipt & { pane: string }>(join(runtimeDir, 'herdr-parked.json'));
            if (!parked || parked.pane !== wrapper?.pane
              || parked.generation !== generation || parked.ticket !== parkedShell.ticket || parked.pid !== parkedShell.pid
              || parked.startTime !== parkedShell.startTime || parked.instance !== parkedShell.instance || parked.path !== parkedShell.path
              || (statSync(snapshot, { throwIfNoEntry: false })?.mtimeMs ?? -1) < quitTime) return;
          }
          const saved = loadJson<{ version: number; workspaces: Array<{ id: string; public_pane_numbers: Record<string, number>;
            tabs: Array<{ panes: Record<string, { agent_resume?: { source?: string; agent?: string; argv?: string[] };
              agent_session?: { source?: string; agent?: string; kind?: string; value?: string } }> }> }> }>(snapshot);
          if (saved?.version !== 3) return;
          const roles = saved.workspaces.flatMap(workspace => workspace.tabs.flatMap(tab => Object.entries(tab.panes)
            .map(([raw, pane]) => ({ ...pane, original: workspace.id === workspaceId && workspace.public_pane_numbers?.[raw] === paneNumber }))))
            .filter(({ agent_resume: role, agent_session: session }) => {
              if (JSON.stringify(role?.argv) !== '["codeflare-terminal-writer","--tui-mode","fullscreen"]') return false;
              return role?.source === 'codeflare:terminal-writer' && role.agent === 'codeflare-terminal-writer'
                || !!binding && role?.source === 'herdr:pi' && role.agent === 'pi' && session?.source === 'herdr:pi'
                && session.agent === 'pi' && session.kind === 'path' && session.value === binding.path;
            });
          const [role] = roles;
          return roles.length === 1 && role.original && (!parkedShell
            || role.agent_resume?.source === 'codeflare:terminal-writer' && role.agent_session == null) ? true : undefined;
        }, undefined, 20_000).catch(() => { throw new Error('Herdr did not save the managed role in the original terminal pane'); });
      }
    } finally {
      closed = true;
      releaseReceipt = undefined;
      detachChat();
      await services.close();
    }
  }

  function initialTerminalStartup(startedAt: number, startupBudgetMs: number, now = Date.now()): 'pending' | 'question' | 'ready' | 'failed' {
    if (codeStartupComplete) return 'ready';
    if (codeStartupFailed) return 'failed';
    if (!startedAt) return 'pending';
    const deadline = startedAt + startupBudgetMs;
    let cutoff = deadline;
    let waiting = false;
    const inWindow = (at: number | undefined, end: number): at is number =>
      at !== undefined && Number.isSafeInteger(at) && at >= startedAt && at < end && at <= now;
    try {
      const state = handoff.status();
      if (!retiring && !closed && bootPhase === undefined && initialSurface === 'terminal' && terminalTicket === 'initial'
        && state.surface === 'terminal' && state.phase === 'active') {
        const question = loadJson<Pick<NativeReceipt, 'generation' | 'ticket' | 'pid' | 'startTime'> & { waiting: boolean; openedAt: number; closedAt?: number }>(
          join(runtimeDir, 'terminal-startup-question.json'));
        const validQuestion = question?.generation === generation && question.ticket === terminalTicket
          && Number.isSafeInteger(question.pid) && question.pid > 1 && typeof question.startTime === 'string'
          && processMatches(question) ? question : undefined;
        if (validQuestion && inWindow(validQuestion.openedAt, deadline)) cutoff += STARTUP_QUESTION_ALLOWANCE_MS;
        waiting = validQuestion?.waiting === true;
        const observed = waiting ? undefined : receipt('terminal');
        if (observed && !observed.quit && !observed.released && processMatches(observed)
          && inWindow(observed.promptRenderedAt, cutoff)
          && (!validQuestion || validQuestion.pid === observed.pid && validQuestion.startTime === observed.startTime
            && inWindow(validQuestion.closedAt, cutoff) && observed.promptRenderedAt >= validQuestion.closedAt)) {
          codeStartupComplete = true;
          return 'ready';
        }
      }
    } catch { /* Missing or invalid evidence cannot release startup. */ }
    if (now >= cutoff) {
      codeStartupFailed = true;
      return 'failed';
    }
    return waiting ? 'question' : 'pending';
  }

  return {
    handoff,
    get binding() { return binding; },
    get attachment() { return attachment; },
    get catalogPath() { return chatCatalog; },
    attachmentEvents,
    onRevokeAttachment(listener: () => void) { revokeAttachment = listener; },
    onWorkflowChange(listener: () => void) { workflowChanged = listener; },
    workflowState,
    eligibleRow,
    hasSavedMember(id: string) { return !!savedMember(id); },
    chatIntent,
    rebindNativeTranscript,
    verifyNativeHandoverWriter,
    nativeHandoverOpening,
    get ready() { return chatReady && !closed; },
    get opening() { return chatUrl !== undefined && !chatReady && !closed; },
    get chatStartupSignal() { return chatStartup?.signal; },
    codeAttachmentTicket() {
      if (closed || retiring || bootPhase || !terminalTicket || !handoff.permits('terminal', 'work')) return;
      try {
        const observed = receipt('terminal');
        if (observed && !observed.quit && !observed.released && processMatches(observed)) return terminalTicket;
      } catch { /* Missing or invalid process evidence cannot authorize attachment. */ }
    },
    get generation() { return generation; },
    get legacyHerdr() { return legacyHerdr; },
    get cwd() { return cwd; },
    initialTerminalStartup,
    beginChatAttachment() {
      chatAttachedAt ??= performance.now();
      chatAttachDeadline ??= Date.now() + CHAT_ATTACH_TIMEOUT_MS;
    },
    markWebRequestUnconfirmed() { webRequestUnconfirmed = true; },
    status() {
      const state = handoff.observe();
      if (legacyHerdr) return { ...state, phase: 'failed' as const, surface: 'terminal' as const };
      // Keep the outgoing frame visible while answering a question or draining.
      return { ...state, ...(bootPhase && { phase: bootPhase }),
        ...(binding && state.phase === 'opening' && state.target === 'chat'
          && waitingOnStartupQuestion(binding, state.requestId) && { startupQuestion: true }),
        ...(chatUrl !== undefined && (state.surface === 'chat' || state.target === 'chat' && state.phase === 'opening') && { chatUrl }) };
    },
    initialize() {
      boot ??= (async () => {
        bootPhase = 'opening';
        // Classic needs the restored Pi profile and transcripts, not the
        // background clone pass. Keep the legacy Herdr startup order.
        await until(() => options.profileRestored()
          && (options.terminalMode === 'classic' || options.cloneRestored()) ? true : undefined);
        if (options.terminalMode === 'herdr') {
          const marker = join(runtimeDir, 'legacy-herdr');
          legacyHerdr = existsSync(marker) && readFileSync(marker, 'utf8').trim() === String(generation);
          if (legacyHerdr) return;
        }
        if (retiring || closed) return;
        binding = restoredTranscript();
        if (options.terminalMode === 'classic') {
          const metadata = lstatSync(historyFile, { throwIfNoEntry: false });
          if (metadata) {
            if (!metadata.isFile() || metadata.size > 32768 || realpathSync(bindingDir) !== bindingDir) {
              throw new Error('Saved Pi history is not a valid session record');
            }
            const remembered = loadJson<unknown>(historyFile);
            if (!Array.isArray(remembered) || !remembered.every(id => typeof id === 'string' && nativeId.test(id))) {
              throw new Error('Saved Pi history is invalid');
            }
            history = new Set(remembered);
          }
        }
        if (initialSurface === 'chat') {
          // Stock services start with session spawning disabled. Overlap their
          // boot with fresh header creation, but bind before exposing a writer.
          preparedChatServices = services.start();
          // The bound handoff handles boot failures through its normal retry path.
          void preparedChatServices.catch(() => {});
          const ref = binding ?? await seedChat().catch(async error => {
            await services.close();
            throw error;
          });
          if (retiring || closed) return;
          save(ref);
          bootPhase = undefined;
          firstChatRequest = randomUUID();
          await handoff.openInitialChat(firstChatRequest, binding!);
        } else {
          publish(handoff.status());
          bootPhase = undefined;
        }
        if (retiring || closed) return;
        // Observe the private atomic report using the existing watcher.
        wrapperWatch = watch(runtimeDir, { persistent: false }, (_, file) => {
          if (file === 'wrapper.json' || file === 'owner.json') void rearmSelectedTerminal().catch(() => {});
          if (file === workflowFile || file === 'chat.json' || file === 'owner.json' || file === null) workflowChanged?.();
        });
        wrapperWatch.on('error', () => {
          wrapperWatch?.close();
          wrapperWatch = undefined;
          workflowChanged?.();
        });
        workflowChanged?.();
        await rearmSelectedTerminal();
      })().catch(error => { bootPhase = 'failed'; throw error; });
      return boot;
    },
    close() {
      retiring = true;
      if (!chatReady && chatStartup && !chatStartup.signal.aborted) {
        startupRetirementUnconfirmed = chatAttachDeadline !== undefined;
        chatStartup.abort();
      }
      wrapperWatch?.close();
      closing ??= close();
      return closing;
    },
  };
}

export type PiWebRuntime = ReturnType<typeof createPiWebRuntime>;
