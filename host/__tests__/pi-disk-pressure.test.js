import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import diskPressure from '../../preseed/agents/pi/extensions/disk-pressure.ts';

const cwd = '/workspace/private', sessions = '/private/sessions';
const healthy = { bsize: 1048576n, blocks: 1000n, bavail: 500n, bfree: 500n, files: 10000n, ffree: 5000n };

function fixture(t, send) {
  const handlers = new Map(), messages = [], warnings = [], readings = new Map();
  const interval = globalThis.setInterval;
  let timer, tick, cadence, tools;
  t.mock.method(globalThis, 'setInterval', (callback, delay) => {
    tick = callback;
    cadence = delay;
    const current = interval(callback, delay);
    timer = current;
    t.after(() => clearInterval(current));
    return timer;
  });
  t.mock.method(fs, 'statfs', async path => {
    const reading = readings.get(path);
    if (reading instanceof Error) throw reading;
    return reading ?? healthy;
  });
  diskPressure({
    getAllTools: () => tools,
    on(name, handler) { handlers.set(name, handler); },
    sendMessage(message, options) {
      if (send) return send(message, options, messages);
      messages.push({ ...message, options });
    },
  });
  const ctx = { cwd, hasUI: true, ui: { notify: (text, level) => warnings.push({ text, level }) },
    sessionManager: { getHeader: () => ({ id: 'root' }), getSessionFile: () => `${sessions}/file.jsonl`,
      getSessionDir: () => '/other' } };
  async function start(header = { id: 'root' }, registered = []) {
    tools = registered;
    ctx.sessionManager.getHeader = () => header;
    await handlers.get('session_start')({ type: 'session_start' }, ctx);
    await setImmediate();
  }
  return { readings, messages, warnings, start, ctx, timer: () => timer,
    cadence: () => cadence,
    context(messages) { return handlers.get('context')?.({ messages })?.messages ?? messages; },
    async tick() { tick(); await setImmediate(); },
    stop: () => handlers.get('session_shutdown')({ type: 'session_shutdown' }, ctx) };
}

test('REQ-AGENT-342: idle sampling reports available bytes and inodes without waking Pi', async t => {
  const f = fixture(t);
  f.readings.set(cwd, { ...healthy, bavail: 51n, files: 0n, ffree: 0n });
  await f.start();
  assert.deepEqual(f.messages, []);
  assert.equal(f.timer().hasRef(), false);
  f.readings.set(sessions, { ...healthy, bavail: 50n });
  f.readings.set(tmpdir(), { ...healthy, ffree: 500n });
  await f.tick();
  assert.equal(f.messages.length, 1);
  const [alert] = f.messages;
  assert.equal(alert.display, false);
  assert.equal(alert.options.triggerTurn, false);
  assert.match(alert.content, /session.*50 MiB/);
  assert.match(alert.content, /temp.*500 inodes/);
  assert.doesNotMatch(alert.content, /private/);
  assert.deepEqual(f.warnings, []);
});

test('REQ-AGENT-342: only confirmed recovery rearms a pressure episode', async t => {
  const f = fixture(t);
  f.readings.set(cwd, { ...healthy, bavail: 0n });
  await f.start();
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].content, /workspace.*0 MiB/);
  for (const reading of [new Error('private'), { ...healthy, ffree: 499n }, { ...healthy, bavail: 51n }, { ...healthy, bavail: 50n }]) {
    f.readings.set(cwd, reading);
    await f.tick();
  }
  assert.equal(f.messages.length, 1);
  f.readings.clear();
  await f.tick();
  f.readings.set(sessions, new Error('private'));
  f.readings.set(tmpdir(), { ...healthy, ffree: 0n });
  await f.tick();
  assert.equal(f.messages.length, 2);
  assert.match(f.messages[1].content, /temp.*0 inodes/);
  assert.doesNotMatch(f.messages[1].content, /private/);
});

test('REQ-AGENT-342: user forks receive startup and idle pressure alerts', async t => {
  const f = fixture(t);
  f.readings.set(cwd, { ...healthy, bavail: 1n });
  await f.start({ id: 'fork', parentSession: `${sessions}/parent.jsonl` });
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].content, /workspace.*1 MiB/);
  assert.equal(f.cadence(), 30_000);
  f.readings.clear();
  await f.tick();
  f.readings.set(sessions, { ...healthy, ffree: 0n });
  await f.tick();
  assert.equal(f.messages.length, 2);
  assert.match(f.messages[1].content, /session.*0 inodes/);
  assert.ok(f.messages.every(m => !m.display && !m.options.triggerTurn));
});

test('REQ-AGENT-342: child and retired sessions cannot emit stale alerts or overlap samples', async t => {
  const f = fixture(t);
  f.readings.set(cwd, { ...healthy, bavail: 1n });
  await f.start(null);
  assert.equal(f.timer(), undefined);
  await f.start({ parentSession: 'root' }, [{ name: 'ask_parent' }]);
  assert.equal(f.timer(), undefined);
  assert.deepEqual(f.messages, []);
  const pending = Promise.withResolvers();
  f.readings.set(sessions, pending.promise);
  await f.start();
  const previous = f.timer();
  f.readings.clear();
  f.readings.set(tmpdir(), { ...healthy, ffree: 1n });
  await f.tick();
  assert.deepEqual(f.messages, []);
  f.readings.clear();
  await f.start();
  assert.equal(previous.hasRef(), false);
  pending.resolve(healthy);
  await setImmediate();
  await f.stop();
  await f.stop();
  f.readings.set(cwd, { ...healthy, bavail: 1n });
  await f.tick();
  assert.deepEqual(f.messages, []);
});

test('REQ-AGENT-342: failed alert warns once and retries until accepted', async t => {
  let failed = true;
  const f = fixture(t, (message, _, messages) => {
    if (failed) throw new Error('private');
    messages.push(message);
  });
  f.readings.set(cwd, { ...healthy, bavail: 1n });
  await f.start();
  await f.tick();
  assert.equal(f.warnings.length, 1);
  assert.equal(f.warnings[0].level, 'warning');
  assert.match(f.warnings[0].text, /disk/i);
  assert.doesNotMatch(f.warnings[0].text, /private/);
  failed = false;
  await f.tick();
  await f.tick();
  assert.equal(f.messages.length, 1);
});

test('REQ-AGENT-342: warning survives unavailable UI without leaking the failed path', async t => {
  const errors = [];
  t.mock.method(console, 'error', text => errors.push(text));
  const f = fixture(t, async () => { throw new Error('private'); });
  f.ctx.ui.notify = () => { throw new Error('disconnected'); };
  f.readings.set(cwd, { ...healthy, ffree: 0n });
  await f.start();
  await f.tick();
  assert.equal(errors.length, 1);
  assert.match(errors[0], /disk/i);
  assert.doesNotMatch(errors[0], /private/);
});

test('REQ-AGENT-342: context recovery never leaks a retired warning into a child or replacement', async t => {
  const f = fixture(t);
  const summary = [{ role: 'compactionSummary', summary: 'Earlier turns' }];
  f.readings.set(cwd, { ...healthy, bavail: 20n });
  await f.start();
  const retained = [{ role: 'custom', ...f.messages[0] }, ...summary];
  assert.deepEqual(f.context(retained), retained);
  assert.match(f.context(summary).find(m => m.role === 'custom')?.content ?? '', /20 MiB available/);
  f.readings.set(cwd, { ...healthy, bavail: 70n });
  const checkRetained = () => {
    const warnings = f.context(retained).filter(m => m.role === 'custom');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].display, false);
    assert.match(warnings[0].content, /session.*42 inodes free/);
    assert.doesNotMatch(warnings[0].content, /workspace|private/);
    assert.match(retained[0].content, /workspace.*20 MiB/);
  };
  f.readings.set(sessions, { ...healthy, ffree: 42n });
  await f.tick();
  checkRetained();
  f.readings.set(sessions, new Error('private'));
  await f.tick();
  checkRetained();
  const remaining = f.context(summary).find(m => m.role === 'custom')?.content ?? '';
  assert.match(remaining, /session.*42 inodes free/);
  assert.doesNotMatch(remaining, /workspace|private/);
  f.readings.delete(sessions);
  await f.tick();
  assert.deepEqual(f.context(summary), summary);
  assert.deepEqual(f.context(retained), summary);
  assert.match(retained[0].content, /workspace.*20 MiB/);
  assert.deepEqual(f.context([retained[0]]), [retained[0]]);
  f.readings.set(cwd, new Error('unavailable'));
  await f.tick();
  assert.deepEqual(f.context(retained), summary);
  f.readings.set(cwd, { ...healthy, bavail: 8n });
  await f.tick();
  assert.match(f.context(summary).find(m => m.role === 'custom')?.content ?? '', /8 MiB available/);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].content, /workspace.*20 MiB/);
  f.stop();
  assert.deepEqual(f.context(retained), retained);
  assert.deepEqual(f.context(summary), summary);
  await f.start({ id: 'child' }, [{ name: 'ask_parent' }]);
  assert.deepEqual(f.context(summary), summary);
  f.readings.clear();
  f.readings.set(cwd, new Error('unavailable'));
  await f.start({ id: 'other' });
  assert.deepEqual(f.context(retained), retained);
  assert.deepEqual(f.context(summary), summary);
});

test('REQ-AGENT-342: idle and active disk warnings reach Pi requests across compaction without extra turns or entries', async t => {
  const seed = fileURLToPath(new URL('../../preseed/agents/pi/node_modules', import.meta.url));
  const modules = existsSync(seed) ? seed : '/opt/codeflare/pi-agent/npm/node_modules';
  const load = name => import(pathToFileURL(join(modules, '@earendil-works', name, 'dist/index.js')).href);
  const home = await fs.mkdtemp(join(tmpdir(), 'pi-pressure-'));
  const agentDir = join(home, 'agent');
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.mkdir(agentDir);
  await fs.writeFile(join(home, 'sample.txt'), 'Sample');
  const sdk = await load('pi-coding-agent');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await load('pi-ai');
  const faux = fauxProvider({ provider: 'offline-pressure', models: [{ id: 'scripted' }] });
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'), refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = sdk.SettingsManager.inMemory({ compaction: { keepRecentTokens: 1 },
    retry: { enabled: false }, cacheWarming: 'off' });
  const manager = sdk.SessionManager.inMemory(home);
  let tick, available = 20n;
  const interval = globalThis.setInterval;
  t.mock.method(globalThis, 'setInterval', (callback, ms, ...args) => {
    if (ms === 30_000) tick = callback;
    return interval(callback, ms, ...args);
  });
  t.mock.method(fs, 'statfs', async path => {
    if (path !== home) return healthy;
    if (available === undefined) throw new Error('workspace unavailable');
    return { ...healthy, bavail: available };
  });
  const loader = new sdk.DefaultResourceLoader({ cwd: home, agentDir, settingsManager, noExtensions: true,
    noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [diskPressure, pi => {
      pi.on('session_before_compact', ({ branchEntries, preparation }) => ({ compaction: {
        summary: 'Completed earlier work.', tokensBefore: preparation.tokensBefore,
        firstKeptEntryId: branchEntries.findLast(e => e.message?.role === 'user').id,
      } }));
      pi.on('tool_result', async () => { available = 12n; await tick(); });
    }],
  });
  await loader.reload();
  const { session } = await sdk.createAgentSession({ cwd: home, agentDir, settingsManager, modelRuntime,
    model: faux.getModel(), resourceLoader: loader, sessionManager: manager, tools: ['read'] });
  t.after(async () => {
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
  });
  const errors = [], requests = [];
  const reply = response => ({ messages }) => {
    requests.push(messages.flatMap(m => m.role === 'user' && Array.isArray(m.content)
      ? m.content.flatMap(p => p.type === 'text' && p.text.startsWith('Local disk pressure') ? [p.text.match(/(\d+) MiB/)[1]] : []) : []));
    return fauxAssistantMessage(response);
  };
  faux.setResponses([reply('First'), reply('Second'), reply('Third'),
    reply(fauxToolCall('read', { path: 'sample.txt' })), reply('Finished')]);
  await session.bindExtensions({ mode: 'rpc', onError: e => errors.push(e.error) });
  await setImmediate();
  const alerts = () => manager.getBranch().filter(e => e.customType === 'codeflare:disk-pressure');
  assert.equal(alerts().length, 1);
  assert.deepEqual(requests, []);
  await session.prompt('First request');
  await session.compact();
  await tick();
  await session.prompt('After compaction');
  await session.compact();
  available = undefined;
  await tick();
  await session.prompt('After a second compaction and a failed workspace reading');
  assert.equal(alerts().length, 1);
  available = 100n;
  await tick();
  await session.prompt('Read the sample');
  assert.deepEqual(errors, []);
  assert.deepEqual(alerts().map(e => e.display), [false, false]);
  assert.deepEqual(requests, [['20'], ['20'], ['20'], [], ['12']]);
});

test('REQ-AGENT-342: cleanup guidance limits writes and protects active or unverified data', async t => {
  const f = fixture(t);
  f.readings.set(cwd, { ...healthy, bavail: 1n });
  await f.start();
  const { content } = f.messages[0];
  for (const safeguard of [/stop.*writes/i, /df -h/, /df -i/, /inactive/i, /agent-owned/i, /regenerable/i,
    /symlink/i, /active jobs/i, /SDK/i, /runtime/i, /Git/i, /transcript/i, /recovery/i, /user data/i,
    /NODE_DISABLE_COMPILE_CACHE=1/, /warm/i]) assert.match(content, safeguard);
  assert.doesNotMatch(content, /rm -rf|cache clean --force/);
});
