import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerOperatorLifecycle } from '../extensions/operator-lifecycle.ts';

const hash = text => createHash('sha256').update(text).digest('hex');
const submission = `3.${Date.now() * 1000}.26746e2b-f136-4392-be87-73d24831c0ce`;
const manager = session => ({ getSessionId: () => session, getSessionFile: () => '/fixture/session.jsonl', getBranch: () => [] });
const marked = (text, stamp = submission) => `${text}\n[codeflare-request:${stamp}]`;

test('REQ-OPERATOR-226: the browser handoff sends only the matching original business request to the selected Pi conversation', async () => {
  const messages = [];
  let command;
  registerOperatorLifecycle({ registerCommand(name, value) { if (name === 'operator-request') command = value; }, on() {}, registerTool() {} },
    async () => Response.json({ id, text: prompt }));
  const ctx = { mode: 'rpc', sessionManager: manager('selected'), isIdle: () => true,
    sendUserMessage: async text => messages.push(text), ui: { notify() {} } };
  await command.handler(`${hash(prompt)} ${submission}`, { ...ctx, mode: 'tui' });
  await command.handler(`${'a'.repeat(64)} ${submission}`, ctx);
  await command.handler(`${hash(prompt)} ${submission}`, { ...ctx, isIdle: () => false });
  assert.deepEqual(messages, []);
  await command.handler(`${hash(prompt)} ${submission}`, ctx);
  assert.deepEqual(messages, []);
  await command.handler(`${hash(prompt)} ${next}`, ctx);
  assert.equal(messages.length, 1);
  assert.equal(messages[0], prompt);
});
test('REQ-OPERATOR-226: Code handoff never submits a draft or injects shell text and detaches on shutdown', async () => {
  const messages = [], events = {};
  let input, draft = 'do not submit';
  const ctx = { mode: 'tui', hasUI: true, isIdle: () => true, sessionManager: manager('code'),
    ui: { onTerminalInput(fn) { input = fn; return () => { input = undefined; }; }, getEditorText: () => draft, notify() {} } };
  registerOperatorLifecycle({ registerTool() {}, on(key, fn) { events[key] = fn; }, sendUserMessage(text) { messages.push(text); } },
    async () => Response.json({ id, text: prompt }));
  await events.session_start({}, ctx);
  const frame = `\u001bPcodeflare;operator-request;${hash(prompt)} ${submission}\u001b\\`;
  assert.equal(input('unrelated'), undefined);
  assert.deepEqual(input(frame), { consume: true });
  assert.deepEqual(messages, []);
  draft = '';
  assert.deepEqual(input(frame), { consume: true });
  await flush();
  assert.deepEqual(messages, []);
  assert.deepEqual(input(frame.replace(submission, next)), { consume: true });
  await flush();
  assert.equal(messages.length, 1);
  assert.equal(messages[0], prompt);
  await events.session_shutdown({}, ctx);
  assert.equal(input, undefined);
});

const prompt = 'Create and test a private release brief for owner/project.';
const id = '537ca9c8-d615-4e51-95a0-f2fdc41b1ee2';
const build = `${'a'.repeat(64)}.${'b'.repeat(64)}`;

const next = `3.${Number(submission.split('.')[1]) + 1}.a41d1fc2-d4df-4f4f-9658-645f3e414d09`;
const laterId = 'dfaa8c2b-a62b-4e8e-a5a2-5328466b3618';
const flush = () => new Promise(resolve => setImmediate(resolve));
async function panel(surface, parent) {
  const events = {}, messages = [];
  let input, command;
  const ctx = { mode: surface === 'Code' ? 'tui' : 'rpc', hasUI: true, isIdle: () => true, sessionManager: manager('selected'),
    ui: { onTerminalInput(listener) { input = listener; return () => {}; }, getEditorText: () => '', notify() {} },
    sendUserMessage: async text => messages.push(text) };
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool() {},
    registerCommand(name, value) { if (name === 'operator-request') command = value; } }, async (url, init) => {
    const headers = new Headers(init.headers);
    const token = headers.get('x-codeflare-submission');
    if (headers.get('x-codeflare-request') !== hash(prompt)) return Response.json({}, { status: 403 });
    return parent(token, url.endsWith('/cancel'), init.body);
  });
  await events.session_start({}, ctx);
  const deliver = token => {
    const args = `${hash(prompt)} ${token}`;
    if (surface === 'Vibe') return command.handler(args, ctx);
    assert.deepEqual(input(`\u001bPcodeflare;operator-request;${args}\u001b\\`), { consume: true });
    return flush();
  };
  return { deliver, events, ctx, messages };
}

for (const surface of ['Code', 'Vibe']) test(`REQ-OPERATOR-238: ${surface} cannot replay a superseded panel lookup or revoke its successor`, async () => {
  const live = new Set([submission]);
  let release, confirmNext;
  const pending = new Promise(resolve => { release = resolve; });
  const successor = new Promise(resolve => { confirmNext = resolve; });
  const { deliver, events, ctx, messages } = await panel(surface, async (token, cancel) => {
    if (!live.has(token)) return Response.json({}, { status: 403 });
    if (cancel) {
      live.delete(token);
      return Response.json({ cancelled: true });
    }
    await (token === submission ? pending : successor);
    return Response.json({ id: token === submission ? id : laterId, text: prompt });
  });
  const first = deliver(submission);
  if (surface === 'Code') await events.input({ source: 'interactive', text: 'Different request' }, ctx);
  else await events.agent_settled({ aborted: true }, ctx);
  assert.equal(live.has(submission), false);
  live.add(next);
  const second = deliver(next);
  release();
  await first;
  await deliver(submission);
  assert.deepEqual(messages, []);
  confirmNext();
  await second;
  await new Promise(resolve => setImmediate(resolve));
  await deliver(submission);
  assert.deepEqual([...live], [next]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0], prompt);
});

for (const surface of ['Code', 'Vibe']) {
  test(`REQ-OPERATOR-238: ${surface} declines only the unready handoff and preserves a pending request`, async () => {
    const live = new Set([submission, next]);
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const { deliver, ctx, messages } = await panel(surface, async (token, cancel, body) => {
      if (cancel) {
        if (JSON.parse(body).issuedOnly) live.delete(token);
        return Response.json({ cancelled: true });
      }
      if (token === submission) await pending;
      return Response.json({ id: token === submission ? id : laterId, text: prompt });
    });
    const first = deliver(submission);
    ctx.isIdle = () => false;
    await deliver(submission);
    await deliver(next);
    assert.deepEqual([...live], [submission]);
    ctx.isIdle = () => true;
    await deliver(next);
    assert.deepEqual(messages, []);
    release();
    await first;
    await flush();
    assert.equal(messages.length, 1);
    assert.equal(messages[0], prompt);
  });

  test(`REQ-OPERATOR-238: ${surface} rejects replay during and after a lost panel cancellation but accepts a fresh request`, async () => {
    let fail = true, started, finish;
    const cancelling = new Promise(resolve => { started = resolve; });
    const delayed = new Promise(resolve => { finish = resolve; });
    const { deliver, messages } = await panel(surface, async (token, cancel) => {
      if (cancel) { started(); await delayed; throw Error('Cancellation lost'); }
      if (fail) { fail = false; throw Error('Lookup interrupted'); }
      return Response.json({ id: token === submission ? id : laterId, text: prompt });
    });
    const first = deliver(submission);
    await cancelling;
    await deliver(submission);
    assert.deepEqual(messages, []);
    finish();
    await first;
    await flush();
    await deliver(submission);
    assert.deepEqual(messages, []);
    await deliver(next);
    assert.equal(messages.length, 1);
    assert.equal(messages[0], prompt);
  });

  for (const outcome of ['denied', 'confirmed', 'stopped']) test(`REQ-OPERATOR-238: ${surface} preserves pending delivery until verified supersession or stop (${outcome})`, async () => {
    const live = new Set([submission]);
    let release, answer;
    const firstReply = new Promise(resolve => { release = resolve; });
    const secondReply = new Promise(resolve => { answer = resolve; });
    const { deliver, messages, events, ctx } = await panel(surface, async (token, cancel) => {
      if (cancel) {
        live.delete(token);
        return Response.json({ cancelled: true });
      }
      if (token === submission) {
        await firstReply;
        return Response.json({ id, text: prompt });
      }
      await secondReply;
      if (outcome === 'denied') return Response.json({}, { status: 403 });
      return Response.json({ id: laterId, text: prompt });
    });
    const first = deliver(submission);
    const second = deliver(next);
    assert.deepEqual([...live], [submission]);
    if (outcome !== 'denied') { live.clear(); live.add(next); }
    if (outcome === 'stopped') await events.agent_settled({ aborted: true }, ctx);
    answer();
    await second;
    await flush();
    assert.equal(messages.length, outcome === 'confirmed' ? 1 : 0);
    release();
    await first;
    await flush();
    assert.deepEqual([...live], outcome === 'stopped' ? [] : [outcome === 'denied' ? submission : next]);
    assert.equal(messages.length, outcome === 'stopped' ? 0 : 1);
  });
}

for (const source of ['interactive', 'rpc']) test(`REQ-OPERATOR-238: ${source} revokes before the first status response, even for repeated text`, async () => {
  const events = {}, cancellations = [];
  let input, tool, release;
  const pending = new Promise(resolve => { release = resolve; });
  const ctx = { hasUI: true, sessionManager: { getSessionId: () => 'owner' },
    ui: { onTerminalInput(listener) { input = listener; return () => {}; } } };
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
    assert.equal(init.headers.get('x-codeflare-request'), hash(prompt));
    const token = init.headers.get('x-codeflare-submission');
    if (url.endsWith('/cancel')) { cancellations.push(token); return Response.json({ cancelled: true }); }
    if (token === submission) await pending;
    return Response.json({ id, revision: 0 });
  });
  const status = async () => (await tool.execute('call', { action: 'status' }, undefined, undefined, ctx)).content[0].text;
  const submit = async token => {
    if (source === 'interactive') {
      assert.deepEqual(input(`\u001bPcodeflare;operator-input;${token}\u001b\\`), { consume: true });
      await events.input({ source, text: prompt }, ctx);
    } else assert.deepEqual(await events.input({ source, text: marked(prompt, token) }, ctx), { action: 'transform', text: prompt });
  };
  await events.session_start({}, ctx);
  await submit(submission);
  const first = status();
  await events.agent_settled({ aborted: true }, ctx);
  assert.deepEqual(cancellations, [submission]);
  assert.match(await status(), /No matching/);
  const second = submission.replace('26746e2b', '26746e2c');
  await submit(second);
  release();
  assert.match(await first, /changed/i);
  assert.equal(JSON.parse(await status()).id, id);
  await events.agent_settled({ aborted: true }, ctx);
  assert.deepEqual(cancellations, [submission, second]);
  await events.input({ source, text: prompt }, ctx);
  assert.match(await status(), /No matching/);
});

test('REQ-OPERATOR-233: inspects a GitHub release without installing and reconciles a lost response', async () => {
  const events = {}, ctx = { sessionManager: { getSessionId: () => 'owner' } };
  const build = `${hash('manifest')}.${hash('bundle')}`, release = hash('v1');
  const scope = { githubSource: 'owner/operator' };
  let tool, installed = false;
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
    const req = new Request(url, init);
    if (url.endsWith('/status')) return Response.json({ id, scope, revision: installed ? 1 : 0, build: installed ? build : undefined });
    if (url.endsWith('/inspect')) return Response.json({ release, build, version: 'v1' });
    if (!url.endsWith('/install') || req.headers.get('x-codeflare-build') !== build) throw Error('Wrong pin');
    assert.deepEqual(await req.json(), { release });
    installed = true;
    throw Error('reply lost');
  });
  const call = async (action, data = {}) => (await tool.execute('id', { action, ...data }, undefined, undefined, ctx)).content[0].text;
  await events.input({ source: 'rpc', text: marked(prompt) }, ctx);
  await call('status');
  const selected = JSON.parse(await call('inspect'));
  assert.equal(selected.release, release);
  assert.equal(installed, false);
  await call('install', { directory: '.', build, release });
  assert.equal(installed, false);
  await call('install', { build, release });
  assert.equal(installed, true);
  assert.match(await call('enable'), /status first/i);
  assert.equal(JSON.parse(await call('status')).build, build);
});

test('REQ-OPERATOR-226: reject changed local bytes, reconcile the exact installed digests and revoke on Escape between calls', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'operator-lifecycle-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const events = {}, uploads = [], revoked = [];
  let tool, installed;
  const ctx = { cwd, sessionManager: { getSessionId: () => 'owner' } };
  const expected = `${hash('manifest')}.${hash('bundle')}`;
  await writeFile(join(cwd, 'operator-manifest.json'), 'manifest');
  await writeFile(join(cwd, 'operator-bundle.json'), 'altered');
  await writeFile(join(cwd, 'operator-provenance.json'), JSON.stringify({ origin: 'local', manifestDigest: hash('manifest'), bundleDigest: hash('bundle') }));
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
    const req = new Request(url, init);
    const action = new URL(url).pathname.split('/').at(-1);
    if (action === 'install') {
      const files = await req.formData();
      uploads.push([req.headers.get('x-codeflare-build'), await files.get('operator-bundle.json').text()]);
      installed = expected;
      throw Error('reply lost');
    }
    if (action === 'cancel') revoked.push(req.headers.get('x-codeflare-grant'));
    return Response.json({ id, revision: installed ? 1 : 0, build: installed });
  });
  const call = async action => (await tool.execute('id', { action, directory: '.' }, undefined, undefined, ctx)).content[0].text;
  await events.input({ source: 'interactive', text: marked(prompt) }, ctx);
  await call('status');
  await call('install');
  assert.deepEqual(uploads, []);
  await writeFile(join(cwd, 'operator-bundle.json'), 'bundle');
  await call('status');
  const install = build => tool.execute('id', { action: 'install', directory: '.', build }, undefined, undefined, ctx);
  assert.match((await install(`${hash('manifest')}.${hash('different')}`)).content[0].text, /changed/i);
  assert.deepEqual(uploads, []);
  await install(expected);
  assert.deepEqual(uploads, [[expected, 'bundle']]);
  assert.equal(JSON.parse(await call('status')).build, expected);
  await events.agent_settled({ aborted: true }, ctx);
  assert.deepEqual(revoked, [id]);
  assert.match(await call('status'), /user request/i);
});
for (const source of ['interactive', 'rpc']) test(`REQ-OPERATOR-226: ${source} input scopes one private request and reconciles lost starts`, async () => {
  const events = {}, effects = [];
  let tool, activityId;
  const ctx = { sessionManager: { getSessionId: () => 'pi-session' } };
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(definition) { tool = definition; } }, async (url, init) => {
    const req = new Request(url, init);
    assert.equal(req.headers.get('x-codeflare-request'), hash(prompt));
    assert.equal(req.headers.get('cookie'), null);
    assert.equal(req.headers.get('authorization'), null);
    const action = new URL(url).pathname.split('/').at(-1);
    if (action === 'status') return Response.json({ id, build, revision: 3, enabled: true, activityId });
    assert.equal(req.headers.get('x-codeflare-grant'), id);
    assert.equal(req.headers.get('x-codeflare-revision'), '3');
    if (action === 'cancel') { effects.push('revoked'); return Response.json({ cancelled: true }); }
    if (action === 'test') { activityId = 'reserved'; effects.push(activityId); throw Error('private response lost'); }
    throw Error('Unexpected request');
  });
  const call = async (action, data = {}) => {
    try { return (await tool.execute('call', { action, ...data }, undefined, undefined, ctx)).content[0].text; }
    catch (error) { return error.message; }
  };
  await events.input({ source: 'extension', text: prompt }, ctx);
  assert.match(await call('status'), /user request/i);
  await events.input({ source, text: marked(prompt) }, ctx);
  assert.match(await call('status'), /enabled/);
  assert.doesNotMatch(await call('test', { invocation: {} }), /private response lost/);
  assert.match(await call('status'), /reserved/);
  await call('test', { invocation: {} });
  assert.deepEqual(effects, ['reserved']);
  await events.input({ source, text: 'Stop. Build only.' }, ctx);
  assert.deepEqual(effects, ['reserved', 'revoked']);
  await events.session_shutdown({}, ctx);
  assert.match(await call('status'), /user request/i);
});

for (const surface of ['chat', 'terminal']) {
  for (const outcome of ['saved', 'old', 'changed text', 'wrong role', 'duplicate', 'changed conversation', 'lost acknowledgement']) {
    test(`REQ-OPERATOR-238: ${surface} acknowledges only one new saved user entry (${outcome})`, async () => {
      const events = {}, calls = [], messages = [];
      let input, command, tool;
      const entry = { type: 'message', id: '00aa11bb', message: { role: 'user', content: [{ type: 'text', text: prompt }] } };
      const branch = [entry]; // Identical historical text is not the new receipt.
      const ctx = { mode: surface === 'terminal' ? 'tui' : 'rpc', hasUI: true, isIdle: () => true, sessionManager: { ...manager('selected'), getBranch: () => [...branch] },
        ui: { onTerminalInput(listener) { input = listener; return () => {}; }, getEditorText: () => '', notify() {} } };
      registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(value) { tool = value; },
        registerCommand(name, value) { if (name === 'operator-request') command = value; },
        sendUserMessage(text) { messages.push(text); } }, async (url, init) => {
        const h = new Headers(init.headers);
        const action = url.split('/').at(-1);
        calls.push([action, h.get('x-codeflare-conversation'), h.get('x-codeflare-surface'), h.get('x-codeflare-entry')]);
        if (action === 'prompt') return Response.json({ id, text: prompt });
        if (action === 'delivered') {
          assert.equal(h.get('x-codeflare-grant'), id);
          assert.equal(h.get('x-codeflare-submission'), submission);
          if (outcome === 'lost acknowledgement') throw Error('reply lost');
          return Response.json({ saved: true });
        }
        return Response.json({ id, revision: 0 });
      });
      await events.session_start({}, ctx);
      const args = `${hash(prompt)} ${submission}`;
      const invoke = async () => {
        if (surface === 'chat') await command.handler(args, ctx);
        else { input(`\u001bPcodeflare;operator-request;${args}\u001b\\`); await flush(); }
      };
      await invoke();
      assert.deepEqual(messages, [prompt]);
      assert.deepEqual(calls, [['prompt', 'selected', surface, null]]);
      const options = { promptGuidelines: ['Existing policy'] };
      await events.before_agent_start({ prompt, systemPromptOptions: options }, ctx);
      assert.match(options.promptGuidelines.join(' '), /Existing policy.*operator_lifecycle/);
      const status = async () => (await tool.execute('status', { action: 'status' }, undefined, undefined, ctx)).content[0].text;
      assert.match(await status(), /not confirmed|no matching/i);
      if (outcome !== 'old') branch.push({ ...entry, id: 'aabbccdd', message: { role: outcome === 'wrong role' ? 'assistant' : 'user',
        content: [{ type: 'text', text: outcome === 'changed text' ? `${prompt} altered` : prompt }] } });
      if (outcome === 'duplicate') branch.push({ ...entry, id: 'ddccaabb' });
      if (outcome === 'changed conversation') ctx.sessionManager.getSessionId = () => 'different';
      await events.context({}, ctx);
      await events.context({}, ctx);
      ctx.sessionManager.getSessionId = () => 'selected';
      await invoke();
      assert.deepEqual(messages, [prompt]);
      const saved = outcome === 'saved' || outcome === 'lost acknowledgement';
      assert.deepEqual(calls.filter(([action]) => action === 'delivered'), saved ? [['delivered', 'selected', surface, 'aabbccdd']] : []);
      if (outcome === 'saved') assert.equal(JSON.parse(await status()).id, id);
      if (!saved) assert.match(await status(), /not confirmed|no matching/i);
    });
  }
}

for (const source of ['interactive', 'rpc']) test(`REQ-OPERATOR-238: reviewed proposals in ${source} are neither private grants nor replayable effects`, async () => {
  const events = {}, calls = [];
  let input, tool, unanswered = true;
  const text = 'Install Operator ABC from the Catalog';
  const ctx = { hasUI: true, sessionManager: manager('mine'), ui: { onTerminalInput(listener) { input = listener; return () => {}; } } };
  registerOperatorLifecycle({ on(name, fn) { events[name] = fn; }, registerTool(value) { tool = value; } }, async (url, init) => {
    const path = new URL(url).pathname.split('/').pop();
    const body = JSON.parse(init.body);
    assert.equal(init.headers.get('x-codeflare-request'), hash(text));
    assert.equal(init.headers.get('x-codeflare-submission'), submission);
    assert.equal(init.credentials, 'omit');
    calls.push({ path, body });
    if (path === 'cancel') return Response.json({ cancelled: true });
    if (path === 'propose') return Response.json({ state: 'pending' });
    if (unanswered) { unanswered = false; throw Error('reply lost'); }
    return Response.json({ state: 'answered', result: { id: 'my-copy', enabled: false } });
  });
  await events.session_start({}, ctx);
  if (source === 'interactive') {
    assert.deepEqual(input(`\u001bPcodeflare;operator-proposal;${submission}\u001b\\`), { consume: true });
    await events.input({ source, text }, ctx);
  } else assert.deepEqual(await events.input({ source, text: `${text}\n[codeflare-proposal:${submission}]` }, ctx), { action: 'transform', text });
  const options = { promptGuidelines: [] };
  await events.before_agent_start({ prompt: text, systemPromptOptions: options }, ctx);
  assert.match(options.promptGuidelines.join(' '), /operator_lifecycle.*propose/);
  const run = async data => (await tool.execute('call', data, undefined, undefined, ctx)).content[0].text;
  await run({ action: 'install', directory: '.' });
  await run({ action: 'propose', command: { action: 'admin.register', githubPat: 'do-not-transport' } });
  assert.deepEqual(calls, []);
  const command = { action: 'catalog', search: 'ABC' };
  assert.match(await run({ action: 'propose', command }), /unconfirmed/i);
  await run({ action: 'propose', command });
  assert.deepEqual(calls.map(value => value.path), ['propose', 'answer']);
  assert.deepEqual(calls[0].body.command, command);
  assert.deepEqual(JSON.parse(await run({ action: 'status' })), { id: 'my-copy', enabled: false });
  assert.deepEqual(calls[2], { path: 'answer', body: { id: calls[0].body.id } });
  await events.input({ source, text: 'Stop.' }, ctx);
  await run({ action: 'propose', command });
  assert.deepEqual(calls.map(value => value.path), ['propose', 'answer', 'answer', 'cancel']);
});
