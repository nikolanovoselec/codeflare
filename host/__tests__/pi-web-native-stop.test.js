import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { questionnaireDisplay, withQuestionnaireDeadline } from '../../scripts/rpiv-question-timeout.mjs';

const extensionUrl = new URL('../../image/pi-web/handoff-extension.ts', import.meta.url);
// Exercise the real extension against Pi's public extension boundary without a TUI or installed image.
async function fixture(t, { ticket = 'terminal-ticket', surface = 'terminal', branch: initialBranch = [], storage = 'saved', comparison, startupValidator } = {}) {
  t.mock.timers.enable({ apis: comparison ? ['Date', 'setInterval', 'setTimeout'] : ['Date', 'setInterval'], now: 1_800_000_000_000 });
  const home = mkdtempSync(join(tmpdir(), 'native-pi-stop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'workspace');
  const agentDir = join(home, '.pi', 'agent');
  const id = 'native-conversation';
  const path = join(agentDir, 'sessions', `--${cwd.slice(1).replaceAll('/', '-')}--`, `timestamp_${id}.jsonl`);
  const binding = { id, cwd, path };
  const header = { type: 'session', id, cwd, version: 3, timestamp: '2026-01-01T00:00:00.000Z' };
  const dir = join(home, 'pi-web');
  for (const directory of [cwd, dir, agentDir]) mkdirSync(directory, { recursive: true });
  const transcript = JSON.stringify(header) + '\n';
  if (storage === 'saved') {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, transcript);
  } else if (storage === 'redirected') symlinkSync(join(home, 'missing'), join(agentDir, 'sessions'));

  const env = {
    ...(comparison && { SESSION_MODE: 'advanced' }),
    HOME: home, PI_CODING_AGENT_DIR: agentDir, CODEFLARE_RUNTIME_ROOT: home, HERDR_ENV: '0',
    CODEFLARE_PI_GENERATION: '7', CODEFLARE_PI_TERMINAL_TICKET: ticket, CODEFLARE_PI_SURFACE: surface,
    CODEFLARE_PI_TERMINAL_PID: surface === 'terminal' ? String(process.pid) : '',
    CODEFLARE_PI_WEB_DAEMON: surface === 'chat' ? '1' : '', SESSION_ID: 'fixture123',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }

  const url = new URL(extensionUrl);
  url.searchParams.set('fixture', home);
  const serviceUrl = pathToFileURL(join(home, 'fixture-agents.mjs'));
  writeFileSync(serviceUrl, `export const agents = [];
    export function getSubagentsService() { return { listAgents: () => agents }; }`);
  const { agents } = await import(serviceUrl.href);
  const helper = pathToFileURL(join(home, 'mailbox.mjs'));
  if (comparison) {
    const source = new URL('../../preseed/agents/pi/extensions/session-handover.ts', import.meta.url);
    writeFileSync(helper, `export * from '${source.href}';
      export const readCloneHandover = () => ({ id: 'target', branch: [{ type: 'message', id: 'shared', message: { role: 'user' } }] });
      export function requestHandoverMailbox(_, request) {
        if (request.op === 'next-clone') return {};
        if (request.op === 'offer-clone') return ${comparison === 'pending' ? '{ pending: true }' : 'undefined'};
        throw Error('unexpected consent');
      }`);
    await import(helper.href);
  }
  const notices = [], questions = [];
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (comparison && context.parentURL === url.href && specifier.endsWith('/session-handover.ts')) {
        return { url: helper.href, shortCircuit: true };
      }
      if (context.parentURL === url.href && specifier.endsWith('/@gotgenes/pi-subagents/src/service/service.ts')) {
        return { url: serviceUrl.href, shortCircuit: true };
      }
      if (context.parentURL === url.href && specifier === '@earendil-works/pi-coding-agent') {
        return { url: 'data:text/javascript,export class CustomEditor {}', shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: install } = await import(url);

  const owner = (phase, overrides = {}) => writeFileSync(join(dir, 'owner.json'), JSON.stringify({
    generation: 7, terminalTicket: ticket, surface, binding, phase,
    ...(phase !== 'active' && { target: 'chat', requestId: 'switch-7' }), ...overrides,
  }));
  const receipt = () => JSON.parse(readFileSync(join(dir, 'terminal.json'), 'utf8'));
  let draft = 'unsent draft';
  let queued = [];
  let running = false;
  let aborted = false;
  let closed = false;
  let editor;
  let requestedFrame;
  const submitted = [];
  let submission;
  let pending = 0;
  const preflightKey = Symbol.for('codeflare.pi.nativePromptPending');
  globalThis[preflightKey] = () => pending > 0;
  t.after(() => { delete globalThis[preflightKey]; });
  let handleSubmission = () => {};
  let factory = () => ({ render: () => ['prompt'] });
  const appendedEntries = [];
  const handlers = new Map();
  const emit = (name, details, caller = context) => handlers.get(name)?.(details, caller);
  let branch = initialBranch;
  const context = {
    hasUI: Boolean(comparison),
    mode: surface === 'chat' ? 'rpc' : 'tui',
    sessionManager: {
      getSessionDir: () => dirname(path), getHeader: () => header, getCwd: () => cwd, getSessionFile: () => path, getSessionId: () => id, getLeafId: () => null, getBranch: () => branch, getEntries: () => branch,
    },
    ui: {
      notify: (message, level) => notices.push({ message, level }),
      select: async title => { questions.push(title); return 'No'; },
      getEditorComponent: () => factory,
      setEditorComponent(next) {
        factory = next;
        editor = factory({
          getFocusedComponent: () => editor,
          hasOverlay: () => false,
          requestRender: () => { requestedFrame = () => editor.render(80); },
        }, {}, {});
        editor.onSubmit = (value) => {
          submitted.push(value);
          // Native editor dispatch returns synchronously; Pi awaits the actual input separately.
          pending++;
          submission = Promise.resolve(handleSubmission(value)).finally(() => { pending--; });
        };
      },
      onTerminalInput: () => () => {},
      setEditorText: (value) => { draft = value; },
      getEditorText: () => draft,
    },
    isIdle: () => !running,
    hasPendingMessages: () => queued.length > 0,
    abort() {
      if (running) aborted = true; // Pi 1.5.2 latches this during before_agent_start, too.
      draft = [...queued, draft].join('\n\n');
      queued = [];
    },
    shutdown() {
      closed = true;
      emit('session_shutdown', { reason: 'quit' });
    },
  };
  owner('active');
  const start = async (reason) => {
    install({ on: (event, handler) => handlers.set(event, handler), events: { on: (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name); } },
      getAllTools: () => [{ name: 'todo' }], appendEntry: (type, data) => appendedEntries.push({ type, data }) });
    if (startupValidator) emit('codeflare:workflow:validator', { session: context.sessionManager, ...startupValidator });
    await emit('session_start', { reason });
    emit('resources_discover');
  };
  await start('startup');
  return {
    owner, receipt, binding, emit, appendedEntries, agents, notices, questions, session: context.sessionManager,
    workflow: () => JSON.parse(readFileSync(join(dir, 'chat-workflow.json'), 'utf8')),
    commitTodoEntry: (entry) => { branch = [...branch, entry]; },
    foreign: { ...context, sessionManager: { ...context.sessionManager } },
    resume: () => { emit('session_shutdown', { reason: 'resume' }); return start('resume'); },
    questionReceipt: () => JSON.parse(readFileSync(join(dir, 'terminal-startup-question.json'), 'utf8')),
    render: () => editor.render(80),
    flushFrame() {
      const frame = requestedFrame;
      requestedFrame = undefined;
      frame?.();
    },
    tick: () => t.mock.timers.tick(250),
    async submit(text) {
      const previous = submission;
      await editor.onSubmit(text);
      if (submission !== previous) await submission;
    },
    handleSubmission: handler => { handleSubmission = handler; },
    get submitted() { return submitted; },
    get draft() { return draft; },
    get closed() { return closed; },
    queue: (text) => queued.push(text),
    begin() { running = true; aborted = false; emit('before_agent_start'); },
    finish() { running = false; return aborted ? 'aborted' : 'replied'; },
    readTranscript: () => readFileSync(path, 'utf8'), transcript,
  };
}

for (const comparison of ['missing', 'pending', 'ambiguous']) {
  test(`REQ-AGENT-331: ${comparison} comparison warns without changing the active writer`, async t => {
    const f = await fixture(t, { comparison });
    const target = join(dirname(f.binding.path), 'saved_target.jsonl');
    if (comparison === 'ambiguous') {
      writeFileSync(target, 'preserved');
      writeFileSync(join(dirname(target), 'other_target.jsonl'), 'also preserved');
    }
    const advance = async ms => {
      t.mock.timers.tick(ms);
      await new Promise(resolve => setImmediate(resolve));
    };
    f.emit('codeflare:repository-cloned', join(f.binding.cwd, 'clone'));
    await advance(250);
    const limit = comparison === 'pending' ? 30_000 : comparison === 'missing' ? 500 : 0;
    if (limit) {
      for (let elapsed = 250; elapsed < limit; elapsed += 250) await advance(250);
      assert.deepEqual(f.notices, []);
      await advance(250);
    }
    assert.equal(f.notices.length, 1);
    assert.equal(f.notices[0].level, 'warning');
    assert.match(f.notices[0].message, /transcript.*verified/i);
    assert.deepEqual(f.questions, []);
    assert.equal(f.receipt().id, f.binding.id);
    assert.equal(f.readTranscript(), f.transcript);
    if (comparison === 'ambiguous') assert.equal(readFileSync(target, 'utf8'), 'preserved');
    await f.submit('still available');
    assert.deepEqual(f.submitted, ['still available']);
  });
}

test('REQ-AGENT-334: Vibe counts only live background work through resume and settlement', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const counts = () => [f.workflow().running, f.workflow().queued];
  const first = { id: 'private-id', description: 'private prompt', status: 'running', isBackground: true };
  const second = { status: 'queued', isBackground: true };
  f.agents.push(first, second, { status: 'running', isBackground: false });
  f.emit('subagents:created', second);
  f.emit('subagents:started', first);
  assert.deepEqual(counts(), [1, 1]);
  assert.doesNotMatch(JSON.stringify(f.workflow()), /private-id|private prompt/);
  first.status = 'completed';
  f.emit('subagents:completed', first);
  assert.deepEqual(counts(), [0, 1]);
  second.status = 'stopped';
  f.emit('subagents:failed', second);
  assert.deepEqual(counts(), [undefined, undefined]);
  first.status = 'queued';
  f.emit('tool_result', { toolName: 'subagent' });
  assert.deepEqual(counts(), [0, 1]);
  first.status = 'running';
  f.emit('subagents:resuming', first);
  assert.deepEqual(counts(), [1, 0]);
  // Force a fresh workflow snapshot without another agent event.
  f.commitTodoEntry(todoEntry({ id: 1, subject: 'Wait for CI', status: 'in_progress', blockedBy: [] }));
  f.emit('session_compact', {});
  assert.equal(f.workflow().todo, 'active');
  assert.deepEqual(counts(), [1, 0], 'the last running agent survives compaction');
  first.status = 'completed';
  f.emit('subagents:resumed', first);
  assert.deepEqual(counts(), [undefined, undefined]);
});

const validatorEvent = (session, overrides = {}) => ({ session, state: 'enabled', running: 0, queued: 0, tasks: [], ...overrides });
const todoEntry = (...tasks) => ({ type: 'custom', customType: 'rpiv-todo-state', data: { tasks, nextId: tasks.length + 1 } });

test('REQ-AGENT-317: Validator follows only its native manager and never toggles Loop or Goal', async t => {
  const f = await fixture(t, { surface: 'chat', startupValidator: { state: 'paused', running: 0, queued: 0, tasks: [] } });
  f.emit('codeflare:workflow:loop', { session: f.session, state: 'enabled' });
  f.emit('codeflare:workflow:goal', { session: f.session, state: 'resumable' });
  const states = () => {
    const { validator, loop, goal } = f.workflow();
    return [validator, loop, goal];
  };
  assert.deepEqual(states(), ['paused', 'enabled', 'resumable'], 'startup may report before the handoff listener claims the writer');
  const before = f.workflow();
  f.emit('codeflare:workflow:validator', validatorEvent(f.foreign.sessionManager, { running: 1 }));
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, { state: 'active', queued: 1 }));
  assert.deepEqual(f.workflow(), before, 'identical transcript IDs do not authorize a different manager or an unknown state');
  for (const state of ['enabled', 'paused', 'unavailable']) {
    f.emit('codeflare:workflow:validator', validatorEvent(f.session, { state }));
    assert.deepEqual(states(), [state, 'enabled', 'resumable']);
  }
  assert.equal(f.draft, 'unsent draft');
  assert.deepEqual(f.appendedEntries, []);
});

test('REQ-AGENT-353 AC6: only the current paused writer can report pending activation', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const pending = { state: 'paused', repairing: true };
  f.emit('codeflare:workflow:validator', validatorEvent(f.foreign.sessionManager, pending));
  assert.equal(f.workflow().validatorRepairPending, undefined);
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, pending));
  assert.equal(f.workflow().validator, 'paused');
  assert.equal(f.workflow().validatorRepairPending, true);
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, { state: 'paused' }));
  assert.equal(f.workflow().validatorRepairPending, undefined);
});

test('REQ-AGENT-317: a last completed task stays accessible while checking and settles without a Todo tool call', async t => {
  const task = { id: 1, subject: 'Publish', status: 'completed', blockedBy: [] };
  const f = await fixture(t, { surface: 'chat', branch: [todoEntry(task)] });
  assert.equal(f.workflow().todo, 'none');
  const checking = validatorEvent(f.session, { running: 1, tasks: [{ id: 1, validation: 'checking' }] });
  f.emit('codeflare:workflow:validator', checking);
  assert.equal(f.workflow().todo, 'active');
  const view = f.workflow().todoView;
  assert.deepEqual(view.tasks, [{ ...task, validation: 'checking' }]);
  f.emit('session_compact', {});
  f.emit('codeflare:workflow:validator', checking);
  assert.deepEqual(f.workflow().todoView, view, 'identical confirmed rows survive compaction and duplicate publication');
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, { tasks: [{ id: 1, validation: 'accepted' }] }));
  assert.equal(f.workflow().todo, 'none');
  assert.deepEqual(f.workflow().todoView.tasks, [{ ...task, validation: 'accepted' }]);
  assert.notEqual(f.workflow().todoView.revision, view.revision);
});

test('REQ-AGENT-317/332: a conditional reopen rereads the same task beside live work and scopes the correction to this branch', async t => {
  const a = { id: 1, subject: 'Fix redirect', status: 'completed', blockedBy: [] };
  const b = { id: 2, subject: 'Review', status: 'in_progress', blockedBy: [] };
  const removed = { id: 3, subject: 'Private removed', status: 'deleted' };
  const f = await fixture(t, { surface: 'chat', branch: [todoEntry(a, b)] });
  const emit = tasks => f.emit('codeflare:workflow:validator', validatorEvent(f.session, { tasks }));
  emit([{ id: 1, validation: 'checking' }]);
  const before = f.workflow().todoView;
  const reopened = { ...a, status: 'pending' };
  f.commitTodoEntry(todoEntry({ ...reopened, description: 'Private description', metadata: { validation: 'accepted' } }, b, removed));
  const reason = 'Recheck the 302 response at /login.';
  const correction = { id: 1, validation: 'reopened', reason };
  f.emit('codeflare:workflow:validator', validatorEvent(f.foreign.sessionManager, { tasks: [correction] }));
  assert.deepEqual(f.workflow().todoView, before, 'a foreign verdict cannot even trigger a reread');
  emit([correction]);
  const current = f.workflow().todoView;
  assert.deepEqual(current.tasks, [{ ...reopened, validation: 'reopened', reason }, b]);
  assert.doesNotMatch(JSON.stringify(f.workflow()), /Private/);
  assert.equal(current.branchEpoch, before.branchEpoch);
  assert.notEqual(current.revision, before.revision);
  emit([{ id: 1, validation: 'unverified', reason: 'Missing HTTP trace.' }]);
  const missing = f.workflow().todoView;
  assert.deepEqual(missing.tasks, [{ ...reopened, validation: 'unverified', reason: 'Missing HTTP trace.' }, b]);
  assert.notEqual(missing.revision, current.revision);
  f.emit('session_tree', { oldLeafId: 'old', newLeafId: 'new' });
  assert.notEqual(f.workflow().todoView.branchEpoch, current.branchEpoch);
  assert.deepEqual(f.workflow().todoView.tasks, [reopened, b], 'same IDs on another branch cannot inherit corrections');
  f.commitTodoEntry(todoEntry({ ...a, status: 'invalid' }));
  emit([{ id: 1, validation: 'checking' }]);
  assert.equal(f.workflow().todo, 'unavailable');
  assert.equal(f.workflow().todoView.tasks, null, 'validation cannot revive a malformed native snapshot');
});

test('REQ-AGENT-317: an unavailable Validator exposes neither stale IDs nor arbitrary child data', async t => {
  const task = { id: 1, subject: 'Review', status: 'pending', blockedBy: [] };
  const f = await fixture(t, { surface: 'chat', branch: [todoEntry(task, { id: 2, subject: 'Private deleted task', status: 'deleted' })] });
  assert.equal(f.workflow().validator, 'unavailable', 'no registered checker is not a confirmed pause');
  const emit = overrides => f.emit('codeflare:workflow:validator', validatorEvent(f.session, overrides));
  emit({ tasks: [{ id: 1, validation: 'reopened', reason: 'Check the response.' }] });
  assert.equal(f.workflow().todoView.tasks[0].reason, 'Check the response.');
  emit({ state: 'unavailable' });
  assert.deepEqual(f.workflow().todoView.tasks, [task]);
  for (const fields of [
    { tasks: [{ id: 2, validation: 'reopened', reason: 'Private deleted reason' }, { id: 99, validation: 'unverified', reason: 'Private stale reason' }] },
    { packet: 'Private evidence', tasks: [{ id: 1, validation: 'reopened', subject: 'Private substitution', child: 'Private text' }] },
    { tasks: [{ id: 1, validation: 'Private verdict' }] },
    { running: -1 }, { queued: 0.5 },
  ]) {
    emit(fields);
    const report = f.workflow();
    assert.doesNotMatch(JSON.stringify(report), /Private/);
    assert.deepEqual(report.todoView.tasks?.map(({ id, subject }) => ({ id, subject })), [{ id: 1, subject: 'Review' }]);
    assert.deepEqual([report.running, report.queued], [undefined, undefined]);
  }
});

test('REQ-AGENT-317: validation follows the observed snapshot, not a recycled ID', async t => {
  const task = { id: 1, subject: 'Publish', status: 'completed', blockedBy: [] };
  const f = await fixture(t, { surface: 'chat', branch: [todoEntry(task)] });
  const publish = () => f.emit('codeflare:workflow:validator', validatorEvent(f.session, {
    tasks: [{ id: 1, validation: 'unverified', reason: 'Missing receipt' }],
  }));
  publish();
  assert.equal(f.workflow().todo, 'active');
  f.commitTodoEntry(todoEntry());
  f.commitTodoEntry(todoEntry(task));
  f.emit('tool_result', { toolName: 'todo' });
  assert.deepEqual(f.workflow().todoView.tasks, [task]);
  assert.equal(f.workflow().todo, 'none');
  publish();
  assert.equal(f.workflow().todoView.tasks[0].reason, 'Missing receipt');
});

test('REQ-AGENT-317: a verdict without a native snapshot cannot attach to a future task', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const task = { id: 1, subject: 'New task', status: 'pending', blockedBy: [] };
  const publish = () => f.emit('codeflare:workflow:validator', validatorEvent(f.session, {
    tasks: [{ id: 1, validation: 'unverified', reason: 'Need a receipt' }],
  }));
  publish();
  f.commitTodoEntry(todoEntry(task));
  f.emit('tool_result', { toolName: 'todo' });
  assert.deepEqual(f.workflow().todoView.tasks, [task]);
  f.session.getLeafId = () => 'target';
  publish();
  f.emit('session_tree', { oldLeafId: 'prior', newLeafId: 'target' });
  assert.equal(f.workflow().todoView.tasks[0].reason, 'Need a receipt', 'Validator may receive the target branch first');
  f.emit('session_tree', { oldLeafId: 'target', newLeafId: 'another' });
  assert.deepEqual(f.workflow().todoView.tasks, [task]);
});

test('REQ-AGENT-317: private validation reasons are single-line, bounded and included in the Todo byte limit', async t => {
  const task = { id: 1, subject: 'Review', status: 'pending', blockedBy: [] };
  const f = await fixture(t, { surface: 'chat', branch: [todoEntry(task)] });
  const publish = reason => f.emit('codeflare:workflow:validator', validatorEvent(f.session, {
    tasks: [{ id: 1, validation: 'unverified', reason }],
  }));
  for (const reason of ['x'.repeat(241), 'a\nb', 'a\u202eb', 'a\u2028b', { details: 'private' }]) {
    publish(reason);
    assert.deepEqual(f.workflow().todoView.tasks, [{ ...task, validation: 'unverified' }]);
  }
  publish('x'.repeat(240));
  assert.equal(f.workflow().todoView.tasks[0].reason.length, 240);
  f.commitTodoEntry(todoEntry({ ...task, subject: 'a'.repeat(65_300) }));
  publish('x'.repeat(240));
  assert.equal(f.workflow().todoView.tasks, null);
});

test('REQ-AGENT-334: native Validator is counted once through resume and settlement', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const counts = () => [f.workflow().running, f.workflow().queued];
  const check = { type: 'todo-validator', isBackground: true, status: 'queued', description: 'Validator · Todo #1' };
  const sibling = { isBackground: true, status: 'running', description: 'Private agent' };
  f.agents.push(check, sibling, { isBackground: false, status: 'running' });
  f.emit('subagents:created', check);
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, { queued: 1 }));
  assert.deepEqual(counts(), [1, 1]);
  await f.resume();
  assert.deepEqual(counts(), [1, 1]);
  check.status = 'running';
  f.emit('subagents:started', check);
  f.emit('codeflare:workflow:validator', validatorEvent(f.session, { running: 1 }));
  assert.deepEqual(counts(), [2, 0]);
  sibling.status = 'completed';
  f.emit('subagents:completed', sibling);
  assert.deepEqual(counts(), [1, 0]);
  check.status = 'completed';
  f.emit('subagents:completed', check);
  assert.deepEqual(counts(), [undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(f.workflow()), /Private agent|Todo #1/);
});

test('REQ-AGENT-317: publishes committed Todo state on tool results and resumes from the same branch', async t => {
  const state = (...statuses) => ({ tasks: statuses.map((status, i) => ({ id: i + 1, subject: 'private todo', status })), nextId: statuses.length + 1 });
  const entry = (...statuses) => ({ type: 'custom', customType: 'rpiv-todo-state', data: state(...statuses) });
  const f = await fixture(t, { surface: 'chat', branch: [entry()] });
  assert.equal(f.workflow().todo, 'none');
  f.commitTodoEntry(entry('pending'));
  f.emit('tool_result', { toolName: 'todo' }, f.foreign);
  assert.equal(f.workflow().todo, 'none', 'foreign task result cannot publish');
  f.emit('tool_result', { toolName: 'todo', parentToolCallId: 'fixture-codemode' });
  assert.equal(f.workflow().todo, 'active');
  assert.ok(!JSON.stringify(f.workflow()).includes('private description'));
  await f.resume();
  assert.equal(f.workflow().todo, 'active');
  f.commitTodoEntry(entry('completed'));
  f.emit('tool_result', { toolName: 'todo' });
  assert.equal(f.workflow().todo, 'none');
  f.commitTodoEntry(entry('in_progress'));
  f.emit('tool_result', { toolName: 'todo' });
  assert.equal(f.workflow().todo, 'active');
  f.commitTodoEntry(entry('completed', 'deleted'));
  f.commitTodoEntry({ type: 'message', message: { role: 'toolResult', toolName: 'todo', details: state('in_progress') } });
  f.emit('tool_result', { toolName: 'todo' });
  assert.equal(f.workflow().todo, 'none', 'latest committed snapshot wins over a tool result');
  await f.resume();
  assert.equal(f.workflow().todo, 'none', 'resume does not reactivate completed work');
});

test('Vibe Todo is unavailable when the newest native snapshot is invalid', async t => {
  const entry = data => ({ type: 'custom', customType: 'rpiv-todo-state', data });
  const f = await fixture(t, { surface: 'chat', branch: [entry({ nextId: 2,
    tasks: [{ id: 1, subject: 'Stale task', status: 'pending' }] })] });
  assert.equal(f.workflow().todo, 'active');
  const previous = f.workflow().todoView.revision;
  f.commitTodoEntry(entry({ nextId: 2, tasks: [{ id: 1, subject: 'Malformed', status: 'unknown' }] }));
  f.emit('tool_result', { toolName: 'todo' });
  assert.equal(f.workflow().todo, 'unavailable');
  assert.equal(f.workflow().todoView.tasks, null);
  assert.notEqual(f.workflow().todoView.revision, previous);
  f.commitTodoEntry(entry({ tasks: [] }));
  f.emit('tool_result', { toolName: 'todo' });
  await f.resume();
  assert.equal(f.workflow().todo, 'unavailable');
  assert.equal(f.workflow().todoView.tasks, null);
});

test('Vibe Todo private receipt projects only committed current-branch task fields', async t => {
  const entry = tasks => ({ type: 'custom', customType: 'rpiv-todo-state', data: { tasks, nextId: 4 } });
  const tasks = [{ id: 1, subject: 'Ship <review>', status: 'pending', blockedBy: [2], description: 'private description' },
    { id: 2, subject: 'Review', status: 'in_progress', owner: 'private owner', metadata: { private: true } },
    { id: 3, subject: 'Removed', status: 'deleted' }];
  const f = await fixture(t, { surface: 'chat', branch: [entry(tasks)] });
  const first = f.workflow().todoView;
  assert.ok(first?.revision);
  assert.match(first.branchEpoch, /^[a-f0-9-]{36}$/);
  assert.deepEqual(first.tasks, [
    { id: 1, subject: 'Ship <review>', status: 'pending', blockedBy: [2] },
    { id: 2, subject: 'Review', status: 'in_progress', blockedBy: [] },
  ]);
  f.emit('tool_result', { toolName: 'todo' });
  assert.deepEqual(f.workflow().todoView, first, 'equal rows on the same branch keep their receipt');
  f.emit('session_tree', { oldLeafId: 'leaf-a', newLeafId: 'leaf-a' });
  assert.deepEqual(f.workflow().todoView, first, 'same-leaf navigation with equal rows keeps the receipt');
  f.emit('session_tree', { oldLeafId: 'leaf-a', newLeafId: 'leaf-b' });
  const switched = f.workflow().todoView;
  assert.notEqual(switched.branchEpoch, first.branchEpoch);
  assert.deepEqual(switched.tasks, first.tasks);
  assert.notEqual(f.workflow().todoView.revision, first.revision, 'same task view on another branch still invalidates');
  assert.equal(f.workflow().todo, 'active');
  f.commitTodoEntry(entry([{ ...tasks[0], subject: 'x'.repeat(65_536) }]));
  f.emit('session_tree', { oldLeafId: 'leaf-b', newLeafId: 'leaf-b' });
  assert.notEqual(f.workflow().todoView.revision, switched.revision, 'same-leaf navigation still refreshes changed tasks');
  assert.equal(f.workflow().todoView.branchEpoch, switched.branchEpoch, 'task changes do not change branch identity');
  assert.equal(f.workflow().todo, 'active', 'oversized list must not affect the flag');
  assert.equal(f.workflow().todoView.tasks, null, 'oversized list is unavailable, not truncated or empty');
});

test('REQ-AGENT-343: a refused Loop wait reaches only the current Vibe Notifications, not replayed Chat', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const result = 'The todo loop is not running in this session, so there is nothing to block.';
  const event = { toolName: 'todo_loop_block', input: { reason: 'Unconfirmed question' }, isError: false,
    content: [{ type: 'text', text: result }] };
  f.emit('tool_result', event, f.foreign);
  f.emit('tool_result', { ...event, toolName: 'read' });
  f.emit('tool_result', { ...event, content: [{ type: 'text', text: 'The loop is stopped until a person replies or the work you named wakes you; the human sees: Approval. Do not look for other work in the meantime.' }] });
  f.emit('tool_result', { ...event, toolName: 'goal_complete', content: [{ type: 'text', text: 'Goal complete: Finished.' }] });
  f.emit('tool_result', { ...event, toolName: 'goal_blocked', content: [{ type: 'text', text: 'goal_blocked rejected: stale.' }] });
  f.emit('tool_result', { ...event, toolName: 'goal_complete', content: [{ type: 'text', text: 'Goal completion rejected: Todo validation is outstanding. Check reopened tasks and continue available work.' }] });
  assert.deepEqual(f.notices, [], 'do not duplicate notifications issued by the workflow itself');
  f.emit('tool_result', event);
  assert.deepEqual(f.notices, [{ message: 'Todo Loop: ' + result, level: 'info' }]);
  f.emit('tool_result', { ...event, content: [{ type: 'text', text: 'Not waiting. Shorten the reason to 2048 characters or fewer.' }] });
  assert.equal(f.notices.at(-1).message, 'Todo Loop: No wait started. Shorten the reason to 2048 characters or fewer.');
  await f.resume();
  assert.equal(f.notices.length, 2);
  assert.deepEqual(f.appendedEntries, []);
  f.emit('tool_result', { ...event, toolName: 'goal_complete', content: [{ type: 'text', text: 'Waiting for final Todo validation. The Goal stays active; do not poll.' }] });
  assert.deepEqual(f.notices.at(-1), { message: 'Goal: Waiting for final Todo validation.', level: 'info' });
});

test('REQ-AGENT-343: Classic keeps its own Loop notification policy', async t => {
  const f = await fixture(t);
  f.emit('tool_result', { toolName: 'todo_loop_block', isError: false,
    content: [{ type: 'text', text: 'The todo loop is not running in this session, so there is nothing to block.' }] });
  assert.deepEqual(f.notices, []);
});

test('REQ-AGENT-343: workflow outcomes never add a second Events disclosure or a raw tool in history', async () => {
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const workflows = workflowResultRenderer(String.raw);
  for (const [tool, result] of [
    ['todo_loop_block', 'The todo loop is not running in this session, so there is nothing to block.'],
    ['todo_loop_block', 'The loop is stopped until a person replies or the work you named wakes you; the human sees: Approval. Do not look for other work in the meantime.'],
    ['goal_complete', 'Goal complete: All checks passed.'],
    ['goal_blocked', 'Goal blocked: Need access.'],
  ]) {
    const render = workflows.resolve(tool).render;
    for (const status of ['pending', 'error', 'success']) {
      const output = render({ entry: { status, resultText: result } });
      assert.doesNotMatch(output, /<details|<summary|<slot|nothing to block|Do not look/);
      if (status === 'success' && !result.includes('nothing to block')) assert.match(output, /Approval|All checks passed|Need access/);
      else assert.doesNotMatch(output, /role="status"|Approval|All checks passed|Need access/);
    }
  }
  assert.equal(workflows.resolve('read', () => 'ordinary'), 'ordinary');
});

test('REQ-AGENT-297: nested questionnaire records only the final submitted answers in the current Chat', async t => {
  const f = await fixture(t, { surface: 'chat' });
  const ids = [];
  const answers = [
    { kind: 'custom', question: 'Choose a name?', answer: 'Final name', notes: 'Do not echo this' },
    { kind: 'option', question: 'Choose a color?', answer: 'Blue', automatic: true },
    { kind: 'multi', question: 'Choose any extras?', answer: null, selected: [] },
  ];
  const tagged = (title, raw) => {
    const match = /^\[cf-question:([a-f0-9-]{36})\](.*)$/.exec(title);
    assert.equal(match?.[2], raw);
    ids.push(match[1]);
  };
  const { details } = await withQuestionnaireDeadline({}, undefined, async deadline => {
    const option = '1. A — B (rEcOmMeNdEd) — Keep [draft] (private).';
    const ui = deadline.dialogs({
      select: async (title, options) => {
        const match = /^\[cf-question:([a-f0-9-]{36});(\d+),(\d+),(\d+),0,0\](.*)$/.exec(title);
        assert.equal(match?.[5], '[Name] [Draft] Choose a name?');
        assert.equal(match[5].slice(Number(match[2])), '[Draft] Choose a name?');
        const start = Number(match[3]), end = start + Number(match[4]);
        assert.equal(options[0], option);
        assert.equal(option.slice(0, start) + option.slice(end), '1. A — B — Keep [draft] (private).');
        ids.push(match[1]);
        return options.at(-1);
      },
      input: async title => { tagged(title, 'Type your answer:'); return 'Final name'; },
    });
    await ui.select('[Name] [Draft] Choose a name?', [option, '2. Type something.'],
      questionnaireDisplay(7, 'A — B (rEcOmMeNdEd)'));
    await ui.input('Type your answer:', '');
    return { details: { cancelled: false, answers } };
  });
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(details.codeflareDialogIds, [ids[1]], 'the intermediate choice is not a recorded answer');
  const event = { toolName: 'ask_user_question', parentToolCallId: 'codemode', isError: false,
    details: { ...details, codeflareDialogIds: [...details.codeflareDialogIds, 'invalid'] } };
  f.emit('tool_result', { ...event, parentToolCallId: undefined });
  f.emit('tool_result', { ...event, isError: true });
  f.emit('tool_result', { ...event, details: { ...details, cancelled: true } });
  f.emit('tool_result', event, f.foreign);
  assert.deepEqual(f.appendedEntries, []);
  f.emit('tool_result', event);
  assert.deepEqual(f.appendedEntries, [{ type: 'codeflare-questionnaire-result', data: {
    cancelled: false, codeflareDialogIds: [ids[1]], answers: [
      { kind: 'custom', question: 'Choose a name?', answer: 'Final name' },
      { kind: 'option', question: 'Choose a color?', answer: 'Blue', automatic: true },
      { kind: 'multi', question: 'Choose any extras?', answer: null, selected: [] },
    ],
  } }]);
});

for (const storage of ['saved', 'lazy']) test(`REQ-SESSION-015 AC7: the writer publishes a fresh prompt render immediately after a question (${storage})`, async t => {
  const f = await fixture(t, { ticket: 'initial', storage });
  f.render();
  assert.equal(f.receipt().promptRenderedAt, Date.now(), 'initial render is recorded without a periodic sample');
  assert.equal(f.receipt().persisted, storage === 'saved');
  assert.equal(existsSync(f.binding.path), storage === 'saved');
  assert.equal(existsSync(dirname(f.binding.path)), storage === 'saved');
  t.mock.timers.tick(10);
  f.emit('ui_prompt_start', { kind: 'confirm' });
  // Pi can restore and render the editor before delivering ui_prompt_end.
  f.render();
  assert.equal(f.receipt().promptRenderedAt, undefined, 'the early frame cannot certify an open question');
  t.mock.timers.tick(10);
  f.emit('ui_prompt_end');
  assert.equal(f.receipt().promptRenderedAt, undefined, 'closing the question is not a render');
  t.mock.timers.tick(10);
  f.flushFrame();
  assert.equal(f.receipt().promptRenderedAt, Date.now(), 'the idle editor renders again and publishes before the 250 ms sample');
});

test('REQ-SESSION-015 AC7: a redirected lazy session directory cannot certify readiness', async t => {
  const f = await fixture(t, { ticket: 'initial', storage: 'redirected' });
  f.render();
  assert.throws(f.receipt, { code: 'ENOENT' });
});

test('REQ-SESSION-015 AC7: a second startup question keeps the first opening time', async t => {
  const f = await fixture(t, { ticket: 'initial' });
  const firstOpenedAt = Date.now();
  f.emit('ui_prompt_start', { kind: 'confirm' });
  t.mock.timers.tick(10);
  f.emit('ui_prompt_end');
  t.mock.timers.tick(10);
  f.emit('ui_prompt_start', { kind: 'confirm' });
  assert.equal(f.questionReceipt().waiting, true);
  assert.equal(f.questionReceipt().openedAt, firstOpenedAt);
  assert.equal(f.questionReceipt().closedAt, undefined);
});

test('REQ-AGENT-272 AC3+AC6: stopping fences the terminal and aborts the admitted pre-stream turn before release', async (t) => {
  const f = await fixture(t);
  const source = f.receipt();
  let start;
  f.handleSubmission(async () => {
    f.emit('input', { source: 'interactive', text: 'already admitted' });
    await new Promise(resolve => { start = resolve; });
    f.begin();
  });
  const admitted = f.submit('already admitted');
  f.owner('stopping');
  f.tick();
  assert.equal(f.receipt().idle, false, 'an admitted input hook can look idle to Pi');
  assert.equal(f.receipt().stopRequested, undefined, 'an abort before the run exists would not stop it');
  await f.submit('not admitted');
  assert.deepEqual(f.submitted, ['already admitted']);
  assert.equal(f.draft, 'not admitted');

  f.queue('queued follow-up');
  start();
  await admitted;
  assert.equal(f.finish(), 'aborted');
  f.tick();
  const settled = f.receipt();
  for (const key of ['generation', 'pid', 'startTime', 'instance', 'ticket', 'id', 'cwd', 'path']) {
    assert.equal(settled[key], source[key], `settlement must identify the same writer: ${key}`);
  }
  assert.equal(settled.stopRequested, 'switch-7');
  assert.equal(settled.idle, true);
  assert.equal(f.closed, false, 'stop evidence must not close the source writer');
  f.owner('releasing');
  f.tick();
  assert.equal(f.closed, true);
  assert.equal(f.receipt().releaseReady, 'switch-7');
  assert.equal(f.receipt().released, true);
  assert.equal(f.receipt().stopRequested, undefined, 'abort receipt belongs only to stopping');
  assert.equal(f.receipt().draft, 'queued follow-up\n\nnot admitted');
  assert.equal(f.readTranscript(), f.transcript);
});

test('REQ-AGENT-272 AC3: agent_start catches the exact switch between polls when a before_agent_start hook unblocks', async (t) => {
  const f = await fixture(t);
  f.begin();
  f.queue('queued follow-up');
  for (const mismatch of [
    { generation: 6 }, { terminalTicket: 'stale-ticket' }, { binding: { ...f.binding, id: 'different' } },
    { target: 'terminal' }, { surface: 'chat' }, { requestId: undefined },
  ]) {
    f.owner('stopping', mismatch);
    f.tick();
    assert.equal(f.draft, 'unsent draft');
    assert.equal(f.receipt().stopRequested, undefined);
  }
  f.owner('stopping');
  f.emit('agent_start');
  assert.equal(f.receipt().stopRequested, 'switch-7');
  assert.equal(f.receipt().idle, false, 'dispatch proves neither settlement nor release');
  assert.equal(f.finish(), 'aborted');
  f.tick();
  assert.equal(f.receipt().idle, true);
  assert.equal(f.draft, 'queued follow-up\n\nunsent draft');
});

test('REQ-AGENT-272: a consumed interactive input blocks release only until its hook returns', async (t) => {
  const f = await fixture(t);
  let finishInput;
  f.handleSubmission(async () => {
    f.emit('input', { source: 'interactive', text: 'handled locally' });
    await new Promise(resolve => { finishInput = resolve; });
    // The extension consumes this input; no before_agent_start is emitted.
  });
  const submitted = f.submit('handled locally');
  f.owner('stopping');
  f.tick();
  assert.equal(f.receipt().idle, false);
  assert.equal(f.receipt().stopRequested, undefined);
  finishInput();
  await submitted;
  f.tick();
  assert.equal(f.receipt().idle, true);
  assert.equal(f.receipt().stopRequested, 'switch-7');
  f.owner('releasing');
  f.tick();
  assert.equal(f.closed, true);
  assert.equal(f.receipt().released, true);
  assert.equal(f.readTranscript(), f.transcript);
});

test('REQ-AGENT-272: normal native quit records exact retirement without forging a switch receipt', async (t) => {
  const f = await fixture(t);
  const source = f.receipt();
  f.emit('session_shutdown', { reason: 'quit' });
  const retired = f.receipt();
  assert.equal(retired.quit, true);
  assert.equal(retired.released, undefined);
  assert.equal(retired.releaseReady, undefined);
  for (const key of ['pid', 'startTime', 'generation', 'instance', 'ticket', 'id', 'cwd', 'path', 'leaf']) {
    assert.equal(retired[key], source[key], `native quit identifies the exact writer and branch: ${key}`);
  }
  assert.equal(f.readTranscript(), f.transcript);
});
