import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { precompilePiGoal } from './precompile-pi-goal.mjs';

const modules = '/opt/codeflare/pi-agent/npm/node_modules';
const installed = `${modules}/@narumitw/pi-goal`;
const reviewed = `${installed}/reviewed-src`;
const sdk = '@earendil-works/pi-coding-agent/dist';
const host = `/opt/codeflare/npm-tools/node_modules/${sdk}`;

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'goal-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.symlinkSync(modules, join(root, 'node_modules'));
  // In the image gate use the actual packaged tree. On older images run
  // the same compiler locally, only on a disposable copy of the patched npm files.
  const packaged = fs.existsSync(reviewed);
  for (const variant of ['source', 'compiled']) {
    const dir = join(root, variant);
    fs.mkdirSync(dir);
    fs.copyFileSync(`${installed}/package.json`, join(dir, 'package.json'));
    fs.symlinkSync(`${installed}/node_modules`, join(dir, 'node_modules'));
    const source = packaged && variant === 'source' ? reviewed : `${installed}/src`;
    fs.cpSync(source, join(dir, 'src'), { recursive: true });
  }
  return root;
}

test('REQ-AGENT-293 AC2: refuses ambiguous Goal module inputs without overwriting them', t => {
  const dir = join(fixture(t), 'source');
  const collision = join(dir, 'src/runtime.js');
  fs.writeFileSync(collision, 'existing');
  assert.throws(() => precompilePiGoal(dir), /runtime.js/);
  assert.equal(fs.readFileSync(collision, 'utf8'), 'existing');
});

test('Goal packaging preserves originals and refuses an existing review directory', t => {
  const dir = join(fixture(t), 'source');
  const src = join(dir, 'src');
  const copy = join(dir, 'reviewed-src');
  const original = fs.readdirSync(src).map(name => [name, fs.readFileSync(join(src, name))]);
  fs.mkdirSync(copy);
  assert.throws(() => precompilePiGoal(dir), { code: 'EEXIST' });
  fs.rmdirSync(copy);
  precompilePiGoal(dir);
  for (const [name, bytes] of original) assert.deepEqual(fs.readFileSync(join(copy, name)), bytes);
});

async function exercise({ extensions: [extension], runtime }, events, cwd) {
  const entries = [];
  let active = ['read'];
  Object.assign(runtime, {
    getActiveTools: () => active,
    setActiveTools: names => { active = names; },
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data: structuredClone(data) }),
    sendMessage: () => {},
  });
  const ctx = {
    cwd, hasUI: true, mode: 'interactive', isIdle: () => true, hasPendingMessages: () => false,
    sessionManager: { getBranch: () => entries, getEntries: () => entries },
    ui: { setStatus() {}, notify() {} },
  };
  const dispatch = async type => {
    for (const handler of extension.handlers.get(type)) await handler({ type }, ctx);
  };
  await dispatch('session_start');
  await extension.commands.get('goal').handler('Offline fixture objective', ctx);
  const goal = () => entries.findLast(entry => entry.customType === 'goal-state')?.data.goal;
  assert.equal(goal()?.status, 'active');
  assert.ok(active.includes('goal_progress'));
  const progress = extension.tools.get('goal_progress').definition;
  const denied = await progress.execute('call', { goal_id: 'stale', state: 'advanced', evidence: 'test' }, undefined, undefined, ctx);
  assert.match(denied.content[0].text, /rejected/);
  const goalId = goal().id;
  const control = action => new Promise(respond => events.emit('codeflare:pi-goal:control', { action, goalId, respond }));
  assert.deepEqual(await control('pause'), { ok: true, goalId, status: 'paused' });
  await dispatch('session_shutdown');
  assert.equal((await control('resume')).ok, false);
  await dispatch('session_start');
  const resumed = await control('resume');
  assert.deepEqual(resumed, { ok: true, goalId: goal().id, status: 'active' });
  assert.notEqual(resumed.goalId, goalId);
  assert.equal((await control('pause')).ok, false);
  await dispatch('session_shutdown');
  return {
    renderer: extension.tools.get('goal_complete').definition.renderResult({ content: [] }).constructor,
    tools: JSON.parse(JSON.stringify([...extension.tools.values()].map(tool => tool.definition))),
    commands: [...extension.commands.keys()], handlers: [...extension.handlers].map(([key, list]) => [key, list.length]),
    active, denied,
  };
}

test('REQ-AGENT-293 AC2: compiled Goal preserves Pi lifecycle and cuts warm cwd-switch misses', async t => {
  const root = fixture(t);
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: root, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' });
  if (!fs.existsSync(reviewed)) precompilePiGoal(join(root, 'compiled'));
  const dist = fs.existsSync(`${host}/index.js`) ? host : `${modules}/${sdk}`;
  await import(`${dist}/index.js`);
  const { loadExtensionsCached } = await import(`${dist}/core/extensions/loader.js`);
  const { createEventBus } = await import(`${dist}/core/event-bus.js`);
  // Count failed JS-level probes rather than gating on scheduler-sensitive time.
  const stat = fs.statSync;
  let misses = 0;
  t.mock.method(fs, 'statSync', (...args) => {
    try {
      const result = stat(...args);
      if (!result) misses++;
      return result;
    } catch (error) {
      if (error.code === 'ENOENT') misses++;
      throw error;
    }
  });
  const load = async (variant, cwd) => {
    const entry = JSON.parse(fs.readFileSync(join(root, variant, 'package.json'))).pi.extensions[0];
    const events = createEventBus();
    misses = 0;
    const start = performance.now();
    const result = await loadExtensionsCached([join(root, variant, entry)], cwd, events);
    const sample = { misses, ms: Math.round(performance.now() - start) };
    assert.deepEqual(result.errors, []);
    assert.equal(result.extensions[0].tools.size, 4);
    return { sample, behavior: await exercise(result, events, cwd) };
  };
  for (const cwd of ['scratch', 'workspace']) fs.mkdirSync(join(root, cwd));
  const scratch = join(root, 'scratch');
  const workspace = join(root, 'workspace');
  const baseline = await load('source', scratch);
  const candidate = await load('compiled', workspace);
  const compiled = await load('compiled', scratch);
  const source = await load('source', workspace);
  for (const run of [candidate, compiled, source]) assert.deepEqual(run.behavior, baseline.behavior);
  t.diagnostic(JSON.stringify({ warmSource: source.sample, warmCompiled: compiled.sample }));
  assert.ok(compiled.sample.misses < source.sample.misses / 2);
});
