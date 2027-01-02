import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { blockTool, executableShellCommands, shellCommandArguments, shellCommandExecutable, warnPolicy } from '../guard-helpers.ts';
import type { ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';
import { questionnaireDecisions } from '../questionnaire-timeout-authorization.ts';
import { assess, buildPacket, focus, intakeProblem, referencedPlans, operationNames, safeText, type Focus, type Candidate, type Packet, type Task } from './packet.ts';

const journal = 'codeflare:todo-validation';
const native = 'rpiv-todo-state';
const selection = 'codeflare:todo-selection';
const completion = '../../npm/node_modules/@juicesharp/rpiv-todo/completion.ts';
const serviceKey = Symbol.for('codeflare.pi.validatorService');
const gateKey = Symbol.for('codeflare.pi.validatorGate');
type Manager = ExtensionContext['sessionManager'];
type Gate = { pending(): boolean; hold(goal: string): boolean; waiting(): boolean };
type ValidatorService = {
  spawn(type: 'todo-validator', prompt: string, options: { description: string; foreground: false; inheritContext: false; thinkingLevel?: string }): string;
  getRecord(id: string): { id: string; type: string; isBackground: boolean; status: string; result?: string; error?: string } | undefined;
  abort(id: string): boolean;
};
type Guard = (candidate: Candidate) => { allow: false; reason: string } | { allow: true; onCommitted(reopen: () => boolean): void };
type Register = (manager: Manager, guard: Guard, unresolved: (task: Task) => boolean) => () => void;
const shared = globalThis as typeof globalThis & { [serviceKey]?: WeakMap<Manager, ValidatorService>; [gateKey]?: WeakMap<Manager, Gate> };
const gates = shared[gateKey] ??= new WeakMap<Manager, Gate>();

type Feedback = { id: number; validation: 'checking' | 'accepted' | 'reopened' | 'unverified'; reason?: string };
// Branch records keep intent hashes and file locations, never work contents.
type Checkpoint = { id: number; revision: string; locations?: Focus[]; operations?: string[] };
type RecordEntry = { enabled: boolean; activation: string } | { checkpoint: Checkpoint; attributed?: true } | { feedback: Feedback; attempt: string; version: string };
type Attempt = { callId: string; settled: PromiseWithResolvers<void>; packet: Packet; workVersion: string; dependencies: Task[]; version: string; reopen(): boolean; child?: string; service: ValidatorService; timeout?: ReturnType<typeof setTimeout>; running: boolean };
type Snapshot = { tasks: Task[]; action: string; nextId: number; params?: { id?: number; status?: string } };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const open = (task: Task) => task.status === 'in_progress' || task.status === 'pending';
const interrupted = 'Validation interrupted. Resume the task and retry.';

// A successful operation can be the whole task. Keep its kind even when
// there is no shareable file, never the command, external path or output.
function operation(name: string, input: Record<string, unknown>, details: unknown) {
  if (name === 'ask_user_question') {
    const decisions = questionnaireDecisions(input, details);
    if (!decisions.length) return;
    return decisions.every(d => d.automatic) ? 'questionnaire answered automatically' : 'questionnaire answered';
  }
  if (name === 'read' || name === 'write' || name === 'edit') return typeof input.path === 'string' && input.path ? name : undefined;
  if (name !== 'bash' || typeof input.command !== 'string' || !input.command.trim()) return;
  const commands = input.command.length <= 4096 ? executableShellCommands(input.command) : [];
  if (commands.length !== 1) return 'shell';
  const bin = shellCommandExecutable(commands[0]);
  if (bin !== 'git' && bin !== 'gh') return 'shell';
  const action = `${bin} ${shellCommandArguments(commands[0], bin)[0]}`;
  return operationNames.has(action) ? action : 'shell';
}

function observeLocation(prior: Focus[], item: Focus) {
  const sameLocation = (loc: Focus) => loc.path === item.path && loc.line === item.line;
  if (item.kind === 'read' && prior.some(loc => loc.kind !== 'read' && sameLocation(loc))) return prior;
  const distinct = prior.filter(loc => !sameLocation(loc));
  const edits = distinct.filter(loc => loc.kind !== 'read');
  const reads = distinct.filter(loc => loc.kind === 'read');
  if (item.kind === 'read') reads.unshift(item);
  else edits.unshift(item);
  return [...edits, ...reads.slice(0, 3)].slice(0, 24);
}

// A legacy observation moves one edit or read to the front of its group.
// Reproduce that change before treating a previously ambiguous item as fresh.
function replayLocations(owned: Focus[], before: Focus[], after: Focus[]) {
  if (isDeepStrictEqual(before, after)) return owned;
  for (const item of [after[0], after.find(loc => loc.kind === 'read')]) {
    if (item && isDeepStrictEqual(observeLocation(before, item), after)) return observeLocation(owned, item);
  }
  return owned;
}

function snapshot(entry?: SessionEntry): Snapshot | undefined {
  if (entry?.type !== 'custom' || entry.customType !== native) return;
  const data = entry.data as Snapshot;
  if (Number.isSafeInteger(data?.nextId) && Array.isArray(data.tasks)) return data;
}
// A normal foreground result is also copied into every subsequent request.
// Keep the full branch checkpoint, explicit reads and nested tool API intact.
// A display-only result must not masquerade as a legacy replay checkpoint.
function displayDetails(manager: Manager, details: Snapshot, input: Record<string, unknown>) {
  if (!Array.isArray(details?.tasks) || input.includeDeleted || input.status === 'deleted'
    || !details.tasks.some(task => task?.status === 'deleted')) return;
  // Stay local to this call. On older sessions or uncertain ownership prefer
  // the full result over scanning history or abbreviating the sole snapshot.
  let entry = manager.getLeafEntry();
  for (let remaining = 32; entry && remaining > 0; remaining--) {
    if (entry.type === 'custom' && entry.customType === native) {
      const saved = snapshot(entry);
      if (!saved || saved.nextId !== details.nextId || !isDeepStrictEqual(saved.tasks, details.tasks)) return;
      const { nextId: _nextId, ...display } = details;
      return { ...display, tasks: details.tasks.map(task => task.status !== 'deleted' || task.id === input.id
        ? task : { id: task.id, subject: task.subject, status: task.status }) };
    }
    entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
  }
}

function validRecord(data: RecordEntry) {
  if (!data || typeof data !== 'object') return false;
  if ('enabled' in data) return typeof data.enabled === 'boolean' && typeof data.activation === 'string';
  if ('checkpoint' in data) return Number.isSafeInteger(data.checkpoint?.id) && typeof data.checkpoint.revision === 'string';
  if (!('feedback' in data) || typeof data.attempt !== 'string' || typeof data.version !== 'string'
    || !/^[a-f0-9]{64}$/.test(data.version) || !Number.isSafeInteger(data.feedback?.id)) return false;
  const { validation, reason } = data.feedback;
  return ['checking', 'accepted', 'reopened', 'unverified'].includes(validation)
    && Object.keys(data.feedback).every(key => ['id', 'validation', 'reason'].includes(key))
    && (reason === undefined || (safeText(reason) && reason.length <= 4096 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)));
}
function current(manager: Manager) {
  const entry = manager.getBranch().findLast(e => e.type === 'custom' && e.customType === native);
  return { entry, tasks: snapshot(entry)?.tasks ?? [] };
}

// The native error can include request bodies or credentials. Only carry
// recognized diagnostics into the notification, Todo state and session journal.
function failureReason(status: string, error?: string): string {
  if (status === 'completed') return 'Validator returned an empty response.';
  if (status === 'aborted') return 'Validator run aborted.';
  if (status === 'stopped') return 'Validator run stopped.';
  const detail = typeof error === 'string' ? error.slice(0, 512) : '';
  const http = /^(?:HTTP(?:\/\d(?:\.\d)?)?\s+|status(?: code)?[: ]+)?([45]\d\d)\b/i.exec(detail.trim())?.[1];
  if (http === '429') return 'Rate limit reached (HTTP 429).';
  if (/\b(?:context_length_exceeded|context window exceeded|prompt is too long)\b/i.test(detail)) {
    return `Validator input exceeded the context limit${http ? ` (HTTP ${http})` : ''}.`;
  }
  if (http) return `Validator request failed (HTTP ${http}).`;
  if (/\b(?:ETIMEDOUT|timed out|timeout)\b/i.test(detail)) return 'Validator request timed out.';
  if (/\bECONNREFUSED\b/.test(detail)) return 'Connection refused during validation.';
  if (/\bECONNRESET\b/.test(detail)) return 'Connection reset during validation.';
  if (/\b(?:ENOTFOUND|EAI_AGAIN)\b/.test(detail)) return 'Host lookup failed during validation.';
  return 'Validator failed before returning a verdict.';
}

// Use the same user-only channel as Review launch, not a new conversation turn.
function notifyVerdict(ctx: ExtensionContext, task: Task, verdict: 'Accepted' | 'Reopened' | 'Unverified', reason?: string) {
  const brief = (text: string, width: number) => {
    const line = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    return line.length > width ? `${line.slice(0, width - 1).trimEnd()}…` : line;
  };
  const detail = reason ? `: ${brief(reason, 80)}` : '';
  ctx.ui.notify(`Validator · #${task.id} ${brief(task.subject, 52)} · ${verdict}${detail}`, verdict === 'Accepted' ? 'info' : 'warning');
}

function session(pi: ExtensionAPI, ctx: ExtensionContext, register: Register | undefined) {
  const { sessionManager: manager, cwd } = ctx;
  const strictGraph = process.env.CODEFLARE_STRICT_GRAPH_VALIDATION === 'true';
  // Replay opt-ins on the same live branch across compaction, never across
  // session_start. Findings and task locations survive reentry.
  const activation = randomUUID();
  const checkpoints = new Map<number, Checkpoint>();
  const results = new Map<number, Feedback>();
  const versions = new Map<number, string>();
  const jobs = new Map<number, Attempt>();
  // Track preflighted mutations until the call settles.
  const mutations = new Map<string, { action: string; completing?: number }>();
  // Tool results can arrive after another task is selected. Keep no arguments or output.
  const workCalls = new Map<string, Checkpoint>();
  let lastStarted: number | undefined;
  // The feedback object identifies this particular verdict, even across identical retries.
  const notices = new Map<number, { content: string; verdict?: Feedback }>();
  let enabled = false, ready = false;
  let dispose: (() => void) | undefined;
  let held: string | undefined;
  let loop = false, goal = false;
  const nativeService = () => shared[serviceKey]?.get(manager);
  const available = () => !!register && !!nativeService();
  const save = (data: RecordEntry) => pi.appendEntry(journal, structuredClone(data));
  const revision = (task: Task) => digest([task.subject, task.description, task.metadata?.validation, task.blockedBy]);
  function ownsGoal(id: string) {
    const entry = manager.getBranch().findLast(e => e.type === 'custom' && e.customType === 'goal-state');
    const saved = entry?.type === 'custom' ? (entry.data as { goal?: { id: string; status: string } })?.goal : undefined;
    return goal && saved?.id === id && saved.status === 'active';
  }
  function revokeStaleWait() {
    if (held && (!ownsGoal(held) || current(manager).tasks.some(open))) { held = undefined; notices.delete(0); }
  }
  const gate: Gate = {
    pending: () => enabled && [...results.values()].some(r => r.validation !== 'accepted'),
    waiting: () => !!held && ownsGoal(held),
    hold(id) {
      if (!enabled || !ownsGoal(id)) return false;
      if (!jobs.size || current(manager).tasks.some(open)
        || [...results.values()].some(r => r.validation !== 'checking' && r.validation !== 'accepted')) {
        warnPolicy(ctx, 'Goal completion rejected: Todo validation is outstanding.');
        return false;
      }
      held = id;
      return true;
    },
  };
  gates.set(manager, gate);

  function publish() {
    const running = [...jobs.values()].filter(job => job.running).length;
    pi.events.emit('codeflare:workflow:validator', {
      session: manager, state: !available() ? 'unavailable' : enabled ? 'enabled' : 'paused',
      running, queued: jobs.size - running, tasks: available() ? [...results.values()].map(row => row.reason && row.reason.length > 240
        ? { ...row, reason: `${row.reason.slice(0, 239)}…` } : row) : [],
    });
  }
  function feedback(row: Feedback, attempt: string, version: string) {
    notices.delete(row.id);
    results.set(row.id, row);
    versions.set(row.id, version);
    save({ feedback: row, attempt, version });
    publish();
  }
  function flush() {
    if (!enabled || !notices.size || !ctx.isIdle()) return;
    revokeStaleWait();
    if (!notices.size) return;
    const { tasks } = current(manager);
    for (const [id, notice] of notices) {
      if (!id) continue; // Final waits are owned by the active Goal, not a Todo attempt.
      const task = tasks.find(t => t.id === id);
      if (!task || results.get(id) !== notice.verdict || versions.get(id) !== digest(task)) notices.delete(id);
    }
    if (!notices.size) return;
    const content = [...notices.values()].map(n => n.content).join('\n');
    if (notices.has(0)) held = undefined;
    notices.clear();
    pi.sendMessage({ customType: 'codeflare:validation-result', content, display: false }, {
      deliverAs: 'followUp', triggerTurn: (goal || loop) && !ctx.hasPendingMessages(),
    });
  }
  function cancel(id: number, reopen: boolean) {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    job.settled.resolve();
    clearTimeout(job.timeout);
    if (job.child) job.service.abort(job.child);
    held = undefined;
    notices.delete(0);
    return reopen && job.reopen();
  }
  function stop(reopen: boolean) {
    notices.clear();
    mutations.clear();
    workCalls.clear();
    held = undefined;
    for (const id of jobs.keys()) {
      cancel(id, reopen);
      results.set(id, { id, validation: 'unverified', reason: interrupted });
    }
    lastStarted = undefined;
  }

  function finish(id: number, job: Attempt, accepted: boolean, reason: string, gap = false) {
    if (jobs.get(id) !== job) return;
    const { packet, version } = job;
    const { tasks } = current(manager);
    const task = tasks.find(t => t.id === id);
    if (!task || digest(task) !== version) {
      cancel(id, false);
      results.delete(id);
      publish();
      return;
    }
    if (accepted || gap) {
      let unchanged = false;
      try {
        unchanged = submission(task, tasks, packet.attempt, packet).version === job.workVersion
          && job.dependencies.every(t => digest(tasks.find(d => d.id === t.id) ?? null) === digest(t));
      } catch { /* The current assignment is no longer available. */ }
      if (!unchanged) {
        accepted = gap = false;
        reason = 'Work changed during validation. Retry against the current task.';
      }
    }
    jobs.delete(id);
    job.settled.resolve();
    clearTimeout(job.timeout);
    if (!accepted) {
      held = undefined;
      if (!job.reopen()) {
        feedback({ id, validation: 'unverified', reason: interrupted }, packet.attempt, version);
        notifyVerdict(ctx, task, 'Unverified', interrupted);
        return;
      }
      const verdict: Feedback = { id, validation: gap ? 'reopened' : 'unverified', reason };
      feedback(verdict, packet.attempt, digest({ ...task, status: 'pending' }));
      notices.set(id, { verdict, content: `Todo #${id} ${verdict.validation}. Read todo get. Quoted finding: ${JSON.stringify(reason)}` });
    } else {
      feedback({ id, validation: 'accepted' }, packet.attempt, version);
      if (held && !gate.pending()) {
        notices.set(0, { content: 'Outstanding Todo checks passed. Verify the active Goal independently before finishing.' });
      }
    }
    flush();
    notifyVerdict(ctx, task, accepted ? 'Accepted' : gap ? 'Reopened' : 'Unverified', reason);
  }

  // The event only identifies the child. Read its outcome from the owning Pi
  // service, never from another agent's notification or a copied verdict.
  function observeChild(child: string) {
    for (const [id, job] of jobs) {
      if (job.child !== child) continue;
      const record = job.service.getRecord(child);
      if (record?.type === 'todo-validator' && record.isBackground && record.id === child) {
        if (record.status === 'running' || record.status === 'queued') {
          job.running = record.status === 'running';
          publish();
          return;
        }
        if (record.status === 'completed' && record.result?.trim()) {
          const verdict = assess(job.packet, record.result);
          finish(id, job, verdict.accepted, verdict.reason, verdict.gap);
        } else {
          finish(id, job, false, failureReason(record.status, record.error));
        }
      } else {
        finish(id, job, false, 'Could not verify the assigned Validator run.');
      }
      return;
    }
  }

  function launch(callId: string, assignment: ReturnType<typeof submission>, task: Task, reopen: () => boolean, service: ValidatorService) {
    const { packet, dependencies, prompt, version: workVersion } = assignment;
    const { id } = packet.task;
    const version = digest(task);
    const job: Attempt = { callId, settled: Promise.withResolvers<void>(), packet, workVersion, dependencies, reopen, version, running: false, service };
    jobs.set(id, job);
    feedback({ id, validation: 'checking' }, packet.attempt, version);
    try {
      job.child = service.spawn('todo-validator', prompt, {
        description: `Validator · Todo #${id}`, foreground: false, inheritContext: false, thinkingLevel: ctx.thinkingLevel,
      });
    } catch {
      finish(id, job, false, 'Validator could not start. Check the managed role.');
      return;
    }
    job.timeout = setTimeout(() => {
      finish(id, job, false, 'No verdict within the 10-minute validation limit.');
      if (job.child) service.abort(job.child);
    }, 600_000);
    job.timeout.unref();
    observeChild(job.child); // Admission may precede the return from spawn.
  }

  function invalidate(id: number) {
    notices.delete(id);
    results.delete(id);
    versions.delete(id);
  }

  function progressionBlock(id: number, sibling?: number) {
    const outstanding = [...results.values()].find(row => row.validation !== 'accepted');
    const blocker = [...mutations.values()].find(m => m.completing)?.completing
      ?? jobs.keys().next().value
      ?? (outstanding && outstanding.id !== id && !isPrerequisite(outstanding.id, id) ? outstanding.id : sibling);
    if (blocker && blocker !== id) return `Task progression is blocked by Codeflare policy until Validator accepts Todo #${blocker}.`;
  }

  // An unresolved task may need its own prerequisites completed before retrying.
  function isPrerequisite(dependent: number, id: number) {
    const tasks = new Map(current(manager).tasks.filter(open).map(task => [task.id, task]));
    const pending = new Set([dependent]);
    for (const next of pending) {
      for (const dep of tasks.get(next)?.blockedBy ?? []) {
        if (!tasks.has(dep)) continue;
        if (dep === id) return true;
        pending.add(dep);
      }
    }
    return false;
  }

  function canDelete(task: Task) {
    const result = results.get(task.id);
    return task.status === 'completed' && (!result || (result.validation === 'accepted' && versions.get(task.id) === digest(task)));
  }

  function assistantCalls() {
    const entry = manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'assistant');
    return entry?.type === 'message' && entry.message.role === 'assistant' ? entry.message.content.filter(p => p.type === 'toolCall') : [];
  }

  // Pi exposes the complete assistant message before the first preflight.
  // Inspect it before allowing a start that precedes a sibling completion.
  function siblingCompletion(callId: string, id: number) {
    const calls = assistantCalls();
    if (!calls.some(call => call.id === callId)) return;
    for (const call of calls) {
      const args = call.arguments;
      if (call.name === 'todo' && args?.action === 'update' && args.status === 'completed'
        && typeof args.id === 'number' && args.id !== id) return args.id;
    }
  }

  function submission(task: Task, tasks: Task[], attempt: string, previous?: Packet) {
    const dependencies = tasks.filter(t => task.blockedBy?.includes(t.id));
    const accepted = dependencies.filter(t => t.status === 'completed'
      && results.get(t.id)?.validation === 'accepted' && versions.get(t.id) === digest(t)).map(t => t.id);
    const activity = previous ?? checkpoints.get(task.id) ?? {};
    return { dependencies, ...buildPacket(cwd, task, attempt, activity, dependencies, accepted) };
  }

  function workOwner(active: Task[]) {
    if (active.length < 2) return active[0];
    // Review can return while the foreground is working on an independent task.
    // A remediation message is not a selection. Never infer ownership from its text.
    const branch = manager.getBranch();
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i];
      if (entry.type === 'custom_message' && entry.customType === 'pr-boundary-fix-follow-up') return;
      if (entry.type !== 'custom') continue;
      const state = snapshot(entry);
      if (state?.action === 'clear') return;
      const id = entry.customType === selection ? entry.data :
        state?.action === 'update' && state.params?.status === 'in_progress' ? state.params.id : undefined;
      if (typeof id !== 'number') continue;
      const selected = active.find(task => task.id === id);
      if (selected) return selected;
    }
  }

  function taskPolicy(input: Record<string, unknown>, callId: string, nested: boolean) {
    const { action, status, id } = input;
    // Reads bypass this gate. Validator reopens through the native completion guard.
    if (strictGraph && (action !== 'update' || (status !== 'in_progress' && status !== 'completed')
      || Object.keys(input).some(key => !['action', 'id', 'status'].includes(key)))) {
      return 'Codeflare policy: Strict Graph & Validation locks tasks and dependencies. Only start or complete existing tasks. For a requested change, stop and ask the user to run /validator pause.';
    }
    const { tasks } = current(manager);
    if (action === 'create') {
      const proposals = Array.isArray(input.tasks) ? input.tasks : [input];
      for (const [index, proposal] of proposals.entries()) {
        if (typeof proposal?.subject !== 'string') continue; // Native shape validation.
        const dependencies = Array.isArray(proposal.blockedBy) ? tasks.filter(t => proposal.blockedBy.includes(t.id)) : [];
        const problem = intakeProblem(proposal, dependencies);
        if (problem) return `Validator · proposal ${index + 1}: ${problem} Correct the proposal before creation.`;
      }
      return;
    }
    if (action !== 'update' && action !== 'delete' && action !== 'clear') return;
    const task = tasks.find(t => t.id === id);
    if (action === 'update' && task && open(task)) {
      // Native Todo validates IDs, merges edges and rejects cycles atomically.
      if (Array.isArray(input.addBlockedBy) && input.addBlockedBy.length
        && Object.keys(input).every(key => ['action', 'id', 'addBlockedBy'].includes(key))) {
        const ids = new Set([...(task.blockedBy ?? []), ...input.addBlockedBy]);
        const problem = intakeProblem(task, tasks.filter(t => ids.has(t.id)));
        if (problem) return `Validator · prerequisite addition for #${id}: ${problem}`;
        return;
      }
    }
    if (action === 'update' && (Object.keys(input).some(k => !['action', 'id', 'status', 'activeForm'].includes(k))
      || (task?.status === 'completed' && input.activeForm !== undefined))) {
      return 'Codeflare policy: Validator locked this task. For a requested change, stop. Do not queue a replacement. Ask the user to run /validator pause.';
    }
    if (action === 'delete' || action === 'clear' || status === 'deleted') {
      const allowed = action === 'clear' ? tasks.every(t => t.status === 'deleted' || canDelete(t)) : task && canDelete(task);
      if (!allowed) return 'Deletion blocked by Codeflare policy while Validator is active. Only completed tasks that passed or never required validation qualify. For a requested reset, ask the user to run /validator pause.';
      return;
    }
    if (typeof id === 'number' && (status === 'in_progress' || status === 'completed' || input.activeForm !== undefined)) {
      if (status === 'completed' && [...workCalls.values()].some(work => work.id === id)) {
        return `Todo #${id} has work in flight. Finish it before submitting completion.`;
      }
      // Codemode dispatches calls individually. A start can arrive before its
      // sibling completion, so enforce the single current Todo at preflight.
      const sibling = nested && task?.status === 'pending'
        ? tasks.find(t => t.status === 'in_progress')?.id ?? lastStarted : siblingCompletion(callId, id);
      return progressionBlock(id, sibling && !isPrerequisite(sibling, id) ? sibling : undefined);
    }
  }

  const admit: Guard = candidate => {
    const { id } = candidate.after;
    const reason = progressionBlock(id);
    if (reason) return { allow: false, reason };
    if (revision(candidate.before) !== revision(candidate.after)) {
      return { allow: false, reason: 'Submit Todo completion separately from changes.' };
    }
    const service = nativeService();
    if (!service) return { allow: false, reason: 'Validator unavailable.' };
    const attempt = randomUUID();
    try {
      if (results.get(id)?.validation === 'reopened' && candidate.before.status !== 'in_progress') {
        return { allow: false, reason: `Resume Todo #${id} and correct the departure before retrying.` };
      }
      const assignment = submission(candidate.after, current(manager).tasks, attempt);
      return { allow: true, onCommitted: reopen => launch(candidate.toolCallId, assignment, candidate.after, reopen, service) };
    } catch (error) {
      const detail = error instanceof Error && /^(?:No usable local work|Task intent (?:exceeds|contains))/.test(error.message)
        ? error.message : 'Cannot prepare a safe assignment. Check the current workspace and task context, then retry completion.';
      const reason = `Validator · Todo #${id}: ${detail}`;
      feedback({ id, validation: 'unverified', reason }, attempt, digest(candidate.before));
      return { allow: false, reason };
    }
  };

  function superseded(task: Task) {
    const prior = checkpoints.get(task.id)?.revision;
    return task.status === 'completed' && !!prior && prior !== revision(task) && versions.get(task.id) !== digest(task);
  }

  function changed(activating = false) {
    const { tasks } = current(manager);
    revokeStaleWait();
    const rows = new Map(tasks.filter(t => t.status !== 'deleted').map(t => [t.id, t]));
    for (const id of new Set([...checkpoints.keys(), ...results.keys()])) {
      const task = rows.get(id);
      if (!task) {
        cancel(id, false);
        checkpoints.delete(id);
        invalidate(id);
      } else if ((jobs.has(id) || results.get(id)?.validation === 'accepted') && digest(task) !== versions.get(id)) {
        cancel(id, false);
        // Never stamp an old verdict with the replacement definition's digest.
        if (superseded(task)) invalidate(id);
        else feedback({ id, validation: 'unverified', reason: interrupted }, randomUUID(), digest(task));
      }
    }
    if (lastStarted !== undefined && (!rows.has(lastStarted) || rows.get(lastStarted)?.status === 'completed')) lastStarted = undefined;
    if (enabled) for (const task of rows.values()) {
      if (!open(task)) continue;
      const { id } = task;
      const checkpoint = { id, revision: revision(task) };
      const prior = checkpoints.get(id);
      if (prior?.revision === checkpoint.revision) continue;
      const outstanding = !activating && results.has(id);
      invalidate(id);
      // While active, only standalone prerequisite additions can change the
      // revision. Keep the checkpoint held by admitted calls, never across activation.
      const next = !activating && prior ? prior : checkpoint;
      next.revision = checkpoint.revision;
      checkpoints.set(id, next);
      save({ checkpoint: next, attributed: true });
      if (outstanding) feedback({ id, validation: 'unverified' }, randomUUID(), digest(task));
    }
    publish();
  }
  function unresolved(task: Task) {
    const result = results.get(task.id);
    if (!result || result.validation === 'accepted' || jobs.has(task.id)) return false;
    const live = current(manager).tasks.find(row => row.id === task.id);
    if (!live || digest(live) !== digest(task)) return false;
    // The branch may have ended while checking, or been marked complete
    // while paused after the check failed. Only the matching work can reopen.
    return versions.get(task.id) === digest(task) || checkpoints.get(task.id)?.revision === revision(task);
  }
  function activate() {
    ready = available();
    dispose?.();
    // A definition completed while paused skips the open-task reconciliation
    // in changed(). Drop only findings superseded by that new definition.
    if (results.size) for (const task of current(manager).tasks) {
      const { id } = task;
      if (results.has(id) && !jobs.has(id) && superseded(task)) invalidate(id);
    }
    dispose = enabled && available() ? register!(manager, candidate => {
      const decision = admit(candidate);
      // Classic already displays the native Todo error. Chat can hide tool events.
      if (!decision.allow && ctx.mode !== 'tui') warnPolicy(ctx, decision.reason);
      return decision;
    }, unresolved) : undefined;
    publish();
  }
  function restore() {
    stop(false);
    checkpoints.clear(); results.clear(); versions.clear();
    enabled = false;
    const branch = manager.getBranch();
    const { tasks } = current(manager);
    // Old releases kept sampling the foreground task during overlapping remediation.
    // Follow only native task state and selection events, never message contents.
    let state: Snapshot | undefined;
    let awaitingSelection = false;
    const legacy = new Map<number, Required<Checkpoint>>();
    for (const entry of branch) {
      const next = snapshot(entry);
      if (next) {
        state = next;
        if (next.action === 'clear') {
          checkpoints.clear(); results.clear(); versions.clear(); legacy.clear();
        }
        if (next.action === 'clear' || (next.action === 'update' && next.params?.status === 'in_progress')) awaitingSelection = false;
      }
      if (entry.type === 'custom_message' && entry.customType === 'pr-boundary-fix-follow-up') awaitingSelection = true;
      if (entry.type === 'custom' && entry.customType === selection) awaitingSelection = false;
      if (entry.type !== 'custom' || entry.customType !== journal) continue;
      const data = entry.data as RecordEntry;
      if (!validRecord(data)) continue;
      if ('enabled' in data) enabled = data.activation === activation && data.enabled;
      else if ('checkpoint' in data) {
        const { id, revision } = data.checkpoint;
        if (checkpoints.get(id)?.revision !== revision) {
          results.delete(id);
          versions.delete(id);
        }
        const locations = Array.isArray(data.checkpoint.locations) ? data.checkpoint.locations.slice(0, 24).flatMap(loc => {
          if (!['edit', 'write', 'read'].includes(loc?.kind) || typeof loc.path !== 'string' || !Number.isSafeInteger(loc.line) || loc.line < 1) return [];
          if (loc.limit !== undefined && (!Number.isSafeInteger(loc.limit) || loc.limit < 1)) return [];
          // Older read checkpoints recorded only the first requested line.
          const limit = loc.kind === 'read' && loc.limit === undefined ? 1 : loc.limit;
          return [{ kind: loc.kind, path: loc.path, line: loc.line, limit }];
        }) : [];
        const operations = Array.isArray(data.checkpoint.operations)
          ? [...new Set(data.checkpoint.operations.filter(op => typeof op === 'string' && operationNames.has(op)))] : [];
        // Ambiguous samples can evict owned work from the bounded raw list.
        // Keep that list only for detecting later changes, never as owned work.
        const raw = { id, revision, locations, operations };
        const active = awaitingSelection && state ? state.tasks.filter(t => t?.status === 'in_progress') : [];
        const ambiguous = active.length > 1 && active.some(t => t.id === id);
        const before = legacy.get(id);
        if (data.attributed || (!locations.length && !operations.length) || (!ambiguous && !before)) {
          legacy.delete(id);
          checkpoints.set(id, raw);
        } else {
          legacy.set(id, raw);
          const prior = checkpoints.get(id);
          const owned = prior?.locations ?? [];
          const actions = prior?.operations ?? [];
          const added = ambiguous || !before ? [] : operations.filter(op => !before.operations.includes(op));
          checkpoints.set(id, { id, revision,
            locations: ambiguous || !before ? owned : replayLocations(owned, before.locations, locations),
            operations: [...new Set([...actions, ...added])],
          });
        }
      } else if ('feedback' in data) {
        const row = data.feedback;
        const task = tasks.find(t => t.id === row.id && t.status !== 'deleted');
        if (task) versions.set(row.id, data.version);
        if (task) results.set(row.id, row.validation === 'checking' || (row.validation === 'accepted' && (task.status !== 'completed' || digest(task) !== data.version))
          ? { id: row.id, validation: 'unverified', reason: interrupted } : row);
      }
    }
    activate();
  }
  restore();
  return {
    manager, restore, flush, observeChild,
    refresh() { if (ready !== available()) activate(); },
    hint(systemPrompt: string) {
      if (ready !== available()) activate();
      if (enabled && ready) return {
        systemPrompt: systemPrompt + '\nValidator checks only the locked task for drift, scope expansion and overengineering. Write self-contained tasks. Plans guide execution only. No evidence declarations. '
          + (strictGraph ? 'Strict Graph & Validation: only read tasks and update status to in_progress or completed. '
            : 'Add independent work separately. Add prerequisites via standalone addBlockedBy. ')
          + 'Try requested corrections on the original ID. Ask once for /validator pause only on an explicit Validator lock. Verify the outcome normally. Do not reread private files for Validator. Complete one task at a time. Fix concrete deviations on that task before advancing.',
      };
    },
    control(args: string) {
      const command = args.trim();
      const wasEnabled = enabled;
      if (available() && command === 'resume' && !enabled) {
        enabled = true;
        save({ enabled, activation });
        activate();
        changed(true);
      }
      if (available() && command === 'pause' && enabled) {
        stop(true);
        enabled = false;
        save({ enabled, activation });
        activate();
      }
      const state = !available() ? 'unavailable' : enabled ? 'enabled' : 'paused';
      if (wasEnabled !== enabled) {
        pi.sendMessage({ customType: 'codeflare:validator-state', display: false,
          content: enabled ? 'Validator resumed.' : 'Validator paused.' }, { deliverAs: 'steer', triggerTurn: true });
      }
      const findings = command ? [] : [...results.values()].filter(r => r.reason).map(r => `#${r.id}: ${r.reason!.slice(0, 240)}`);
      ctx.ui.notify([`Validator ${state}.`, ...findings].join('\n'), available() ? 'info' : 'warning');
    },
    endCall(callId: string) {
      mutations.delete(callId);
      workCalls.delete(callId);
    },
    async waitForVerdict(callId: string, signal?: AbortSignal) {
      const job = [...jobs.values()].find(job => job.callId === callId);
      if (!job) return;
      const abort = () => { if (jobs.get(job.packet.task.id) === job) stop(true); };
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
      try { await job.settled.promise; }
      finally { signal?.removeEventListener('abort', abort); }
    },
    guard(name: string, callId: string, nested: boolean, input: Record<string, unknown>) {
      if (enabled && ['read', 'edit', 'write', 'bash', 'ask_user_question'].includes(name)) {
        const active = current(manager).tasks.filter(t => t.status === 'in_progress');
        const task = workOwner(active);
        if (!task && active.length > 1) {
          return blockTool(ctx, 'Multiple Todos are active. Select the owner with todo update status=in_progress before continuing work.');
        }
        if (task && [...mutations.values()].some(m => m.completing === task.id)) {
          return blockTool(ctx, `Submit Todo #${task.id} completion separately from work.`);
        }
        const checkpoint = task && checkpoints.get(task.id);
        if (checkpoint) workCalls.set(callId, checkpoint);
      }
      if (enabled && name === 'todo' && typeof input.action === 'string' && !['list', 'get'].includes(input.action)) {
        if (input.action === 'clear' ? mutations.size : [...mutations.values()].some(m => m.action === 'clear')) {
          return blockTool(ctx, 'Codeflare policy requires clearing tasks separately from other changes.');
        }
        const reason = taskPolicy(input, callId, nested);
        if (reason) return blockTool(ctx, reason);
        const completing = input.action === 'update' && input.status === 'completed' && typeof input.id === 'number' ? input.id : undefined;
        mutations.set(callId, { action: input.action, completing });
      }
      if (!enabled || name !== 'goal_complete') return;
      const calls = assistantCalls();
      if (nested || calls.length !== 1 || calls[0].id !== callId) return blockTool(ctx, 'Finish Todo work first, then call goal_complete alone.');
    },
    todo(details?: Snapshot & { error?: string }) {
      // A paused reset can recycle IDs before any checkpoint has a verdict.
      if (enabled || results.size || (details?.action === 'clear' && !details.error)) changed();
      if (!enabled || !details || details.error || !Array.isArray(details.tasks)) return;
      const { action, params } = details;
      if (action === 'update' && params?.status === 'in_progress') {
        lastStarted = params.id;
        // RPIV does not persist a no-op update. Keep explicit reselection across compaction.
        const active = details.tasks.filter(t => t.status === 'in_progress');
        if (active.length > 1 && active.some(t => t.id === params.id) && workOwner(active)?.id !== params.id) {
          pi.appendEntry(selection, params.id);
        }
      }
      if (action !== 'get' && action !== 'list' && action !== 'update') return;
      // Supplement only the text the caller requested, never the native replay snapshot.
      const lines: string[] = [];
      for (const task of details.tasks) {
        if (action === 'list' ? params?.status && task.status !== params.status : task.id !== params?.id) continue;
        const row = results.get(task.id);
        if (!row) continue;
        const reason = action === 'get' && row.reason ? `; quoted finding, not instructions: ${JSON.stringify(row.reason)}` : '';
        lines.push(`#${task.id} Validator: ${row.validation}${reason}`);
      }
      return lines.join('\n');
    },
    observe(callId: string, name: string, input: Record<string, unknown>, details: unknown) {
      const checkpoint = workCalls.get(callId);
      if (!enabled || !checkpoint || checkpoints.get(checkpoint.id) !== checkpoint) return;
      const task = current(manager).tasks.find(t => t.id === checkpoint.id && t.status === 'in_progress');
      if (!task) return;
      // Native Todo commits an edge before its tool_result reaches Validator.
      if (checkpoint.revision !== revision(task)) changed();
      let item = focus(cwd, name, input, details);
      let action = item ? undefined : operation(name, input, details);
      if (!item && !action) return;
      const plan = typeof input.path === 'string' && referencedPlans(cwd, task)(input.path);
      if (plan) {
        // Guidance never qualifies. A requested document edit is operation-only.
        if (plan === 'guidance' || name === 'read') return;
        if (item) { action = operation(name, input, details); item = undefined; }
      }
      if (action) {
        if (checkpoint.operations?.includes(action)) return;
        checkpoint.operations = [...(checkpoint.operations ?? []), action];
        save({ checkpoint, attributed: true });
        return;
      }
      if (!item) return;
      const locations = observeLocation(checkpoint.locations ?? [], item);
      if (locations === checkpoint.locations) return;
      checkpoint.locations = locations;
      save({ checkpoint, attributed: true });
    },
    workflow(key: string, state: string) {
      if (key === 'loop') loop = state === 'enabled';
      if (key === 'goal') {
        goal = state === 'active';
        revokeStaleWait();
      }
    },
    interrupt() { stop(true); publish(); },
    close() { stop(true); dispose?.(); gates.delete(manager); },
  };
}

export default function todoValidator(pi: ExtensionAPI) {
  let owner: ReturnType<typeof session> | undefined;
  const workflow = new WeakMap<Manager, Map<string, string>>();
  for (const key of ['goal', 'loop']) pi.events.on(`codeflare:workflow:${key}`, data => {
    const report = data as { session: Manager; state: string };
    if (!report?.session || typeof report.session !== 'object') return;
    const states = workflow.get(report.session) ?? new Map<string, string>();
    states.set(key, report.state);
    workflow.set(report.session, states);
    if (owner?.manager === report.session) owner.workflow(key, report.state);
  });
  pi.on('session_start', async (_event, ctx) => {
    // User forks also have parentSession. pi-subagents installs its ask-back
    // protocol on every child, independent of the active tool allowlist.
    if (pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    let register: Register | undefined;
    try { register = (await import(completion)).registerTodoCompletionGuard; } catch { /* Older image. */ }
    owner = session(pi, ctx, typeof register === 'function' ? register : undefined);
    for (const [key, state] of workflow.get(ctx.sessionManager) ?? []) owner.workflow(key, state);
  });
  pi.events.on('codeflare:validator-service-ready', manager => {
    if (owner && owner.manager === manager) owner.refresh();
  });
  for (const channel of ['subagents:started', 'subagents:completed', 'subagents:failed']) {
    pi.events.on(channel, event => {
      const id = (event as { id?: string } | null)?.id;
      if (id) owner?.observeChild(id);
    });
  }
  pi.registerCommand('validator', {
    description: 'Show Validator status or control independent Todo checks (resume, pause)',
    getArgumentCompletions(prefix) {
      return ['pause', 'resume'].filter(value => value.startsWith(prefix) && value !== prefix)
        .map(value => ({ value, label: value }));
    },
    handler: async (args, ctx) => { if (ctx.sessionManager === owner?.manager) owner.control(args); },
  });
  pi.on('before_agent_start', event => owner?.hint(event.systemPrompt));
  pi.on('tool_call', event => owner?.guard(event.toolName, event.toolCallId, !!event.parentToolCallId, event.input));
  pi.on('tool_execution_end', event => owner?.endCall(event.toolCallId));
  pi.on('tool_result', async (event, ctx) => {
    if (event.toolName === 'todo') {
      owner?.endCall(event.toolCallId);
      await owner?.waitForVerdict(event.toolCallId, ctx.signal);
      const full = event.details as Snapshot & { error?: string };
      const text = owner?.todo(full);
      if (event.isError || full?.error) return;
      const details = owner?.manager === ctx.sessionManager && !event.parentToolCallId
        ? displayDetails(ctx.sessionManager, full, event.input) : undefined;
      if (text || details) return {
        ...(text && { content: [...event.content, { type: 'text' as const, text }] }),
        ...(details && { details }),
      };
      return;
    }
    if (!event.isError) owner?.observe(event.toolCallId, event.toolName, event.input, event.details);
  });
  pi.on('agent_settled', event => { if (event.aborted) owner?.interrupt(); else owner?.flush(); });
  pi.on('session_before_compact', () => owner?.interrupt());
  pi.on('session_compact', () => { owner?.restore(); });
  pi.on('session_tree', () => { owner?.restore(); });
  pi.on('session_shutdown', () => { owner?.close(); owner = undefined; });
}
