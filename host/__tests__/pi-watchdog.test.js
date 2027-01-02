import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchPiSubagentsNotifications } from '../../scripts/patch-pi-subagents-notifications.mjs';
import { importPiExtension } from './fixtures/pi-extension-module.mjs';

function preparedModule(t, path) {
  const pinned = fileURLToPath(new URL('../../preseed/agents/pi/node_modules', import.meta.url));
  const deps = existsSync(pinned) ? pinned : '/opt/codeflare/pi-agent/npm/node_modules';
  const root = mkdtempSync(join(tmpdir(), 'pi-watchdog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(deps, join(root, 'node_modules'), 'dir');
  const agents = join(root, 'agents');
  cpSync(join(deps, '@gotgenes/pi-subagents'), agents, { recursive: true });
  const capture = JSON.parse(readFileSync(new URL('../__fixtures__/pi-subagents-27.0.0-source.json', import.meta.url)));
  for (const [path, content] of Object.entries(capture.sources)) writeFileSync(join(agents, path), content);
  patchPiSubagentsNotifications(agents);
  const { createJiti } = createRequire(join(deps, '@earendil-works/pi-coding-agent/package.json'))('jiti');
  return createJiti(import.meta.url, { fsCache: false }).import(join(agents, path));
}

test('REQ-AGENT-367: widget animation stays within one projection per visible unchanged session and follows context changes', async t => {
  const { AgentWidget } = await preparedModule(t, 'src/ui/agent-widget.ts');
  let leaf = 'first', percent = 41, budget = 1;
  const session = {
    sessionManager: { getSessionId: () => 'child', getLeafId: () => leaf },
    model: { api: 'test', contextWindow: 10000 },
    getContextUsage() {
      if (--budget < 0) throw new Error('history read budget exhausted');
      return { percent };
    },
  };
  const running = { id: 'one', type: 'worker', isBackground: true, description: 'Visible job', startedAt: Date.now(),
    status: 'running', toolUses: 1, activeTools: new Map(), responseText: '', lifetimeUsage: { input: 20, output: 10, cacheWrite: 0 },
    subagentSession: { session }, getContextPercent: () => session.getContextUsage().percent };
  const dormant = { ...running, id: 'two', description: 'Old job', status: 'completed', completedAt: Date.now(),
    getContextPercent() { throw new Error('finished jobs must not read history'); },
    get subagentSession() { throw new Error('finished jobs must not read history'); } };
  const widget = new AgentWidget({ listAgents: () => [dormant, running] }, { resolveAgentConfig: name => ({ name }) });
  t.after(() => widget.dispose());
  let component;
  widget.setUICtx({ setStatus() {}, setWidget(_, factory) {
    component = factory?.({ terminal: { columns: 160, rows: 60 }, requestRender() {} }, { fg: (_, s) => s, bold: s => s });
  } });
  widget.update();
  const frame = () => component.render().join('\n');
  assert.match(frame(), /Old job/);
  widget.onTurnStart();
  assert.doesNotMatch(frame(), /Old job/);
  for (let i = 0; i < 10; i++) assert.match(frame(), /Visible job.*41%/);
  leaf = 'compaction'; percent = null; budget = 1;
  assert.doesNotMatch(frame(), /41%/);
  leaf = 'reply'; percent = 23; budget = 1;
  assert.match(frame(), /23%/);
  session.model.contextWindow *= 2; percent = 12; budget = 1;
  assert.match(frame(), /12%/);
  session.model = { ...session.model, api: 'pi-virtual' }; budget = 2;
  percent = 19; assert.match(frame(), /19%/);
  percent = 28; assert.match(frame(), /28%/);
  running.subagentSession = undefined;
  assert.doesNotMatch(frame(), /28%/);
});

// Exercise the actual prepared lifecycle with only inference and tool timing simulated.
async function lifecycle(t) {
  const { Subagent } = await preparedModule(t, 'src/lifecycle/subagent.ts');
  return async (type, isBackground = true, setup) => {
    const listeners = new Set();
    const started = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const agent = new Subagent({ id: type, type, isBackground, execution: {
      prompt: 'fixture', createSubagentSession: async () => {
        if (setup) await setup.promise;
        return {
          subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          runTurnLoop(_, { signal }) { started.resolve(signal); return answer.promise; },
        };
      },
    } });
    agent.start();
    return { agent, signal: setup ? undefined : await started.promise,
      emit(event) { for (const fn of listeners) fn({ type: event, toolName: 'bash', assistantMessageEvent: { type: 'thinking_delta' } }); },
      async finish(error) {
        if (error) answer.reject(error);
        else answer.resolve({ responseText: 'ok', turnBudget: { phase: 'complete' } });
        await agent.promise;
        assert.equal(listeners.size, 0);
      },
    };
  };
}

test('REQ-MEM-016: streaming does not extend first-tool time or release an unsettled worker', async t => {
  const start = await lifecycle(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  for (const type of ['memory-capture', 'vault-extract', 'transcript-trim', 'spec-reviewer', 'doc-updater', 'code-reviewer', 'ci-monitor']) {
    const run = await start(type);
    const initial = run.agent.lastProgressAt;
    t.mock.timers.tick(89_999);
    run.emit('message_update');
    assert.equal(run.signal.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(run.signal.aborted, true, type);
    assert.equal(run.agent.lastProgressAt, initial);
    assert.equal(run.agent.status, 'running');
    await run.finish();
    assert.equal(run.agent.status, 'error');
    assert.match(run.agent.error, /^Watchdog timeout: first tool/);
  }
});

test('REQ-AGENT-068: active tools suspend inference time and healthy CI can exceed ten minutes', async t => {
  const start = await lifecycle(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const ci = await start('ci-monitor');
  const review = await start('spec-reviewer');
  const healthy = await start('ci-monitor');
  for (const run of [ci, review, healthy]) run.emit('tool_execution_start');
  t.mock.timers.tick(599_999);
  assert.equal(review.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(review.signal.aborted, true);
  await review.finish(new Error('aborted'));
  assert.match(review.agent.error, /^Watchdog timeout:/);
  t.mock.timers.tick(180_000);
  assert.equal(ci.signal.aborted, false);
  healthy.emit('tool_execution_end');
  await healthy.finish();
  ci.emit('tool_execution_end');
  t.mock.timers.tick(179_999);
  ci.emit('message_update');
  assert.equal(ci.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(ci.signal.aborted, true);
  await ci.finish();
  assert.equal(healthy.agent.status, 'completed');
  assert.equal(healthy.signal.aborted, false);
  for (const run of [await start('general-purpose'), await start('memory-capture', false)]) {
    t.mock.timers.tick(901_000);
    assert.equal(run.signal.aborted, false);
    await run.finish();
  }
  const failed = await start('vault-extract');
  await failed.finish(new Error('ordinary failure'));
  const stopped = await start('memory-capture');
  stopped.agent.abort();
  await stopped.finish();
  t.mock.timers.tick(901_000);
  assert.equal(stopped.agent.status, 'stopped');
  assert.equal(failed.agent.error, 'ordinary failure');
  assert.equal(failed.signal.aborted, false);
});

test('REQ-MEM-015: maintenance owners count consecutive stalls once across duplicate delivery and respect stop', async () => {
  const { buildPublicExtractionRequest, buildPublicTranscriptTrimRequest, extractionTranscriptFacts, extractionDue } = await importPiExtension('memory-vault-helpers');
  const requestId = 'c11bfbe1-7e00-4aad-97dd-855139c31175';
  for (const job of ['memory-capture', 'vault-extract', 'transcript-trim']) {
    const entries = [];
    const due = () => extractionDue(extractionTranscriptFacts({ entries, requestId, job, now: Date.now(), successQualifies: () => false }));
    const add = (reminder, status) => {
      const input = { job, requestId, reminder, promptFile: '/p', varsFile: '/v' };
      const request = job === 'transcript-trim' ? buildPublicTranscriptTrimRequest(input) : buildPublicExtractionRequest(input);
      const id = `call-${reminder}`;
      const notice = { type: 'custom_message', customType: 'subagent-notification', content: `<tool-use-id>${id}</tool-use-id><status>${status}</status>` };
      entries.push({ type: 'custom_message', customType: 'background-extraction-launch', details: { items: [{ jobType: job, requestId, reminder, request }] } },
        { type: 'message', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'subagent', arguments: request }] } }, notice, notice);
    };
    const stall = 'Error: Watchdog timeout: first tool';
    add(0, stall);
    const notices = entries.splice(-2);
    entries.at(-1).timestamp = new Date(Date.now() - 3_600_000).toISOString();
    assert.equal(due().kind, 'none');
    const rejected = { type: 'message', message: { role: 'toolResult', toolName: 'subagent', toolCallId: 'call-0',
      content: [{ type: 'text', text: 'Cannot spawn: agent disabled' }] } };
    entries.push(rejected, rejected);
    assert.deepEqual(due(), { kind: 'launch', reminder: 1 });
    entries.splice(-2);
    entries.push(...notices);
    assert.deepEqual(due(), { kind: 'launch', reminder: 1 });
    entries.length = 0;
    [stall, 'Error: ordinary failure', stall, stall].forEach((status, i) => {
      add(i, status);
      assert.deepEqual(due(), { kind: 'launch', reminder: i + 1 });
    });
    add(4, stall);
    assert.equal(due().kind, 'giveup', job);
    for (const status of ['Stopped (user request)', 'Stopped before starting']) {
      entries.length = 0;
      add(0, status);
      assert.equal(due().kind, 'none');
    }
  }
});

test('REQ-MEM-015: consumed maintenance outcomes require an exact receipt and count once', async () => {
  const { buildPublicExtractionRequest, buildPublicTranscriptTrimRequest, extractionTranscriptFacts, extractionDue } = await importPiExtension('memory-vault-helpers');
  const requestId = 'c11bfbe1-7e00-4aad-97dd-855139c31175';
  for (const job of ['memory-capture', 'vault-extract', 'transcript-trim']) {
    const entries = [];
    const facts = (qualified = false) => extractionTranscriptFacts({ entries, requestId, job, now: Date.now(), successQualifies: () => qualified });
    for (let reminder = 0; reminder < 3; reminder++) {
      const input = { job, requestId, reminder, promptFile: '/p', varsFile: '/v' };
      const request = job === 'transcript-trim' ? buildPublicTranscriptTrimRequest(input) : buildPublicExtractionRequest(input);
      const agentId = `agent-${reminder}`;
      const call = (name, id, args) => ({ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] } });
      const result = (toolName, toolCallId, details) => ({ type: 'message', message: { role: 'toolResult', toolName, toolCallId, details } });
      const record = (status, error) => ({ type: 'custom', customType: 'subagents:record', data: { id: agentId, type: job, completedAt: Date.now(), status, error } });
      entries.push({ type: 'custom_message', customType: 'background-extraction-launch', details: { items: [{ jobType: job, requestId, reminder, request }] } },
        call('subagent', `launch-${reminder}`, request), result('subagent', `launch-${reminder}`, { agentId, subagentType: job, status: 'background' }),
        call('get_subagent_result', `get-${reminder}`, { agent_id: agentId }));
      const pulled = (status, error) => result('get_subagent_result', `get-${reminder}`, { agentId, displayName: job, status, error });
      entries.push(pulled('running'), result('get_subagent_result', 'unknown', { agentId, status: 'completed' }));
      assert.equal(facts(true).state, 'running');
      if (!reminder) {
        for (const carrier of [record, pulled]) {
          entries.push(carrier('completed'));
          assert.equal(facts(true).state, 'succeeded');
          assert.equal(facts().state, 'failed');
          entries.pop();
          entries.push(carrier('aborted'));
          assert.deepEqual(extractionDue(facts(true)), { kind: 'launch', reminder: 1 }, job);
          entries.pop();
          entries.push(carrier('stopped'));
          assert.equal(extractionDue(facts()).kind, 'none');
          entries.pop();
        }
      }
      const error = 'Watchdog timeout: first tool';
      if (reminder !== 1) entries.push(record('error', error));
      if (reminder !== 0) entries.push(pulled('error', error));
      assert.deepEqual(extractionDue(facts()), reminder === 2 ? { kind: 'giveup' } : { kind: 'launch', reminder: reminder + 1 });
    }
  }
});

test('REQ-AGENT-337: session setup consumes the first-tool deadline and settles before failure', async t => {
  const start = await lifecycle(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const setup = Promise.withResolvers();
  const run = await start('vault-extract', true, setup);
  t.mock.timers.tick(90_000);
  assert.equal(run.agent.status, 'running');
  assert.equal(run.agent.latestRun.aborted, true);
  setup.resolve();
  await run.agent.promise;
  assert.match(run.agent.error, /^Watchdog timeout: first tool/);
  const failed = Promise.withResolvers();
  const early = await start('vault-extract', true, failed);
  failed.reject(new Error('setup failed'));
  await early.agent.promise;
  t.mock.timers.tick(600_000);
  assert.equal(early.agent.error, 'setup failed');
  assert.equal(early.agent.latestRun.aborted, false);
});
