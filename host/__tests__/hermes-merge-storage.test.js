import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHermesMergeStorage, hermesSnapshotDigest, runHermesShutdownMerge, stageHermesCandidates } from '../src/hermes-shutdown-merge.ts';

const bucket = 'owner-bucket';
const root = 'Vault/Memory/';
const session = 'lifecycle123';
const prefix = `${root}Sessions/${session}/`;
const files = ['global/USER.md', 'global/MEMORY.md', 'global/failures.md', 'Projects/workspace/MEMORY.md'];
const all = memory => Object.fromEntries(files.map(file => [file, file === 'global/MEMORY.md' ? memory : '']));
const bytes = texts => Object.fromEntries(files.map(file => [file, Buffer.from(texts[file])]));

const master = file => root + file.replace(/^global\//, '');

function fixture(t, extraUserDelta = false) {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-rclone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'rclone.conf');
  const remote = join(dir, 'remote'), home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(configFile, `[r2]\ntype = alias\nremote = ${remote}\n`, { mode: 0o600 });
  const path = key => join(remote, bucket, key);
  const put = (key, data) => { mkdirSync(dirname(path(key)), { recursive: true }); writeFileSync(path(key), data); };
  const baseline = all('Known fact.'), snapshot = all('Known fact.\n§\nNew fact.');
  if (extraUserDelta) snapshot['global/USER.md'] = 'Unrelated saved addition.';
  put(prefix + 'baseline.json', JSON.stringify(baseline));
  for (const file of files) put(prefix + file, snapshot[file]);
  put(master('global/MEMORY.md'), 'Peer fact.');
  put(root + 'other.md', 'Untouched');
  put(root + 'Masters/current.json', 'Unused historical object');
  const source = { owner: bucket, sessionId: session, generation: 7, intent: 'stop-7',
    snapshotId: hermesSnapshotDigest(bytes(baseline), bytes(snapshot)) };
  const storage = createHermesMergeStorage({ bucket, configFile, home });
  const run = (id = source, infer = () => bytes(all('Published fact.')), onFailure) => runHermesShutdownMerge({
    source: id, deadline: Date.now() + 20_000, signal: new AbortController().signal, storage, infer, onFailure,
  });
  return { path, put, source, run, home, configFile, storage };
}

test('REQ-MEM-044: rclone pulls and writes only the four fixed master objects', async t => {
  const f = fixture(t);
  const output = all('Peer fact.\n§\nNew fact.');
  const result = await f.run(f.source, input => stageHermesCandidates({ ...input,
    openAgent({ file, master: current, changes, edit }) {
      assert.equal(file, 'global/MEMORY.md');
      assert.equal(current, 'Peer fact.');
      assert.throws(() => readFileSync(join(f.home, master(file))), { code: 'ENOENT' });
      assert.deepEqual(changes, ['New fact.']);
      return { async run() { edit(null, 'New fact.'); }, close() {} };
    },
  }));
  assert.deepEqual(result, { status: 'merged', receipt: { source: f.source } });
  for (const file of files) {
    assert.equal(readFileSync(f.path(master(file)), 'utf8'), output[file]);
    assert.equal(readFileSync(join(f.home, master(file)), 'utf8'), output[file]);
  }
  assert.deepEqual(readdirSync(f.path(root + 'Masters')), ['current.json']);
  assert.equal(readFileSync(f.path(root + 'Masters/current.json'), 'utf8'), 'Unused historical object');
  assert.equal(readFileSync(f.path(root + 'other.md'), 'utf8'), 'Untouched');
});

test('REQ-MEM-044: an invalid later local master prevents all publication', async t => {
  const f = fixture(t);
  const first = master(files[0]);
  const local = join(f.home, first);
  const later = join(f.home, master(files.at(-1)));
  mkdirSync(later, { recursive: true });
  writeFileSync(local, 'Original local master.');
  f.put(first, 'Original remote master.');
  const failures = [];
  const invalid = await f.run(f.source, () => bytes(all('bad\0entry')), failure => failures.push(failure));
  assert.deepEqual(invalid, { status: 'pending' });
  assert.deepEqual(failures, [{ stage: 'candidate-validation', reason: 'failed' }]);
  const outcome = await f.run();
  assert.deepEqual(outcome, { status: 'pending' });
  assert.equal(readFileSync(local, 'utf8'), 'Original local master.');
  assert.equal(readFileSync(f.path(first), 'utf8'), 'Original remote master.');
  assert.equal(readFileSync(f.path(master(files[1])), 'utf8'), 'Peer fact.');
});

for (const missingParent of [false, true]) {
  test(`REQ-MEM-044: an unwritable later local master prevents all publication (missing parent=${missingParent})`, async t => {
    const f = fixture(t);
    const first = master(files[0]);
    const local = join(f.home, first);
    const laterParent = dirname(join(f.home, master(files.at(-1))));
    const blocked = missingParent ? dirname(laterParent) : laterParent;
    mkdirSync(blocked, { recursive: true });
    chmodSync(blocked, 0o500);
    try {
      try {
        accessSync(blocked, constants.W_OK | constants.X_OK);
        return t.skip('Process can write to a read-only fixture directory');
      } catch (error) {
        assert.equal(error.code, 'EACCES');
      }
      writeFileSync(local, 'Original local master.');
      f.put(first, 'Original remote master.');
      const paths = files.flatMap(file => [join(f.home, master(file)), f.path(master(file))]);
      const readMasters = () => paths.map(path => {
        try { return readFileSync(path); }
        catch (error) {
          if (error.code === 'ENOENT') return null;
          throw error;
        }
      });
      const before = readMasters();
      const failures = [];
      assert.deepEqual(await f.run(f.source, undefined, failure => failures.push(failure)), { status: 'pending' });
      assert.deepEqual(failures, [{ stage: 'master-write', reason: 'failed' }]);
      assert.deepEqual(readMasters(), before);
      if (missingParent) assert.throws(() => readdirSync(laterParent), { code: 'ENOENT' });
    } finally { chmodSync(blocked, 0o700); }
  });
}

test('REQ-MEM-044: changed or missing master readback leaves the local master intact', async t => {
  const f = fixture(t);
  const file = 'global/MEMORY.md';
  const key = master(file);
  const local = join(f.home, key);
  const signal = AbortSignal.timeout(15_000);
  await f.storage.writeMaster(file, Buffer.from('Validated master.'), signal);

  f.put(key, 'Different remote bytes.');
  assert.equal(Buffer.from(await f.storage.readMaster(file, signal)).toString(), 'Different remote bytes.');
  assert.equal(readFileSync(local, 'utf8'), 'Validated master.');

  rmSync(f.path(key));
  assert.equal(await f.storage.readMaster(file, signal), null);
  assert.equal(readFileSync(local, 'utf8'), 'Validated master.');
});

test('REQ-MEM-044: failed structural repair leaves fixed local masters untouched', async t => {
  const f = fixture(t);
  for (const file of files) {
    const path = join(f.home, master(file));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `Local ${file}`);
  }
  let repairFeedback;
  const outcome = await f.run(f.source, input => stageHermesCandidates({ ...input,
    openAgent: ({ file, master: current, edit }) => ({ async run(correction) {
      if (file !== 'global/MEMORY.md') return;
      if (correction) {
        repairFeedback = correction;
        throw new Error('Synthetic repair failure');
      }
      assert.equal(current, 'Peer fact.');
      edit(null, 'bad\0entry');
    }, close() {} }),
  }));
  assert.deepEqual(outcome, { status: 'pending' });
  assert.match(repairFeedback ?? '', /Invalid Hermes Markdown/);
  for (const file of files) assert.equal(readFileSync(join(f.home, master(file)), 'utf8'), `Local ${file}`);
  assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), 'Peer fact.');
  assert.throws(() => readFileSync(f.path(master('global/USER.md'))), { code: 'ENOENT' });
});

test('REQ-MEM-044: fallback selection comes from the bound saved Pi branch, never another transcript or an abandoned branch', async t => {
  const f = fixture(t);
  const id = 'bound-fixture', cwd = join(f.home, 'workspace');
  const store = `.pi/agent/sessions/--${cwd.slice(1).replace(/[\\/:]/g, '-')}--/`;
  const save = (name, header, entries) => f.put(store + name, [header, ...entries].map(entry => JSON.stringify(entry)).join('\n') + '\n');
  const header = { type: 'session', id, cwd, version: 3 };
  const binding = `.codeflare/classic/sessions/cf-${session}/agent-session-id`;
  f.put(binding, id + '\n');
  const entries = [
    { type: 'model_change', id: 'keep', parentId: null, provider: 'openai', modelId: 'selected' },
    { type: 'model_change', id: 'abandoned', parentId: 'keep', provider: 'openai', modelId: 'not-selected' },
    { type: 'message', id: 'leaf', parentId: 'keep', message: { role: 'assistant', provider: 'openai', model: 'physical-model' } },
  ];
  save(`001_${id}.jsonl`, header, entries);
  save('002_other.jsonl', { ...header, id: 'other' }, [entries[1]]);
  const model = () => f.storage.readBoundPiModel(session, 'classic', cwd, AbortSignal.timeout(10000));
  assert.deepEqual(await model(), { provider: 'openai', model: 'selected' });
  save(`001_${id}.jsonl`, { ...header, id: 'other' }, entries);
  assert.equal(await model(), undefined);
  save(`001_${id}.jsonl`, header, entries);
  save(`003_${id}.jsonl`, header, entries);
  assert.equal(await model(), undefined);
});

test('REQ-MEM-044: a reseeded baseline preserves subsequent whole-entry change detection', async t => {
  const f = fixture(t);
  const baselineKey = `${prefix}baseline.json`;
  const baseline = JSON.parse(readFileSync(f.path(baselineKey), 'utf8'));
  const reseed = { owner: bucket, sessionId: session, snapshotId: 'c'.repeat(64), revision: 'previous-reseed',
    files: Object.fromEntries(files.map(file => [file, createHash('sha256').update(baseline[file]).digest('hex')])),
  };
  f.put(baselineKey, Buffer.from(JSON.stringify({ ...baseline, _reseed: reseed })));
  const result = await f.run(f.source, input => {
    assert.deepEqual(input.changes['global/MEMORY.md'], ['New fact.']);
    return bytes(all('Known fact.\n§\nNew fact.'));
  });
  assert.equal(result.status, 'merged');
});

test('REQ-MEM-044: missing baseline or a different durable snapshot never reaches inference', async t => {
  const f = fixture(t);
  f.put(`${prefix}global/MEMORY.md`, Buffer.from('A later save.'));
  const never = () => assert.fail('inference must not receive substituted inputs');
  let attempted = false;
  const infer = () => { attempted = true; return never(); };
  assert.deepEqual(await f.run(f.source, infer), { status: 'pending' });
  rmSync(f.path(`${prefix}baseline.json`));
  assert.deepEqual(await f.run(f.source, infer), { status: 'pending' });
  assert.equal(attempted, false);
  assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), 'Peer fact.');
});


for (const malformed of [false, true]) {
  test(`REQ-MEM-044: runtime publishes structurally valid files without semantic inference (repair=${malformed})`, async t => {
    const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
    const f = fixture(t, true);
    const model = 'cf-native-12345678-1234-4321-8432-123456789abc';
    const file = 'global/MEMORY.md';
    const peer = 'global/USER.md';
    f.put(master(peer), 'Unrelated master fixture.');
    const broken = 'New fact.\n§\n§\nInvalid boundary.';
    let repairs = 0;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(request.headers.get('x-codeflare-exact-model'), '1');
      assert.equal(request.headers.get('authorization'), 'Bearer codeflare-enterprise');
      assert.equal(readFileSync(f.path(master(file)), 'utf8'), 'Peer fact.');
      const body = await request.json();
      assert.equal(body.model, model);
      assert.deepEqual(body.tools?.map(tool => tool.function.name), ['stage_edit']);
      const messages = JSON.stringify(body.messages);
      assert.doesNotMatch(messages, /Known fact\./);
      const turn = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user'));
      const repair = JSON.stringify(turn[0]).includes('Invalid Hermes entry boundary');
      const content = turn[0].content;
      const prompt = typeof content === 'string' ? content : content.map(part => part.text).join('');
      const evidence = prompt.slice(prompt.lastIndexOf(repair ? 'Original evidence: ' : 'File inputs: ') + (repair ? 'Original evidence: ' : 'File inputs: ').length);
      const assigned = JSON.parse(evidence);
      if (assigned.file === peer) {
        assert.deepEqual(assigned, { file: peer, master: 'Unrelated master fixture.', delta: ['Unrelated saved addition.'] });
        assert.doesNotMatch(messages, /Peer fact\.|New fact\./);
      } else {
        assert.deepEqual(assigned, { file, master: 'Peer fact.', delta: ['New fact.'] });
        assert.doesNotMatch(messages, /Unrelated master fixture\.|Unrelated saved addition\./);
      }
      let delta = { content: 'changed' }, stop = 'stop';
      if (!turn.some(message => message.role === 'tool')) {
        if (repair) repairs++;
        delta = { tool_calls: [{ index: 0, id: assigned.file === peer ? 'call_peer' : repair ? 'call_repair' : 'call_edit', type: 'function', function: {
          name: 'stage_edit', arguments: JSON.stringify({ before: repair ? broken : null,
            after: assigned.file === peer ? 'Unrelated saved addition.' : malformed && !repair ? broken : 'New fact.' }),
        } }] };
        stop = 'tool_calls';
      }
      const chunk = (data, finish_reason) => ({ id: 'fixture', object: 'chat.completion.chunk', created: 0,
        model, choices: [{ index: 0, delta: data, finish_reason }] });
      return new Response([chunk({ role: 'assistant', ...delta }, null), chunk({}, stop)]
        .map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
    });
    const runtime = createHermesShutdownRuntime({ ...process.env, HOME: f.home, SESSION_ID: session, R2_BUCKET_NAME: bucket,
      RCLONE_CONFIG: f.configFile, SESSION_MODE: 'advanced', CODEFLARE_OPERATOR_SESSION: '', CODEFLARE_HERMES_CONSOLIDATION: 'active',
      CODEFLARE_HERMES_GENERATION: '8', CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: '7',
      CODEFLARE_HERMES_RETRY_SNAPSHOT: f.source.snapshotId }, f.home, undefined, process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT);
    const outcome = await runtime.merge({ snapshotId: f.source.snapshotId, intent: f.source.intent,
      deadline: Date.now() + 15_000, allowPersonalPiProviders: false, gateway: { model, contextWindow: 128000 } }, AbortSignal.timeout(15_000));
    assert.equal(repairs, malformed ? 1 : 0);
    assert.deepEqual(outcome, { status: 'merged', receipt: { source: f.source } });
    assert.equal(readFileSync(f.path(master(file)), 'utf8'), 'Peer fact.\n§\nNew fact.');
    assert.equal(readFileSync(f.path(master(peer)), 'utf8'), 'Unrelated master fixture.\n§\nUnrelated saved addition.');
  });
}

for (const headless of [false, true]) {
  test(`REQ-MEM-044: ${headless ? 'headless Retry' : 'live Stop'} uses the known native default before the saved session model`, async t => {
    const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
    const f = fixture(t);
    const cwd = join(f.home, 'workspace'), agentDir = join(f.home, '.pi/agent');
    const id = 'bound-model-fixture', model = 'gpt-5.4', configured = 'gpt-5.4-mini';
    const mode = headless ? 'herdr' : 'classic';
    const auth = JSON.stringify({ openai: { type: 'api_key', key: 'synthetic-user-key' } });
    mkdirSync(agentDir, { recursive: true });
    if (headless) f.put('.pi/agent/auth.json', auth);
    else writeFileSync(join(agentDir, 'auth.json'), auth);
    f.put(prefix + 'session-id', `${session}\n`);
    f.put(`.codeflare/${mode}/sessions/cf-${session}/agent-session-id`, id + '\n');
    f.put(`.pi/agent/sessions/--${cwd.slice(1).replace(/[\\/:]/g, '-')}--/001_${id}.jsonl`, [
      { type: 'session', id, cwd, version: 3 },
      { type: 'model_change', id: 'selection', parentId: null, provider: 'openai', modelId: model },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init);
      requests.push({ path: new URL(request.url).pathname, model: (await request.json()).model });
      return Response.json({ error: { code: 'invalid_api_key', message: 'synthetic failure' } }, { status: 401 });
    });
    const runtime = createHermesShutdownRuntime({ ...process.env, HOME: f.home, WORKSPACE: cwd, PI_CODING_AGENT_DIR: agentDir,
      SESSION_ID: session, R2_BUCKET_NAME: bucket, RCLONE_CONFIG: f.configFile, SESSION_MODE: 'advanced', ENTERPRISE_MODE: '',
      CODEFLARE_OPERATOR_SESSION: '', CODEFLARE_HERMES_CONSOLIDATION: 'active', CODEFLARE_HERMES_GENERATION: '7',
      CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: headless ? '7' : undefined,
      CODEFLARE_HERMES_RETRY_SNAPSHOT: undefined, CODEFLARE_TERMINAL_MODE: mode,
    }, f.home, undefined, process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT);
    const signal = AbortSignal.timeout(32000);
    const settingsPath = headless ? f.path('.pi/agent/settings.json') : join(agentDir, 'settings.json');
    const merge = async settings => {
      if (settings === undefined) rmSync(settingsPath, { force: true });
      else writeFileSync(settingsPath, JSON.stringify(settings));
      assert.equal(await runtime.saved(signal, true), f.source.snapshotId);
      return runtime.merge({ snapshotId: f.source.snapshotId, intent: f.source.intent,
        deadline: Date.now() + 12000, allowPersonalPiProviders: true }, signal);
    };
    assert.equal((await merge({ defaultProvider: 'openai', defaultModel: 'invalid-fixture-default' })).status, 'pending');
    assert.deepEqual(requests, [], 'an unavailable configured default cannot fall back');
    assert.equal((await merge({ defaultProvider: 'openai', defaultModel: configured })).status, 'pending');
    assert.deepEqual(requests.splice(0), [{ path: '/v1/responses', model: configured }]);
    assert.equal((await merge(undefined)).status, 'pending');
    assert.deepEqual(requests.splice(0), [{ path: '/v1/responses', model }]);
    assert.equal((await merge({})).status, 'pending');
    assert.deepEqual(requests, [{ path: '/v1/responses', model }]);
    assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), 'Peer fact.');
  });
}

test('REQ-MEM-044: Host correlates a safe failure diagnostic to the shutdown intent', async t => {
  const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
  const f = fixture(t);
  f.put(prefix + 'baseline.json', 'private malformed fixture');
  const diagnostics = [];
  const runtime = createHermesShutdownRuntime({ ...process.env, HOME: f.home, SESSION_ID: session, R2_BUCKET_NAME: bucket,
    RCLONE_CONFIG: f.configFile, SESSION_MODE: 'advanced', CODEFLARE_OPERATOR_SESSION: '', CODEFLARE_HERMES_CONSOLIDATION: 'active',
    CODEFLARE_HERMES_GENERATION: '8', CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: '7',
    CODEFLARE_HERMES_RETRY_SNAPSHOT: f.source.snapshotId }, f.home, event => diagnostics.push(event));
  const result = await runtime.merge({ snapshotId: f.source.snapshotId, intent: f.source.intent,
    deadline: Date.now() + 20_000, allowPersonalPiProviders: false }, new AbortController().signal);
  assert.deepEqual(result, { status: 'pending', diagnostic: 'snapshot-read:failed' });
  assert.deepEqual(diagnostics, [{ stage: 'snapshot-read', reason: 'failed', sessionId: session, generation: 8, intent: f.source.intent }]);
});


test('REQ-SESSION-043: best-effort snapshot requires the exact R2 owner marker and complete bytes', async t => {
  const f = fixture(t);
  const signal = AbortSignal.timeout(15_000);
  f.put(prefix + 'session-id', 'wrong-session');
  assert.equal(await f.storage.identifyDurableSnapshot(session, signal), null);
  f.put(prefix + 'session-id', `${session}\n`);
  assert.equal(await f.storage.identifyDurableSnapshot(session, signal), f.source.snapshotId);
  rmSync(f.path(prefix + 'global/failures.md'));
  await assert.rejects(f.storage.identifyDurableSnapshot(session, signal), /Incomplete Hermes snapshot/);
});

test('REQ-MEM-044: crash Retry validates its saved R2 snapshot before allowing consolidation', async t => {
  const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
  const f = fixture(t);
  f.put(prefix + 'session-id', `${session}\n`);
  // Make the delta empty so consolidation can verify it without inference.
  f.put(prefix + 'global/MEMORY.md', 'Known fact.');
  const snapshotId = await f.storage.identifyDurableSnapshot(session, AbortSignal.timeout(15_000));
  assert.ok(snapshotId);
  const runtime = createHermesShutdownRuntime({ ...process.env, HOME: f.home, SESSION_ID: session, R2_BUCKET_NAME: bucket,
    RCLONE_CONFIG: f.configFile, SESSION_MODE: 'advanced', CODEFLARE_OPERATOR_SESSION: '', CODEFLARE_HERMES_CONSOLIDATION: 'active',
    CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: '7', CODEFLARE_HERMES_RETRY_SNAPSHOT: '' }, f.home);
  const signal = AbortSignal.timeout(20_000);
  const request = { snapshotId, intent: f.source.intent, deadline: Date.now() + 20_000, allowPersonalPiProviders: false };
  await assert.rejects(runtime.merge(request, signal), /No matching confirmed save/);
  assert.equal(await runtime.saved(signal, true), snapshotId);
  assert.deepEqual(await runtime.merge(request, signal), { status: 'skipped' });
  assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), 'Peer fact.');
});
