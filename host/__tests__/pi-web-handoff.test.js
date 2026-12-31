import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPiWebHandoff } from '../src/pi-web-handoff.ts';

const generation = 7;

test('records only confirmed explicit workspace switches and retains the receipt through retirement', async () => {
  const { handoff } = fixture('terminal');
  assert.equal(handoff.modeReceipt(), undefined);
  await handoff.switchTo({ generation, requestId: 'internal', target: 'chat' });
  assert.equal(handoff.modeReceipt(), undefined);
  await handoff.switchWorkspace({ generation, requestId: 'no-op', target: 'chat' });
  assert.equal(handoff.modeReceipt(), undefined);
  assert.equal((await handoff.switchWorkspace({ generation, requestId: 'explicit', target: 'terminal' })).phase, 'complete');
  assert.deepEqual(handoff.modeReceipt(), { generation, sequence: 1, surface: 'terminal' });
  await handoff.retire('stop');
  assert.deepEqual(handoff.modeReceipt(), { generation, sequence: 1, surface: 'terminal' });
});
const binding = Object.freeze({
  id: 'native-conversation',
  cwd: '/home/user/workspace',
  path: '/home/user/.pi/agent/sessions/--home-user-workspace--/native.jsonl',
});

function fixture(initialSurface, terminalAvailable) {
  let writer = initialSurface;
  let working = 0;
  let question = false;
  let finish;
  let openOutcome = 'started';
  let openingIdle = true;
  let confirmLateOwner = false;
  let deferRelease = false;
  let stopRequests = 0;
  let parkedInput = false;
  const transcript = [];
  const maybeIdle = () => {
    if (!working && !question && openingIdle) finish?.();
  };
  const handoff = createPiWebHandoff({
    generation, initialSurface, terminalAvailable,
    stopWork: async (surface) => {
      assert.equal(writer, surface);
      stopRequests++;
      question = false;
      if (!parkedInput) working = 0;
      maybeIdle();
    },
    waitForIdle: async (surface, signal) => {
      assert.equal(writer, surface);
      if (!working && !question && openingIdle) return;
      await new Promise((resolve, reject) => {
        finish = resolve;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    release: async (surface) => {
      assert.equal(writer, surface);
      assert.equal(working, 0);
      assert.equal(question, false);
      if (deferRelease) {
        deferRelease = false;
        openingIdle = false;
        return undefined;
      }
      writer = null;
      return binding;
    },
    confirmOpen: (surface, next) => confirmLateOwner && writer === surface && next === binding,
    open: async (surface, next) => {
      assert.equal(writer, null, 'the outgoing writer must have closed');
      assert.deepEqual(next, binding);
      if (openOutcome === 'not-started') return false;
      writer = surface;
      if (openOutcome === 'unknown') throw new Error('Target started without returning readiness');
      return true;
    },
  });
  return {
    handoff,
    get writer() { return writer; },
    get transcript() { return transcript; },
    get stopRequests() { return stopRequests; },
    parkInputHook() { parkedInput = true; },
    settleInputHook() { parkedInput = false; working = 0; maybeIdle(); },
    startWork(text) {
      assert.equal(handoff.permits(writer, 'work'), true);
      transcript.push(text);
      working++;
    },
    finishWork() { working--; maybeIdle(); },
    ask() { question = true; },
    answer() {
      assert.equal(handoff.permits(writer, 'settle'), true);
      question = false;
      maybeIdle();
    },
    abort() {
      assert.equal(handoff.permits(writer, 'settle'), true);
      working = 0;
      question = false;
      maybeIdle();
    },
    waitForNativeQueue() { openingIdle = false; },
    settleNativeQueue() { openingIdle = true; maybeIdle(); },
    setOpenOutcome(outcome) { openOutcome = outcome; },
    confirmLateOwner() { confirmLateOwner = true; },
    discoverWorkAtRelease() { deferRelease = true; },
  };
}

for (const [source, target] of [['chat', 'terminal'], ['terminal', 'chat']]) {
  test(`REQ-AGENT-272 AC3: ${source} requests abort before ${target} may open the saved conversation`, async () => {
    const f = fixture(source);
    f.startWork('interrupted prompt already in saved history');
    f.ask();
    f.waitForNativeQueue();
    const done = f.handoff.switchTo({ generation, requestId: 'attempt-1', target });
    assert.equal(f.handoff.permits(source, 'work'), false);
    await waitForPhase(f.handoff, 'stopping');
    assert.equal(f.stopRequests, 1, 'no normal answer is needed to request abort');
    assert.equal(f.writer, source);
    assert.equal(f.handoff.permits(target, 'read'), false);
    f.settleNativeQueue();
    assert.equal((await done).phase, 'complete');
    assert.equal(f.writer, target);
    assert.equal(f.handoff.permits(source, 'read'), false);
    assert.deepEqual(f.transcript, ['interrupted prompt already in saved history'], 'no prompt replay');
  });
}

async function waitForPhase(handoff, phase) {
  const deadline = Date.now() + 1000;
  while (handoff.status().phase !== phase) {
    assert.ok(Date.now() < deadline, `switch never reached ${phase}`);
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}

test('REQ-AGENT-272 AC2+AC5: an admitted web request cannot outlive the writer or let a stale tab reopen it', async () => {
  const f = fixture('chat');
  const finishRequest = f.handoff.admit('chat', 'work');
  assert.ok(finishRequest);
  const done = f.handoff.switchTo({ generation, requestId: 'pending-http', target: 'terminal' });
  await Promise.resolve();
  assert.equal(f.writer, 'chat', 'a request can start work after its HTTP admission');
  assert.equal(f.stopRequests, 0, 'abort must not precede dispatch of admitted work');
  assert.equal(f.handoff.admit('chat', 'work'), undefined);
  const finishRead = f.handoff.admit('chat', 'read');
  assert.ok(finishRead);
  finishRequest();
  await waitForPhase(f.handoff, 'releasing');
  assert.equal(f.writer, 'chat', 'a read can reopen the runtime until its response is drained');
  assert.equal(f.handoff.admit('chat', 'read'), undefined);
  finishRead();
  assert.equal((await done).phase, 'complete');
  assert.equal(f.handoff.admit('chat', 'read'), undefined);
  assert.equal(f.writer, 'terminal');
});

test('REQ-AGENT-272 AC3: newly observed work at the final release fence keeps the same writer waiting', async () => {
  const f = fixture('chat');
  f.discoverWorkAtRelease();
  const done = f.handoff.switchTo({ generation, requestId: 'held-settler', target: 'terminal' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.handoff.status().phase, 'stopping');
  assert.equal(f.writer, 'chat');
  assert.equal(f.handoff.permits('chat', 'settle'), true);
  assert.equal(f.handoff.permits('chat', 'work'), false);
  f.settleNativeQueue();
  assert.equal((await done).phase, 'complete');
  assert.equal(f.writer, 'terminal');
});

for (const failures of ['abort', 'idle', 'abort and idle']) {
  test(`Vibe-to-Code shares one transient retry across Abort and idle observation (${failures})`, async () => {
    let writer = 'chat';
    let abortAccepted = failures === 'idle';
    let observed = failures === 'abort';
    const unavailable = new Error('temporary private transport failure');
    const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
      canRetryStop: error => error === unavailable,
      async stopWork() {
        assert.equal(writer, 'chat');
        if (!abortAccepted) { abortAccepted = true; throw unavailable; }
      },
      async waitForIdle() {
        assert.equal(writer, 'chat');
        if (!observed) { observed = true; throw unavailable; }
      },
      async release() { writer = null; return binding; },
      async open(surface, ref) {
        assert.equal(writer, null);
        assert.deepEqual(ref, binding);
        writer = surface;
        return true;
      },
    });
    const result = await handoff.switchWorkspace({ generation, requestId: 'auto-recover', target: 'terminal' });
    if (failures === 'abort and idle') {
      assert.equal(result.phase, 'failed');
      assert.equal(writer, 'chat');
    } else {
      assert.equal(result.phase, 'complete');
      assert.equal(writer, 'terminal');
      assert.equal(handoff.permits('chat', 'work'), false);
    }
  });
}

test('REQ-AGENT-272: an explicit Code switch terminates stuck Chat and resumes its saved conversation', async () => {
  let writer = 'chat';
  let confirmExit;
  const exited = new Promise(resolve => { confirmExit = resolve; });
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    async stopWork() {},
    async waitForIdle() { throw new Error('Chat did not settle'); },
    async release() { assert.fail('ordinary release requires a settled writer'); },
    async terminateChat() {
      assert.equal(handoff.admit('chat', 'work'), undefined);
      assert.equal(handoff.admit('chat', 'read'), undefined);
      await exited;
      writer = null;
      return binding;
    },
    async open(surface, ref) {
      assert.equal(writer, null);
      assert.deepEqual(ref, binding);
      writer = surface;
      return true;
    },
  });
  const pending = handoff.switchWorkspace({ generation, requestId: 'terminate-stuck-chat', target: 'terminal' });
  await waitForPhase(handoff, 'releasing');
  assert.equal(writer, 'chat');
  assert.equal(handoff.permits('terminal', 'work'), false);
  confirmExit();
  assert.deepEqual(await pending, { phase: 'complete', requestId: 'terminate-stuck-chat',
    target: 'terminal', surface: 'terminal', resumedFromSavedBranch: true });
  assert.equal(writer, 'terminal');
});

test('REQ-AGENT-311 AC6: a missing Code primary leaves the running Chat in control', async () => {
  let available = false;
  const f = fixture('chat', () => available);
  f.startWork('still running');
  const attempt = { generation, requestId: 'missing-primary', target: 'terminal' };
  assert.deepEqual(await f.handoff.switchWorkspace(attempt), {
    phase: 'failed', surface: 'chat', target: 'terminal', requestId: attempt.requestId,
  });
  assert.equal(f.writer, 'chat');
  assert.equal(f.stopRequests, 0, 'the running turn was not interrupted');
  assert.equal(f.handoff.permits('chat', 'work'), true);
  assert.equal(f.handoff.permits('terminal', 'work'), false);
  assert.equal(f.handoff.modeReceipt(), undefined);
  available = true;
  assert.equal(f.handoff.observe().surface, 'chat', 'passive reads cannot switch writers');
  assert.equal((await f.handoff.switchWorkspace(attempt)).phase, 'complete');
  assert.equal(f.writer, 'terminal');
  assert.deepEqual(f.transcript, ['still running']);
  assert.deepEqual(f.handoff.modeReceipt(), { generation, sequence: 1, surface: 'terminal' });
});

test('REQ-AGENT-272: Code stays closed if fallback cannot confirm Chat exited', async () => {
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    async stopWork() {},
    async waitForIdle() { throw new Error('Chat did not settle'); },
    async release() { assert.fail('ordinary release requires a settled writer'); },
    async terminateChat() { throw new Error('Chat exit could not be confirmed'); },
    async open() { assert.fail('Code must not become a second writer'); },
  });
  const result = await handoff.switchWorkspace({ generation, requestId: 'unconfirmed-exit', target: 'terminal' });
  assert.equal(result.phase, 'uncertain');
  assert.equal(handoff.permits('terminal', 'work'), false);
});

test('REQ-AGENT-272: an unconfirmed Chat operation keeps Code fenced', async () => {
  let firstObservation = true;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    canRetryStop: () => false,
    async stopWork() {},
    async waitForIdle() {
      if (firstObservation) { firstObservation = false; throw new Error('Chat mutation unconfirmed'); }
    },
    async release() { return binding; },
    async open() { return true; },
  });
  const result = await handoff.switchWorkspace({ generation, requestId: 'uncertain-source', target: 'terminal' });
  assert.equal(result.phase, 'failed');
  assert.equal(result.surface, 'chat');
  assert.equal(handoff.permits('terminal', 'work'), false);
});

test('REQ-AGENT-272 AC2: an empty conversation switches without another prompt', async () => {
  const f = fixture('chat');
  const status = await f.handoff.switchTo({ generation, requestId: 'empty', target: 'terminal' });
  assert.equal(status.phase, 'complete');
  assert.equal(f.writer, 'terminal');
  assert.deepEqual(f.transcript, []);
});

test('REQ-AGENT-272 AC6: cancellation before abort keeps the turn; after abort it cannot undo the stop', async () => {
  const f = fixture('chat');
  f.startWork('ongoing turn');
  f.parkInputHook();
  const cancelled = f.handoff.switchTo({ generation, requestId: 'cancelled', target: 'terminal' });
  assert.equal(f.handoff.cancel({ generation, requestId: 'cancelled' }), true);
  assert.equal((await cancelled).phase, 'cancelled');
  assert.equal(f.stopRequests, 0);
  assert.equal(f.handoff.permits('chat', 'work'), true);
  const done = f.handoff.switchTo({ generation, requestId: 'held-input', target: 'terminal' });
  await waitForPhase(f.handoff, 'stopping');
  assert.equal(f.stopRequests, 1);
  assert.equal(f.handoff.cancel({ generation, requestId: 'held-input' }), false);
  assert.equal(f.writer, 'chat', 'an acknowledged abort cannot retire a writer with a parked input hook');
  f.settleInputHook();
  assert.equal((await done).phase, 'complete');
  assert.equal(f.writer, 'terminal');
});

test('REQ-AGENT-272 AC2+AC5: stale attempts and target startup failures never open another writer', async () => {
  const f = fixture('chat');
  await assert.rejects(f.handoff.switchTo({ generation: generation - 1, requestId: 'stale', target: 'terminal' }));
  assert.equal(f.writer, 'chat');
  f.setOpenOutcome('not-started');
  assert.equal((await f.handoff.switchTo({ generation, requestId: 'transfer', target: 'terminal' })).phase, 'failed');
  assert.equal(f.writer, null);
  assert.equal(f.handoff.permits('chat', 'read'), false);
  f.setOpenOutcome('started');
  assert.equal((await f.handoff.switchTo({ generation, requestId: 'transfer', target: 'terminal' })).phase, 'complete');
  assert.equal(f.writer, 'terminal');
});

test('REQ-AGENT-272 AC2: an ambiguous launch rejects new owners until the original launch is resolved', async () => {
  const f = fixture('chat');
  f.setOpenOutcome('unknown');
  const attempt = { generation, requestId: 'lost-response', target: 'terminal' };
  assert.equal((await f.handoff.switchTo(attempt)).phase, 'uncertain');
  assert.equal(f.writer, 'terminal');
  assert.equal(f.handoff.admit('chat', 'read'), undefined);
  assert.equal(f.handoff.admit('terminal', 'work'), undefined);
  await assert.rejects(f.handoff.switchTo({ generation, requestId: 'other-tab', target: 'chat' }));
  assert.equal((await f.handoff.switchTo(attempt)).phase, 'uncertain');
  assert.equal(f.writer, 'terminal');
  f.confirmLateOwner();
  assert.equal((await f.handoff.switchTo(attempt)).phase, 'complete');
  assert.equal(f.handoff.permits('terminal', 'work'), true);
  assert.equal(f.handoff.permits('chat', 'read'), false);
});

test('REQ-AGENT-272: a late exact Code receipt completes the switch without another launch', async () => {
  const f = fixture('chat');
  f.setOpenOutcome('unknown');
  const attempt = { generation, requestId: 'late-code', target: 'terminal' };
  assert.equal((await f.handoff.switchWorkspace(attempt)).phase, 'uncertain');
  assert.equal(f.handoff.observe().phase, 'uncertain');
  assert.equal(f.handoff.permits('terminal', 'work'), false);
  f.confirmLateOwner();
  assert.deepEqual(f.handoff.observe(), { requestId: attempt.requestId, target: 'terminal', phase: 'complete', surface: 'terminal' });
  assert.deepEqual(f.handoff.modeReceipt(), { generation, sequence: 1, surface: 'terminal' });
});

test('REQ-AGENT-272: timeout of the initial Chat writer exposes only the verified same-transcript retry', async () => {
  const opened = [];
  const handoff = createPiWebHandoff({
    generation, initialSurface: 'chat',
    stopWork: async () => { assert.fail('initial Chat has no outgoing writer'); },
    waitForIdle: async () => { assert.fail('initial Chat has no outgoing writer'); },
    release: async () => { assert.fail('initial Chat has no outgoing writer'); },
    open: async (surface, transcript) => {
      opened.push({ surface, transcript });
      return opened.length > 1;
    },
  });
  const requestId = 'first-chat';
  assert.equal((await handoff.openInitialChat(requestId, binding)).phase, 'failed');
  assert.equal(handoff.admit('chat', 'work'), undefined);
  await assert.rejects(handoff.switchTo({ generation, requestId: 'other', target: 'terminal' }));
  assert.equal((await handoff.switchTo({ generation, requestId, target: 'chat' })).phase, 'complete');
  assert.deepEqual(opened, [{ surface: 'chat', transcript: binding }, { surface: 'chat', transcript: binding }]);
});

test('REQ-AGENT-272: an unconfirmed Chat startup retirement cannot dispatch another writer', async () => {
  const f = fixture('terminal');
  f.setOpenOutcome('unknown');
  const attempt = { generation, requestId: 'unknown-chat', target: 'chat' };
  assert.equal((await f.handoff.switchTo(attempt)).phase, 'uncertain');
  assert.equal(f.writer, 'chat');
  assert.equal(f.handoff.admit('chat', 'read'), undefined);
  await assert.rejects(f.handoff.switchTo({ generation, requestId: 'different', target: 'terminal' }));
  assert.equal((await f.handoff.switchTo(attempt)).phase, 'uncertain');
  assert.equal(f.writer, 'chat');
});

test('REQ-AGENT-273: only an explicit native re-entry can request a new Terminal grant', async () => {
  const f = fixture('terminal');
  const request = { generation, target: 'terminal', requestId: 'native-reentry' };
  assert.equal((await f.handoff.switchTo(request)).phase, 'active');
  assert.equal(f.stopRequests, 0, 'an ordinary same-surface switch does not relaunch Pi');
  assert.equal((await f.handoff.switchTo(request, true)).phase, 'complete');
  assert.equal(f.stopRequests, 1, 'explicit restart goes through the existing release fence');
  assert.equal(f.writer, 'terminal');
});

test('REQ-AGENT-273: a safely revoked native re-entry leaves Terminal selected', async () => {
  const f = fixture('terminal');
  f.setOpenOutcome('not-started');
  const result = await f.handoff.switchTo({ generation, target: 'terminal', requestId: 'interrupted' }, true);
  assert.deepEqual(result, { phase: 'active', surface: 'terminal' });
  assert.equal(f.writer, null);
  assert.equal(f.handoff.admit('chat', 'work'), undefined);
});

test('REQ-AGENT-273: a possibly consumed native re-entry remains fenced', async () => {
  const f = fixture('terminal');
  f.setOpenOutcome('unknown');
  const result = await f.handoff.switchTo({ generation, target: 'terminal', requestId: 'unconfirmed' }, true);
  assert.equal(result.phase, 'uncertain');
  await assert.rejects(f.handoff.switchTo({ generation, target: 'chat', requestId: 'different' }));
  assert.equal(f.handoff.admit('chat', 'work'), undefined);
  assert.equal(f.writer, 'terminal');
});

test('REQ-AGENT-272: a rejected candidate cannot reopen or replace the committed transcript', async () => {
  let writer = binding;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    stopWork: async () => {}, waitForIdle: async () => {},
    release: async () => { writer = null; return binding; },
    open: async (_surface, transcript) => { writer = transcript; return true; },
  });
  const requestId = 'missing-candidate';
  const result = await handoff.rebindChat({ generation, requestId }, async () => { throw new Error('missing'); });
  assert.equal(result.phase, 'failed');
  assert.equal(handoff.status().recovery, 'reopen-session');
  assert.equal(writer, null);
  await assert.rejects(handoff.switchTo({ generation, requestId, target: 'chat' }), /unavailable/);
  assert.equal(writer, null, 'an explicit retry cannot substitute the previous or a new transcript');
  await handoff.retire('stop');
});

test('REQ-AGENT-272/274: explicit Chat selection releases first and Stop joins the exact transfer', async () => {
  const next = { ...binding, id: 'second', path: '/workspace/second.jsonl' };
  let writer = binding;
  let finishOpen;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    stopWork: async () => assert.ok(writer), waitForIdle: async () => {},
    release: async () => { const previous = writer; writer = null; return previous; },
    async open(surface, destination) {
      assert.equal(surface, 'chat');
      assert.equal(writer, null);
      writer = destination;
      await new Promise(resolve => { finishOpen = resolve; });
      return true;
    },
  });
  const finishWork = handoff.admit('chat', 'work');
  const selection = handoff.rebindChat({ generation, requestId: 'explicit' }, async () => {
    assert.equal(writer, null);
    return next;
  });
  assert.equal(handoff.admit('chat', 'work'), undefined);
  await assert.rejects(handoff.rebindChat({ generation, requestId: 'other' }, async () => binding));
  finishWork();
  await waitForPhase(handoff, 'opening');
  assert.equal(writer, next);
  assert.equal(handoff.admit('chat', 'work'), undefined);
  const retired = handoff.retire('stop');
  await assert.rejects(handoff.switchTo({ generation, requestId: 'late', target: 'terminal' }));
  finishOpen();
  await selection;
  await retired;
  assert.equal(writer, null);
  assert.equal(handoff.admit('chat', 'read'), undefined);
});

test('REQ-AGENT-330: same-ID Chat replacement stops the active turn before replacing and reopening', async () => {
  let working = true;
  let current = 'old transcript';
  let owns = true;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    async stopWork() { working = false; },
    async waitForIdle() { assert.equal(working, false, 'the active turn must be interrupted'); },
    async release() { owns = false; return binding; },
    async open(surface, next) {
      assert.equal(surface, 'chat');
      assert.deepEqual(next, binding);
      assert.equal(owns, false);
      assert.equal(current, 'cloned transcript');
      owns = true;
      return true;
    },
  });
  const result = await handoff.rebindChat({ generation, requestId: 'approved-same-id-replacement' }, async () => {
    assert.equal(owns, false, 'replacement cannot overwrite an open writer');
    current = 'cloned transcript';
    return binding;
  });
  assert.equal(result.phase, 'complete');
  assert.equal(result.surface, 'chat');
  assert.equal(owns, true);
});

test('REQ-AGENT-330: Terminal rebind fences work, stops the old writer and opens the same ID', async () => {
  let writer = 'old';
  let working = true;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'terminal',
    async stopWork() { assert.equal(writer, 'old'); working = false; },
    async waitForIdle() { assert.equal(working, false); },
    async release() { writer = null; return binding; },
    async open(surface, next) {
      assert.equal(surface, 'terminal');
      assert.deepEqual(next, binding);
      assert.equal(writer, null);
      writer = 'reopened';
      return true;
    },
  });
  const result = handoff.rebindTerminal({ generation, requestId: 'approved-same-terminal' }, async () => {
    assert.equal(writer, null, 'the source must release before installing a same-ID transcript');
    return binding;
  });
  assert.equal(handoff.permits('terminal', 'work'), false);
  assert.equal((await result).phase, 'complete');
  assert.equal(writer, 'reopened');
  assert.equal(handoff.modeReceipt(), undefined);
});

test('REQ-AGENT-330: uncertain Terminal retirement never installs or opens the imported transcript', async () => {
  const handoff = createPiWebHandoff({ generation, initialSurface: 'terminal',
    async stopWork() {}, async waitForIdle() {},
    async release() { throw new Error('writer exit not confirmed'); },
    async open() { assert.fail('an unconfirmed writer must not be superseded'); },
  });
  const result = await handoff.rebindTerminal({ generation, requestId: 'unconfirmed-terminal' }, async () => {
    assert.fail('the destination must not be materialized before release');
  });
  assert.equal(result.phase, 'uncertain');
  assert.equal(handoff.permits('terminal', 'work'), false);
});

test('REQ-SESSION-011: ambiguous retirement does not certify transcript preparation', async () => {
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    stopWork: async () => {}, waitForIdle: async () => {},
    release: async () => { throw new Error('unconfirmed release'); },
    open: async () => { throw new Error('Stop must not open a writer'); },
  });
  await assert.rejects(handoff.retire('stop'), /retire/);
  assert.equal(handoff.admit('chat', 'work'), undefined);
  await assert.rejects(handoff.switchTo({ generation, requestId: 'late', target: 'terminal' }));
});


test('REQ-AGENT-272 AC2: retry after a failed Chat drain releases the source and opens the original candidate', async () => {
  const candidate = { ...binding, id: 'second', path: '/workspace/second.jsonl' };
  let writer = binding;
  let blocked = true;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    stopWork: async () => {},
    waitForIdle: async () => { if (blocked) throw new Error('drain failed'); },
    release: async () => { const previous = writer; writer = null; return previous; },
    open: async (_surface, next) => { assert.equal(writer, null); writer = next; return true; },
  });
  const requestId = 'retry-drain';
  const result = await handoff.rebindChat({ generation, requestId }, async () => {
    assert.equal(writer, null, 'the candidate must not be prepared while the source owns Chat');
    return candidate;
  });
  assert.deepEqual(result, { requestId, target: 'chat', phase: 'failed', surface: 'chat' });
  assert.equal(writer, binding);
  blocked = false;
  const retry = await handoff.switchTo({ generation, requestId, target: 'chat' });
  assert.deepEqual(retry, { requestId, target: 'chat', phase: 'complete', surface: 'chat' });
  assert.equal(writer, candidate);
});

test('REQ-AGENT-272: retry after proven failed attachment opens only that exact candidate', async () => {
  const candidate = { ...binding, id: 'second', path: '/workspace/second.jsonl' };
  let writer = binding;
  let available = false;
  const handoff = createPiWebHandoff({ generation, initialSurface: 'chat',
    stopWork: async () => {}, waitForIdle: async () => {},
    release: async () => { writer = null; return binding; },
    open: async (_surface, next) => {
      if (!available) return false;
      writer = next;
      return true;
    },
  });
  const requestId = 'exact-candidate';
  assert.equal((await handoff.rebindChat({ generation, requestId }, async () => candidate)).phase, 'failed');
  assert.equal(writer, null);
  available = true;
  await handoff.switchTo({ generation, requestId, target: 'chat' });
  assert.equal(writer, candidate);
});
