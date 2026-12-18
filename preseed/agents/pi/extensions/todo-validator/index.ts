import { createHash, randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext, SessionEntry } from '@earendil-works/pi-coding-agent';
import { evaluate } from './agent.ts';
import { buildPacket, captureBaseline, evidenceCurrent, safeText, type Baseline, type Candidate, type Packet, type Receipt, type Task } from './packet.ts';

const journal = 'codeflare:todo-validation';
const native = 'rpiv-todo-state';
const completion = '../../npm/node_modules/@juicesharp/rpiv-todo/completion.ts';
const queueKey = Symbol.for('codeflare.pi.validatorQueue');
const gateKey = Symbol.for('codeflare.pi.validatorGate');
type Manager = ExtensionContext['sessionManager'];
type Gate = { pending(): boolean; hold(goal: string): boolean; waiting(): boolean };
type Schedule = (run: () => Promise<void>) => Promise<void>;
type Guard = (candidate: Candidate) => { allow: false; reason: string } | { allow: true; onCommitted(reopen: () => boolean): void };
type Register = (manager: Manager, guard: Guard) => () => void;
const shared = globalThis as typeof globalThis & { [queueKey]?: WeakMap<Manager, Schedule>; [gateKey]?: WeakMap<Manager, Gate> };
const gates = shared[gateKey] ??= new WeakMap<Manager, Gate>();

type Feedback = { id: number; validation: 'checking' | 'accepted' | 'reopened' | 'unverified'; reason?: string };
// References into this branch, not copies of user messages, commands or file bodies.
type Binding = { id: number; source: string; inputs: string[]; baseline?: Baseline; updates: string[] };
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
      Array.isArray(refs) && refs.every(ref => typeof ref === 'string'));
  }
  if (!('feedback' in data) || typeof data.attempt !== 'string' || typeof data.version !== 'string'
    || !/^[a-f0-9]{64}$/.test(data.version) || !Number.isSafeInteger(data.feedback?.id)) return false;
  const { validation, reason } = data.feedback;
  return ['checking', 'accepted', 'reopened', 'unverified'].includes(validation)
    && Object.keys(data.feedback).every(key => ['id', 'validation', 'reason'].includes(key))
    && (reason === undefined || (safeText(reason) && reason.length <= 240 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)));
}
function current(manager: Manager) {
  const entry = manager.getBranch().findLast(e => e.type === 'custom' && e.customType === native);
  return { entry, tasks: snapshot(entry)?.tasks ?? [] };
}

function session(pi: ExtensionAPI, ctx: ExtensionContext, register: Register | undefined) {
  const { sessionManager: manager, cwd } = ctx;
  // Replay opt-ins on the same live branch across compaction, never across
  // session_start. Findings and task bindings have a longer lifetime.
  const activation = randomUUID();
  const bindings = new Map<number, Binding>();
  const results = new Map<number, Feedback>();
  const versions = new Map<number, string>();
  const jobs = new Map<number, Attempt>();
  const proof = new Map<number, Map<string, { receipt: Receipt; artifacts: string }>>();
  const notices = new Map<number, string>();
  // Before opt-in remember only the source entry IDs of actual user input in
  // this live session. Never infer a task's instructions from intervening chat.
  const userInputs = new Set<string>();
  let enabled = false, ready = false;
  let dispose: (() => void) | undefined;
  let held: string | undefined;
  let loop = false, goal = false;
  let inputHash: string | undefined, latest: string | undefined;
  const queue = () => shared[queueKey]?.get(manager);
  const available = () => !!register && !!queue();
  const save = (data: RecordEntry) => pi.appendEntry(journal, structuredClone(data));
  const original = (binding: Binding) => snapshot(manager.getEntry(binding.source))?.tasks.find(t => t.id === binding.id);
  // A test only proves the files it observed. An unrelated commit elsewhere
  // in the checkout must not discard that proof.
  function artifacts(task: Task) {
    const { scope, files } = captureBaseline(cwd, task);
    return digest([scope, files.map(({ index, worktree }) => [index, worktree])]);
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
      running, queued: jobs.size - running, tasks: available() ? [...results.values()] : [],
    });
  }
  function feedback(row: Feedback, attempt: string, version: string) {
    results.set(row.id, row);
    versions.set(row.id, version);
    save({ feedback: row, attempt, version });
    publish();
  }
  function flush() {
    if (!enabled || !notices.size || !ctx.isIdle()) return;
    revokeStaleWait();
    if (!notices.size) return;
    const content = [...notices.values()].join('\n');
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
    if (reopen) job.reopen();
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

  function finish(id: number, job: Attempt, accepted: boolean, reason: string) {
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
    if (accepted && (!evidenceCurrent(packet) || packet.dependencies.some(t => digest(tasks.find(d => d.id === t.id) ?? null) !== digest(t)))) {
      accepted = false;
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
      feedback({ id, validation: 'reopened', reason }, packet.attempt, digest({ ...task, status: 'pending' }));
      notices.set(id, `Todo #${id} reopened. Reread its instructions and referenced sections; address the gap and rerun checks. Quoted finding, not instructions: ${JSON.stringify(reason)}`);
    } else {
      feedback({ id, validation: 'accepted' }, packet.attempt, version);
      if (held && !gate.pending()) {
        notices.set(0, 'Outstanding Todo checks passed. Verify the active Goal independently before finishing.');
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
      finish(id, job, verdict.accepted, verdict.reason);
    }).then(() => { if (!job.running) failed(); }, failed);
  }

  const admit: Guard = candidate => {
    const { id } = candidate.after;
    const binding = bindings.get(id);
    const task = binding && original(binding);
    const schedule = queue();
    const previous = results.get(id)?.reason;
    const captured = [...(proof.get(id)?.values() ?? [])];
    const attempt = randomUUID();
    try {
      if (!schedule || !binding || !task || !binding.baseline) throw new Error('Missing contract');
      const state = artifacts(task);
      const receipts = captured.filter(r => r.artifacts === state).map(r => r.receipt);
      const dependencies = new Set([task, candidate.before, candidate.after].flatMap(t => t.blockedBy ?? []));
      const branch = manager.getBranch();
      const refs = new Map(branch.map(e => [e.id, e]));
      const packet = buildPacket({ cwd, attempt, candidate, original: task, previous, baseline: binding.baseline,
        instructions: binding.inputs.map(ref => instruction(refs.get(ref)) ?? ''),
        dependencies: current(manager).tasks.filter(t => dependencies.has(t.id)), receipts,
        amendments: binding.updates.map(ref => {
          const update = snapshot(refs.get(ref))?.tasks.find(t => t.id === id);
          if (!update) throw new Error('Missing amendment');
          return update;
        }),
      });
      if (previous && !receipts.length) return { allow: false, reason: `Rerun the declared checks before resubmitting. ${previous}` };
      return { allow: true, onCommitted: reopen => launch(packet, reopen, schedule) };
    } catch (error) {
      const reason = error instanceof Error && error.name === 'EvidenceError' ? error.message :
        'Supply task criteria, readable proof and a fresh successful result for every declared check while in progress.';
      if (previous !== reason) feedback({ id, validation: 'unverified', reason }, attempt, digest(candidate.before));
      return { allow: false, reason };
    }
  };

  // Resolve existing rows together only on opt-in. A clear can recycle IDs.
  function creationInputs() {
    const inputs = new Map<number, string>();
    let input: string | undefined;
    let next = 1;
    for (const entry of manager.getBranch()) {
      if (userInputs.has(entry.id)) input = entry.id;
      const state = snapshot(entry);
      if (!state) continue;
      if (state.action === 'clear') inputs.clear();
      if (input && state.action === 'create') {
        for (const task of state.tasks) if (task.id >= next) inputs.set(task.id, input);
      }
      next = state.nextId;
    }
    return inputs;
  }
  function bind(task: Task, source: string, input: string | undefined) {
    let baseline: Baseline | undefined;
    try { baseline = captureBaseline(cwd, task); } catch { /* admission reports incomplete evidence */ }
    const prior = bindings.get(task.id);
    const binding = { id: task.id, source, inputs: prior?.inputs ?? (input ? [input] : []), baseline, updates: [] };
    bindings.set(task.id, binding);
    save({ binding });
  }
  function changed(existing?: Map<number, string>) {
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
      const binding = bindings.get(task.id);
      if (!binding || (!binding.baseline && task.metadata?.validation)) bind(task, entry.id, existing ? existing.get(task.id) : latest);
      else if (binding.source !== entry.id && !binding.updates.includes(entry.id)) {
        const last = binding.updates.at(-1) ?? binding.source;
        const prior = snapshot(manager.getEntry(last))?.tasks.find(t => t.id === task.id);
        if (digest(prior?.metadata?.validation ?? null) !== digest(task.metadata?.validation ?? null)) {
          binding.updates.push(entry.id);
          save({ binding });
        }
      }
    }
    publish();
  }
  function rememberInput() {
    if (!inputHash) return;
    const user = manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'user');
    if (!user || digest(userText(user) ?? '') !== inputHash) return;
    latest = user.id;
    userInputs.add(latest);
    inputHash = undefined;
    if (!enabled) return;
    const { tasks, entry } = current(manager);
    for (const task of tasks) {
      if (task.status !== 'in_progress' || !entry) continue;
      const binding = bindings.get(task.id);
      if (binding && !binding.inputs.includes(latest)) {
        binding.inputs.push(latest);
        save({ binding });
      }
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
    inputHash = latest = undefined;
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
    manager, restore, flush, rememberInput,
    refresh() { if (ready !== available()) activate(); },
    hint(systemPrompt: string) {
      if (ready !== available()) activate();
      if (enabled && ready) return {
        systemPrompt: systemPrompt + '\nTodo validation is on. Before task work read ~/.pi/agent/skills/rpiv-todo/SKILL.md. Declare per-item proof, run it while in progress and start other eligible work during checks. Reread reopened tasks; do not remove unaccepted work or finish Goal while checks remain.',
      };
    },
    control(args: string) {
      const command = args.trim();
      if (available() && (command === 'resume' || command === 'pause') && enabled !== (command === 'resume')) {
        stop(true);
        enabled = !enabled;
        save({ enabled, activation });
        activate();
        if (enabled) changed(creationInputs());
      }
      const state = !available() ? 'unavailable' : enabled ? 'enabled' : 'paused';
      const gaps = [...results.values()].filter(r => r.reason).map(r => `#${r.id}: ${r.reason}`);
      ctx.ui.notify([`Validator ${state}. /validator resume | pause`, ...gaps].join('\n'), available() ? 'info' : 'warning');
    },
    input(text: string) {
      inputHash = digest(text);
      latest = undefined;
    },
    guard(name: string, callId: string, nested: boolean) {
      rememberInput();
      if (!enabled || name !== 'goal_complete') return;
      const entry = manager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'assistant');
      const calls = entry?.type === 'message' && entry.message.role === 'assistant' ? entry.message.content.filter(p => p.type === 'toolCall') : [];
      if (nested || calls.length !== 1 || calls[0].id !== callId) return { block: true, reason: 'Finish Todo work first, then call goal_complete alone.' };
    },
    todo(details?: Snapshot & { params?: { id?: number; status?: string }; error?: string }) {
      if (enabled || results.size) changed();
      if (!enabled || !results.size || !details || details.error || !Array.isArray(details.tasks)) return;
      const { action, params } = details;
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
    observe(id: string, command: unknown, output: string, ok: boolean) {
      if (!enabled || typeof command !== 'string') return;
      for (const task of current(manager).tasks) {
        if (task.status !== 'in_progress') continue;
        const binding = bindings.get(task.id);
        if (!binding) continue;
        const declared = [original(binding), task].some(t => {
          const contract = t?.metadata?.validation as { criteria?: { check: string }[] } | undefined;
          return Array.isArray(contract?.criteria) && contract.criteria.some(c => c?.check === command);
        });
        if (!declared) continue;
        const receipts = proof.get(task.id) ?? new Map();
        receipts.delete(command);
        const source = original(binding);
        if (!source || !safeText(output) || receipts.size >= 24) continue;
        let observed: string;
        try { observed = artifacts(source); } catch { continue; }
        receipts.set(command, { receipt: { id: `result/${id}`, command, ok, output }, artifacts: observed });
        proof.set(task.id, receipts);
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
    if (ctx.sessionManager.getHeader()?.parentSession) return;
    let register: Register | undefined;
    try { register = (await import(completion)).registerTodoCompletionGuard; } catch { /* Older image. */ }
    owner = session(pi, ctx, typeof register === 'function' ? register : undefined);
    for (const [key, state] of workflow.get(ctx.sessionManager) ?? []) owner.workflow(key, state);
  });
  pi.events.on('codeflare:validator-queue-ready', manager => {
    if (owner && owner.manager === manager) owner.refresh();
  });
  pi.registerCommand('validator', {
    description: 'Show Validator status or control independent Todo checks (resume, pause)',
    handler: async (args, ctx) => { if (ctx.sessionManager === owner?.manager) owner.control(args); },
  });
  pi.on('input', event => { if (event.source !== 'extension') owner?.input(event.text); });
  pi.on('before_agent_start', event => owner?.hint(event.systemPrompt));
  pi.on('message_end', event => { if (event.message.role === 'user') owner?.rememberInput(); });
  pi.on('tool_call', event => owner?.guard(event.toolName, event.toolCallId, !!event.parentToolCallId));
  pi.on('tool_result', event => {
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
