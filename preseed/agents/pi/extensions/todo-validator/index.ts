import { createHash, randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';
import { questionnaireDecisions } from '../questionnaire-timeout-authorization.ts';
import { evaluate } from './agent.ts';
import { evidenceProblem, readableContract, buildPacket, captureBaseline, declaredTask, evidenceCurrent, mergedCriteria, proofIdentity, safeReplacement, safeText, type Baseline, type Candidate, type Packet, type ObservedReceipt, type Task } from './packet.ts';

const journal = 'codeflare:todo-validation';
const decisionType = 'codeflare:todo-questionnaire';
const unresolvedType = 'codeflare:todo-unresolved-choice';
const native = 'rpiv-todo-state';
const reducer = '../../npm/node_modules/@juicesharp/rpiv-todo/state/state-reducer.ts';
const completion = '../../npm/node_modules/@juicesharp/rpiv-todo/completion.ts';
const queueKey = Symbol.for('codeflare.pi.validatorQueue');
const gateKey = Symbol.for('codeflare.pi.validatorGate');
type Manager = ExtensionContext['sessionManager'];
type Gate = { pending(): boolean; hold(goal: string): boolean; waiting(): boolean };
type Schedule = (run: () => Promise<void>) => Promise<void>;
type Guard = (candidate: Candidate) => { allow: false; reason: string } | { allow: true; onCommitted(reopen: () => boolean): void };
type ApplyUpdate = (state: { tasks: Task[]; nextId: number }, action: 'update', params: Record<string, unknown>) => { op: { kind: string } };
type Register = (manager: Manager, guard: Guard) => () => void;
const shared = globalThis as typeof globalThis & { [queueKey]?: WeakMap<Manager, Schedule>; [gateKey]?: WeakMap<Manager, Gate> };
const gates = shared[gateKey] ??= new WeakMap<Manager, Gate>();

type Feedback = { id: number; validation: 'checking' | 'accepted' | 'reopened' | 'unverified'; reason?: string };
// References into this branch, not copies of user messages, commands or file bodies.
type Binding = {
  id: number; source: string; inputs: string[]; updates: string[];
  baseline?: Baseline; repair?: number; withheldRepair?: number; ambiguous?: boolean; contextual?: string[];
};
type RecordEntry = { enabled: boolean; activation: string } | { binding: Binding } | { feedback: Feedback; attempt: string; version: string };
type Attempt = { packet: Packet; version: string; reopen(): boolean; abort: AbortController; running: boolean };
type Snapshot = { tasks: Task[]; action: string; nextId: number };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const open = (task: Task) => task.status === 'in_progress' || task.status === 'pending';
const interrupted = 'Validation interrupted. Reread the task and rerun its checks.';

function snapshot(entry?: SessionEntry): Snapshot | undefined {
  if (entry?.type !== 'custom' || entry.customType !== native) return;
  const data = entry.data as Snapshot;
  if (Number.isSafeInteger(data?.nextId) && Array.isArray(data.tasks)) return data;
}
function userText(entry?: SessionEntry): string | undefined {
  if (entry?.type !== 'message' || entry.message.role !== 'user') return;
  const parts = entry.message.content;
  return typeof parts === 'string' ? parts : parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
}
function instruction(entry?: SessionEntry) {
  const text = userText(entry);
  return text && safeText(text) ? text : undefined;
}
function validRecord(data: RecordEntry) {
  if (!data || typeof data !== 'object') return false;
  if ('enabled' in data) return typeof data.enabled === 'boolean' && typeof data.activation === 'string';
  if ('binding' in data) {
    const b = data.binding;
    return Number.isSafeInteger(b?.id) && typeof b.source === 'string' && [b.inputs, b.updates].every(refs =>
      Array.isArray(refs) && refs.every(ref => typeof ref === 'string'))
      && (b.repair === undefined || (Number.isSafeInteger(b.repair) && b.repair >= 0 && b.repair < b.updates.length))
      && (b.withheldRepair === undefined || (Number.isSafeInteger(b.withheldRepair) && b.withheldRepair >= 0 && b.withheldRepair < b.updates.length))
      && (b.contextual === undefined || (Array.isArray(b.contextual) && b.contextual.every(ref => b.inputs.includes(ref))))
      && (b.ambiguous === undefined || typeof b.ambiguous === 'boolean');
  }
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

function session(pi: ExtensionAPI, ctx: ExtensionContext, register: Register | undefined, applyUpdate?: ApplyUpdate) {
  const { sessionManager: manager, cwd } = ctx;
  // Replay opt-ins on the same live branch across compaction, never across
  // session_start. Findings and task bindings have a longer lifetime.
  const activation = randomUUID();
  const bindings = new Map<number, Binding>();
  const results = new Map<number, Feedback>();
  const versions = new Map<number, string>();
  const jobs = new Map<number, Attempt>();
  const proof = new Map<number, Map<string, ObservedReceipt>>();
  // The feedback object identifies this particular verdict, even across identical retries.
  const notices = new Map<number, { content: string; verdict?: Feedback }>();
  // Authenticated user events are evidence, never task-routing commands.
  const userInputs = new Map<string, { unsupported: boolean }>();
  let enabled = false, ready = false;
  let dispose: (() => void) | undefined;
  let held: string | undefined;
  let loop = false, goal = false;
  let pendingInput: { hash: string; length: number; images: boolean } | undefined;
  const queue = () => shared[queueKey]?.get(manager);
  const available = () => !!register && !!queue();
  const save = (data: RecordEntry) => pi.appendEntry(journal, structuredClone(data));
  const taskAt = (ref: string, id: number) => snapshot(manager.getEntry(ref))?.tasks.find(t => t.id === id);
  // Resolve the same history for check observation and completion. Admission
  // additionally requires every reference to be on the current branch.
  function declarations(binding: Binding, branch?: Map<string, SessionEntry>) {
    const read = (ref: string) => {
      const entry = branch ? branch.get(ref) : manager.getEntry(ref);
      const task = snapshot(entry)?.tasks.find(t => t.id === binding.id);
      if (!task) throw new Error('Missing task history');
      return task;
    };
    const original = read(binding.source);
    const amendments = binding.updates.map(read);
    return { original, amendments };
  }
  function ownsGoal(id: string) {
    const entry = manager.getBranch().findLast(e => e.type === 'custom' && e.customType === 'goal-state');
    const saved = entry?.type === 'custom' ? (entry.data as { goal?: { id: string; status: string } })?.goal : undefined;
    return goal && saved?.id === id && saved.status === 'active';
  }
  function revokeStaleWait() {
    if (held && !ownsGoal(held)) { held = undefined; notices.delete(0); }
  }
  const gate: Gate = {
    pending: () => enabled && [...results.values()].some(r => r.validation !== 'accepted'),
    waiting: () => !!held && ownsGoal(held),
    hold(id) {
      if (!enabled || !jobs.size || !ownsGoal(id) || current(manager).tasks.some(open)
        || [...results.values()].some(r => r.validation !== 'checking' && r.validation !== 'accepted')) return false;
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
    job.abort.abort();
    held = undefined;
    notices.delete(0);
    return reopen && job.reopen();
  }
  function stop(reopen: boolean) {
    notices.clear();
    held = undefined;
    for (const id of jobs.keys()) {
      cancel(id, reopen);
      results.set(id, { id, validation: 'unverified', reason: interrupted });
    }
    proof.clear();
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
    if ((accepted || gap) && (!evidenceCurrent(packet) || packet.dependencies.some(t => digest(tasks.find(d => d.id === t.id) ?? null) !== digest(t)))) {
      accepted = false;
      gap = false;
      reason = 'Evidence changed during validation. Verify the current deliverable again.';
    }
    jobs.delete(id);
    job.abort.abort();
    if (!accepted) {
      held = undefined;
      if (!job.reopen()) {
        feedback({ id, validation: 'unverified', reason: interrupted }, packet.attempt, version);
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
  }

  function launch(packet: Packet, reopen: () => boolean, schedule: Schedule) {
    const { id } = packet.original;
    const version = digest(packet.candidate.after);
    const job: Attempt = { packet, reopen, version, running: false, abort: new AbortController() };
    const provider = { model: ctx.model, modelRegistry: ctx.modelRegistry, thinkingLevel: ctx.thinkingLevel };
    proof.delete(id);
    jobs.set(id, job);
    feedback({ id, validation: 'checking' }, packet.attempt, version);
    const timeout = setTimeout(() => finish(id, job, false, 'Validation timed out. Check the provider and rerun proof.'), 600_000);
    timeout.unref();
    job.abort.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    const failed = () => finish(id, job, false, 'Validation unavailable. Check the provider and rerun proof.');
    void schedule(async () => {
      if (jobs.get(id) !== job || schedule !== queue()) return;
      job.running = true;
      publish();
      const verdict = await evaluate(packet, provider, job.abort.signal);
      finish(id, job, verdict.accepted, verdict.reason, verdict.gap);
    }).then(() => { if (!job.running) failed(); }, failed);
  }

  const admit: Guard = candidate => {
    const { id } = candidate.after;
    if (revised(candidate.before, candidate.after)) {
      return { allow: false, reason: `Edit Todo #${id} separately, rerun its checks, then complete it.` };
    }
    const binding = bindings.get(id);
    const schedule = queue();
    const previous = results.get(id)?.reason;
    const receipts = [...(proof.get(id)?.values() ?? [])];
    const attempt = randomUUID();
    try {
      if (!schedule || !binding?.baseline) {
        if (previous) return { allow: false, reason: previous };
        throw new Error('Missing contract');
      }
      if (binding.ambiguous) {
        const reason = `Update Todo #${id} with a safe description of the requirement and rerun its checks.`;
        if (previous !== reason) feedback({ id, validation: 'unverified', reason }, attempt, digest(candidate.before));
        return { allow: false, reason };
      }
      const refs = new Map(manager.getBranch().map(e => [e.id, e]));
      const { original, amendments } = declarations(binding, refs);
      const dependencyIds = new Set([original, candidate.before, candidate.after].flatMap(t => t.blockedBy ?? []));
      const dependencies = current(manager).tasks.filter(task => dependencyIds.has(task.id));
      // RPIV marks a task completed before its independent review finishes.
      const acceptedDependencyIds = dependencies.filter(task => task.status === 'completed'
        && results.get(task.id)?.validation === 'accepted' && versions.get(task.id) === digest(task)).map(task => task.id);
      const instructions: string[] = [];
      const contextual: number[] = [];
      const decisions: NonNullable<Packet['decisions']> = [];
      for (const ref of binding.inputs) {
        const entry = refs.get(ref);
        if (entry?.type === 'custom' && entry.customType === decisionType) {
          for (const choice of entry.data as ReturnType<typeof questionnaireDecisions>) {
            decisions.push({ ...choice, after: instructions.length });
          }
        } else {
          if (binding.contextual?.includes(ref) || (instructions.length && [...bindings.values()].some(other =>
            other.id !== id && other.inputs.includes(ref)))) contextual.push(instructions.length);
          instructions.push(instruction(entry) ?? '');
        }
      }
      const packet = buildPacket({ cwd, attempt, candidate, original, amendments, previous, baseline: binding.baseline, repair: binding.repair,
        instructions, contextual, decisions, withheldRepair: binding.withheldRepair,
        dependencies, acceptedDependencyIds, receipts,
      });
      if (!packet.evidence.some(e => e.kind === 'receipt')) {
        const reason = 'No current proof. Rerun the declared checks while in progress.';
        if (!previous) feedback({ id, validation: 'unverified', reason }, attempt, digest(candidate.before));
        return { allow: false, reason };
      }
      return { allow: true, onCommitted: reopen => launch(packet, reopen, schedule) };
    } catch (error) {
      const reason = error instanceof Error && error.name === 'EvidenceError' ? error.message :
        'Supply task criteria, readable proof and a fresh successful result for every declared check while in progress.';
      if (previous !== reason) feedback({ id, validation: 'unverified', reason }, attempt, digest(candidate.before));
      return { allow: false, reason };
    }
  };

  function revised(prior: Task, task: Task) {
    return prior.subject !== task.subject || prior.description !== task.description
      || digest(prior.metadata?.validation ?? null) !== digest(task.metadata?.validation ?? null)
      || digest(prior.blockedBy ?? []) !== digest(task.blockedBy ?? []);
  }
  function optedIn(entry: SessionEntry) {
    if (entry.type !== 'custom' || entry.customType !== journal) return false;
    const data = entry.data as RecordEntry;
    return validRecord(data) && 'enabled' in data && data.enabled && data.activation === activation;
  }
  // Bind evidence only when a real Todo revision consumes it. Multiple tasks
  // written together can share evidence. Neither chat nor status transitions
  // edit a task, discard receipts or revoke an in-flight check.
  function attachEvidence(binding: Binding, ref: string) {
    let pending: SessionEntry[] = [];
    let consumed = false;
    let beforeCreationAndOptIn = true;
    const repairedAt = binding.withheldRepair === undefined ? undefined : binding.updates[binding.withheldRepair];
    let previous = new Map<number, Task>();
    for (const entry of manager.getBranch()) {
      if (entry.id === ref) break;
      if (entry.id === binding.source) beforeCreationAndOptIn = false;
      const state = snapshot(entry);
      if (state) {
        // This Todo already bound the safe inputs up to its repair. Do not
        // replay the withheld ones or discard later evidence for other Todos.
        if (state.action === 'clear' || entry.id === repairedAt) pending = [];
        if (state.action === 'create' || state.tasks.some(row => {
          const prior = previous.get(row.id);
          return prior && revised(prior, row);
        })) consumed = true;
        previous = new Map(state.tasks.map(row => [row.id, row]));
        continue;
      }
      // Only trim when opt-in precedes this Todo's creation. Once created,
      // pending corrections (including withheld input) belong to its next edit.
      if (beforeCreationAndOptIn && optedIn(entry)) {
        beforeCreationAndOptIn = false;
        pending = pending.filter(input => userInputs.has(input.id)).slice(-1);
      }
      const input = userInputs.get(entry.id);
      if (!input && !(entry.type === 'custom' && (entry.customType === decisionType || entry.customType === unresolvedType))) continue;
      if (consumed) pending = [];
      consumed = false;
      pending.push(entry);
    }
    for (const entry of pending) {
      if (binding.inputs.includes(entry.id)) continue;
      if (userInputs.get(entry.id)?.unsupported || (entry.type === 'custom' && entry.customType === unresolvedType)) {
        binding.ambiguous = true;
        continue;
      }
      binding.inputs.push(entry.id);
    }
  }
  function newBinding(id: number, source: string): Binding {
    const binding: Binding = { id, source, inputs: [], updates: [] };
    attachEvidence(binding, source);
    return binding;
  }
  function amend(binding: Binding, task: Task, ref: string) {
    const last = binding.updates.at(-1) ?? binding.source;
    if (last === ref) return false;
    const prior = taskAt(last, task.id);
    if (!prior || !revised(prior, task)) return false;
    binding.updates.push(ref);
    attachEvidence(binding, ref);
    if (binding.ambiguous) {
      try {
        const { original, amendments } = declarations(binding);
        const index = amendments.length - 1;
        if (safeReplacement(original, amendments, index)) {
          binding.withheldRepair = index;
          delete binding.ambiguous;
        }
      } catch { /* Incomplete history cannot establish a repair. */ }
    }
    return true;
  }
  // Opt-in can follow edits. Recover the creation row, not the latest snapshot.
  function creationBindings() {
    const history = new Map<number, Binding>();
    let next = 1;
    for (const entry of manager.getBranch()) {
      const state = snapshot(entry);
      if (!state) continue;
      if (state.action === 'clear') history.clear();
      for (const task of state.tasks) {
        const binding = history.get(task.id);
        const saved = bindings.get(task.id);
        // Resume from the exact saved revision, not merely the same numeric ID.
        // Replay all later amendments in order, even if the last one is a revert.
        if (saved && (saved.updates.at(-1) ?? saved.source) === entry.id) {
          history.set(task.id, structuredClone(saved));
        } else if (binding) amend(binding, task, entry.id);
        else if (state.action === 'create' && task.id >= next) history.set(task.id, newBinding(task.id, entry.id));
      }
      next = state.nextId;
    }
    return history;
  }
  function bindEvidence(binding: Binding) {
    const original = taskAt(binding.source, binding.id);
    if (!original) return;
    // Freeze the first usable declaration and retain all intermediate edits.
    // A repair can supply evidence, not substitute its own task or plan.
    for (const [index, ref] of [binding.source, ...binding.updates].entries()) {
      const row = taskAt(ref, binding.id);
      if (!row?.metadata?.validation) continue;
      try {
        binding.baseline = captureBaseline(cwd, declaredTask(original, row));
        if (index) binding.repair = index - 1;
        proof.delete(binding.id);
        return;
      } catch (error) {
        if (index === binding.updates.length) throw error;
      }
    }
  }
  function changed(existing?: Map<number, Binding>) {
    const { entry, tasks } = current(manager);
    if (!entry) return;
    const rows = new Map(tasks.filter(t => t.status !== 'deleted').map(t => [t.id, t]));
    for (const id of new Set([...bindings.keys(), ...results.keys()])) {
      const task = rows.get(id);
      if (!task) {
        cancel(id, false);
        bindings.delete(id); results.delete(id); versions.delete(id); proof.delete(id); notices.delete(id);
      } else if ((jobs.has(id) || results.get(id)?.validation === 'accepted') && digest(task) !== versions.get(id)) {
        cancel(id, false);
        feedback({ id, validation: 'unverified', reason: interrupted }, randomUUID(), digest(task));
      }
    }
    if (enabled) for (const task of rows.values()) {
      if (!open(task)) continue;
      const prior = bindings.get(task.id);
      const binding = existing ? existing.get(task.id) : prior ?? newBinding(task.id, entry.id);
      if (!binding) continue;
      if (existing) {
        if (prior?.baseline && prior.source === binding.source && prior.updates.length === binding.updates.length) continue;
      } else if (prior && !amend(binding, task, entry.id)) continue;
      proof.delete(task.id);
      if (!binding.baseline) {
        try { bindEvidence(binding); } catch { /* Retry only on a declared check. */ }
      }
      bindings.set(task.id, binding);
      save({ binding });
    }
    publish();
  }
  function rememberInput() {
    if (!pendingInput) return;
    const user = manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'user');
    if (user?.type !== 'message' || user.message.role !== 'user') return;
    const stored = userText(user)!;
    // Pi may append image processing hints even when it discards the image.
    // Match the original caption only; hints cannot identify a task or supply proof.
    const { length, hash, images } = pendingInput;
    const text = stored.slice(0, length);
    if (digest(text) !== hash || (stored !== text && !(images && stored.startsWith('\n\n', length)))) return;
    pendingInput = undefined;
    const parts = user.message.content;
    const unsupported = images || !safeText(text) || (Array.isArray(parts) && parts.some(part => part.type !== 'text'));
    if (!unsupported && !text.trim()) return;
    userInputs.set(user.id, { unsupported });
  }
  function rememberDecisions(input: unknown, details: unknown) {
    // A pause stops checks, not verified choices for the next task revision.
    if (!enabled && !manager.getBranch().some(optedIn)) return;
    for (const choice of questionnaireDecisions(input, details)) {
      if (safeText(choice.question) && safeText(choice.answer)) pi.appendEntry(decisionType, [choice]);
      else pi.appendEntry(unresolvedType, { ids: [] });
    }
  }
  function activate() {
    ready = available();
    dispose?.();
    dispose = enabled && available() ? register!(manager, admit) : undefined;
    publish();
  }
  function restore() {
    stop(false);
    bindings.clear(); results.clear(); versions.clear();
    pendingInput = undefined;
    enabled = false;
    const branch = manager.getBranch();
    const { tasks } = current(manager);
    for (const entry of branch) {
      if (snapshot(entry)?.action === 'clear') { bindings.clear(); results.clear(); }
      if (entry.type !== 'custom' || entry.customType !== journal) continue;
      const data = entry.data as RecordEntry;
      if (!validRecord(data)) continue;
      if ('enabled' in data) enabled = data.activation === activation && data.enabled;
      else if ('binding' in data) bindings.set(data.binding.id, structuredClone(data.binding));
      else if ('feedback' in data) {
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
    manager, restore, flush, rememberInput, rememberDecisions,
    refresh() { if (ready !== available()) activate(); },
    hint(systemPrompt: string) {
      if (ready !== available()) activate();
      if (enabled && ready) return {
        systemPrompt: systemPrompt + '\nTodo validation is on. Read ~/.pi/agent/skills/rpiv-todo/SKILL.md. Amend the same Todo, run its checks and continue other work while it is reviewed. Use todo get for findings.',
      };
    },
    control(args: string) {
      const command = args.trim();
      if (available() && (command === 'resume' || command === 'pause') && enabled !== (command === 'resume')) {
        stop(true);
        enabled = !enabled;
        save({ enabled, activation });
        activate();
        if (enabled) changed(creationBindings());
      }
      const state = !available() ? 'unavailable' : enabled ? 'enabled' : 'paused';
      const findings = command ? [] : [...results.values()].filter(r => r.reason).map(r => `#${r.id}: ${r.reason!.slice(0, 240)}`);
      ctx.ui.notify([`Validator ${state}.`, ...findings].join('\n'), available() ? 'info' : 'warning');
    },
    input(text: string, images: boolean) {
      pendingInput = { hash: digest(text), length: text.length, images };
    },
    guard(name: string, callId: string, nested: boolean, input: Record<string, unknown>) {
      rememberInput();
      if (enabled && name === 'todo' && input.action === 'update' && typeof input.id === 'number'
        && input.status !== 'completed' && input.metadata && typeof input.metadata === 'object' && 'validation' in input.metadata) {
        const binding = bindings.get(input.id);
        if (binding) try {
          const { original, amendments } = declarations(binding);
          mergedCriteria(original, amendments, { ...original, metadata: input.metadata as Task['metadata'] });
        } catch (error) { return { block: true, reason: evidenceProblem(error) }; }
      }
      // RPIV completion is one-way. Validate the edit against a pending copy
      // before spending the live attempt's exact-row reopen handle.
      if (enabled && name === 'todo' && input.action === 'update' && input.status === 'pending' && typeof input.id === 'number') {
        const job = jobs.get(input.id);
        if (!job || !applyUpdate) return;
        const state = snapshot(current(manager).entry);
        const row = state?.tasks.find(task => task.id === input.id);
        if (!state || !row || digest(row) !== job.version) return;
        const pending: Task = { ...row, status: 'pending' };
        const tasks = state.tasks.map(task => task === row ? pending : task);
        const { op } = applyUpdate({ tasks, nextId: state.nextId }, 'update', input);
        if (op.kind !== 'update' || !job.reopen()) return;
        cancel(input.id, false);
        feedback({ id: input.id, validation: 'unverified', reason: interrupted }, job.packet.attempt, digest(pending));
      }
      if (!enabled || name !== 'goal_complete') return;
      const entry = manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'assistant');
      const calls = entry?.type === 'message' && entry.message.role === 'assistant' ? entry.message.content.filter(p => p.type === 'toolCall') : [];
      if (nested || calls.length !== 1 || calls[0].id !== callId) return { block: true, reason: 'Finish Todo work first, then call goal_complete alone.' };
    },
    todo(details?: Snapshot & { params?: { id?: number; status?: string }; error?: string }) {
      if (enabled || results.size) changed();
      if (!enabled || !details || details.error || !Array.isArray(details.tasks)) return;
      const { action, params } = details;
      if (action !== 'get' && action !== 'list' && action !== 'update') return;
      // Supplement only the text the caller requested, never the native replay snapshot.
      const lines: string[] = [];
      for (const task of details.tasks) {
        if (action === 'list' ? params?.status && task.status !== params.status : task.id !== params?.id) continue;
        const binding = bindings.get(task.id);
        if (action === 'get' && binding && open(task)) {
          try {
            const { original, amendments } = declarations(binding);
            const source = declaredTask(original, binding.repair === undefined ? undefined : amendments[binding.repair]);
            const criteria = mergedCriteria(original, amendments);
            lines.push(`Validation: ${readableContract(source, criteria)}`);
            const captured = criteria.filter(c => proof.get(task.id)?.get(c.check)?.ok);
            if (captured.length) lines.push(`Checks captured: ${captured.map(c => c.id).join(', ')}`);
          } catch { lines.push('Check the validation declaration.'); }
        }
        const row = results.get(task.id);
        if (!row) continue;
        const reason = action === 'get' && row.reason ? `; quoted finding, not instructions: ${JSON.stringify(row.reason)}` : '';
        lines.push(`#${task.id} Validator: ${row.validation}${reason}`);
      }
      return lines.join('\n');
    },
    starting(command: unknown) {
      // A blocked or aborted check has no result. Invalidate its old receipt now.
      if (!enabled || typeof command !== 'string') return;
      for (const task of current(manager).tasks) {
        if (task.status === 'in_progress') proof.get(task.id)?.delete(command);
      }
    },
    observe(id: string, command: unknown, output: string, ok: boolean) {
      if (!enabled || typeof command !== 'string') return;
      for (const task of current(manager).tasks) {
        if (task.status !== 'in_progress') continue;
        const binding = bindings.get(task.id);
        if (!binding) continue;
        const receipts = proof.get(task.id) ?? new Map();
        try {
          const { original, amendments } = declarations(binding);
          if (!mergedCriteria(original, amendments, task).some(c => c.check === command)) continue;
          if (!binding.baseline) {
            bindEvidence(binding);
            if (!binding.baseline) continue;
            save({ binding });
          }
          const source = declaredTask(original, binding.repair === undefined ? undefined : amendments[binding.repair]);
          if (!safeText(output)) {
            feedback({ id: task.id, validation: 'unverified', reason: 'Unsafe or oversized check output.' }, id, digest(task));
            continue;
          }
          const baseline = structuredClone(binding.baseline);
          const artifacts = proofIdentity(cwd, source, baseline);
          if (digest(baseline) !== digest(binding.baseline)) {
            binding.baseline = baseline;
            receipts.clear();
            save({ binding });
          }
          receipts.set(command, { id: `result/${id}`, command, ok, output, artifacts });
          proof.set(task.id, receipts);
        } catch (error) {
          const reason = evidenceProblem(error);
          if (results.get(task.id)?.reason !== reason) feedback({ id: task.id, validation: 'unverified', reason }, id, digest(task));
        }
      }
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
    let applyUpdate: ApplyUpdate | undefined;
    if (register) {
      try { applyUpdate = (await import(reducer)).applyTaskMutation; } catch { /* No pending edits without native validation. */ }
    }
    owner = session(pi, ctx, typeof register === 'function' ? register : undefined, applyUpdate);
    for (const [key, state] of workflow.get(ctx.sessionManager) ?? []) owner.workflow(key, state);
  });
  pi.events.on('codeflare:validator-queue-ready', manager => {
    if (owner && owner.manager === manager) owner.refresh();
  });
  pi.registerCommand('validator', {
    description: 'Show Validator status or control independent Todo checks (resume, pause)',
    handler: async (args, ctx) => { if (ctx.sessionManager === owner?.manager) owner.control(args); },
  });
  pi.on('input', event => { if (event.source !== 'extension') owner?.input(event.text, !!event.images?.length); });
  pi.on('before_agent_start', event => owner?.hint(event.systemPrompt));
  pi.on('message_end', event => { if (event.message.role === 'user') owner?.rememberInput(); });
  pi.on('tool_call', event => owner?.guard(event.toolName, event.toolCallId, !!event.parentToolCallId, event.input));
  pi.on('tool_execution_start', event => {
    if (event.toolName === 'bash') owner?.starting((event.args as { command?: unknown })?.command);
  });
  pi.on('tool_result', event => {
    if (event.toolName === 'ask_user_question' && event.isError === false) owner?.rememberDecisions(event.input, event.details);
    if (event.toolName === 'todo') {
      const text = owner?.todo(event.details as Snapshot);
      if (text && !event.isError) return { content: [...event.content, { type: 'text' as const, text }] };
      return;
    }
    if (event.toolName !== 'bash') return;
    const text = event.content.map(c => c.type === 'text' ? c.text : '').join('\n');
    owner?.observe(event.toolCallId, event.input.command, text, !event.isError && !(event.details as { truncation?: unknown })?.truncation);
  });
  pi.on('agent_settled', event => { if (event.aborted) owner?.interrupt(); else owner?.flush(); });
  pi.on('session_before_compact', () => { owner?.rememberInput(); owner?.interrupt(); });
  pi.on('session_compact', () => { owner?.restore(); });
  pi.on('session_tree', () => { owner?.restore(); });
  pi.on('session_shutdown', () => { owner?.close(); owner = undefined; });
}
