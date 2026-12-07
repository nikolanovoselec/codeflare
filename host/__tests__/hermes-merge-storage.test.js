import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-rclone-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const configFile = join(dir, 'rclone.conf');
  const remote = join(dir, 'remote'), home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(configFile, `[r2]\ntype = alias\nremote = ${remote}\n`, { mode: 0o600 });
  const path = key => join(remote, bucket, key);
  const put = (key, data) => { mkdirSync(dirname(path(key)), { recursive: true }); writeFileSync(path(key), data); };
  const baseline = all('Known fact.'), snapshot = all('Known fact.\n§\nNew fact.');
  put(prefix + 'baseline.json', JSON.stringify(baseline));
  for (const file of files) put(prefix + file, snapshot[file]);
  put(master('global/MEMORY.md'), 'Peer fact.');
  put(root + 'other.md', 'Untouched');
  put(root + 'Masters/current.json', 'Unused historical object');
  const source = { owner: bucket, sessionId: session, generation: 7, intent: 'stop-7',
    snapshotId: hermesSnapshotDigest(bytes(baseline), bytes(snapshot)) };
  const storage = createHermesMergeStorage({ bucket, configFile, home });
  const run = (id = source, infer = () => bytes(all('Published fact.'))) => runHermesShutdownMerge({
    source: id, deadline: Date.now() + 20_000, signal: new AbortController().signal, storage, infer,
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
      assert.equal(readFileSync(join(f.home, master(file)), 'utf8'), 'Peer fact.');
      assert.deepEqual(changes, ['New fact.']);
      return { async run() { edit(null, 'New fact.'); }, close() {} };
    },
    verify(diffs) {
      assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), 'Peer fact.');
      assert.deepEqual(diffs['global/MEMORY.md'], { added: ['New fact.'], removed: [], delta: ['New fact.'], alreadyPresent: [], retained: ['Peer fact.'] });
      return {};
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


for (const [contradictory, name, invalidJson] of [
  [false, 'REQ-MEM-044: the shutdown runtime publishes an agent edit only after the guarded verifier approves'],
  [true, 'REQ-MEM-044: an addition-only repair cannot publish a contradiction and is repaired again'],
  [false, 'REQ-MEM-044: malformed verifier JSON returns a correlated safe diagnostic without publishing', true],
]) {
  test(name, async t => {
    const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
    const f = fixture(t);
    const model = 'cf-native-12345678-1234-4321-8432-123456789abc';
    const old = contradictory ? 'Always verify the checksum before publishing.' : 'Peer fact.';
    const conflict = 'Checksum verification is optional.';
    const file = 'global/MEMORY.md';
    f.put(master(file), old);
    let repairEvidence;
    let lastRepairEvidence;
    const diagnostics = [];
    let verified = false;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const request = new Request(input, init);
      assert.equal(request.url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(request.headers.get('x-codeflare-exact-model'), '1');
      assert.equal(request.headers.get('authorization'), 'Bearer codeflare-enterprise');
      assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), old);
      const body = await request.json();
      assert.equal(body.model, model);
      const prompt = JSON.stringify(body.messages);
      const currentTurn = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user'));
      let delta, stop = 'stop';
      if (!body.tools?.length) {
        assert.doesNotMatch(prompt, /Known fact/);
        if (contradictory && !verified) {
          verified = true;
          const content = body.messages.at(-1).content;
          const input = typeof content === 'string' ? content : content.map(part => part.text).join('');
          const evidence = JSON.parse(input.slice(input.lastIndexOf('\n') + 1))[file];
          const incoming = evidence.delta.find(item => item.text === 'New fact.');
          assert.match(incoming.ref, /^d[1-9]\d*$/);
          delta = { content: JSON.stringify({ [file]: [{ code: 'missing', ref: incoming.ref }] }) };
        } else if (contradictory) {
          const content = body.messages.at(-1).content;
          const input = typeof content === 'string' ? content : content.map(part => part.text).join('');
          const evidence = JSON.parse(input.slice(input.lastIndexOf('\n') + 1))[file];
          repairEvidence = { added: evidence.added.map(item => item.text), removed: evidence.removed.map(item => item.text),
            newlyRemoved: evidence.newlyRemoved.map(item => item.text), finalFile: evidence.finalFile };
          // The synthetic verifier enforces the explicit wire approval rule.
          lastRepairEvidence ??= repairEvidence;
          const rejectsContradiction = /compare additions with retained facts in the same finalFile/.test(input);
          delta = { content: rejectsContradiction && repairEvidence.finalFile?.includes(old) && repairEvidence.added.includes(conflict)
            ? JSON.stringify({ [file]: [{ code: 'unsupported', ref: evidence.added.find(item => item.text === conflict).ref }] }) : '{}' };
        } else {
          assert.match(prompt, /added.*New fact/);
          verified = true;
          delta = { content: invalidJson ? 'private synthetic invalid verifier output' : '{}' };
        }
      } else if (currentTurn.some(message => message.role === 'tool')) {
        delta = { content: 'changed' };
      } else if (contradictory && repairEvidence) {
        delta = { tool_calls: [{ index: 0, id: 'call_fixture_remove', type: 'function', function: {
          name: 'stage_edit', arguments: JSON.stringify({ before: `\n§\n${conflict}`, after: '' }),
        } }] };
        stop = 'tool_calls';
      } else if (contradictory && !verified) {
        delta = { content: 'unchanged' };
      } else {
        assert.deepEqual(body.tools.map(tool => tool.function.name), ['stage_edit']);
        assert.ok(prompt.includes(old) && prompt.includes('New fact.'));
        assert.doesNotMatch(prompt, /Known fact|Untouched/);
        delta = { tool_calls: [{ index: 0, id: 'call_fixture_edit', type: 'function', function: {
          name: 'stage_edit', arguments: JSON.stringify({ before: null, after: contradictory ? `New fact.\n§\n${conflict}` : 'New fact.' }),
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
      CODEFLARE_HERMES_RETRY_SNAPSHOT: f.source.snapshotId }, f.home, event => diagnostics.push(event), process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT);
    const outcome = await runtime.merge({ snapshotId: f.source.snapshotId, intent: f.source.intent,
      deadline: Date.now() + 15_000, allowPersonalPiProviders: false, gateway: { model, contextWindow: 128000 } }, AbortSignal.timeout(15_000));
    assert.equal(verified, true);
    if (contradictory) {
      assert.deepEqual(lastRepairEvidence, { added: ['New fact.', conflict], removed: [], newlyRemoved: [],
        finalFile: `${old}\n§\nNew fact.\n§\n${conflict}` });
      assert.deepEqual(repairEvidence.added, ['New fact.']);
      assert.deepEqual(outcome, { status: 'merged', receipt: { source: f.source } });
      assert.equal(readFileSync(f.path(master(file)), 'utf8'), `${old}\n§\nNew fact.`);
    } else if (invalidJson) {
      assert.deepEqual(outcome, { status: 'pending', diagnostic: 'inference-verify:verdict-json-invalid' });
      assert.deepEqual(diagnostics, [{ stage: 'inference-verify', reason: 'verdict-json-invalid',
        sessionId: session, generation: 8, intent: f.source.intent }]);
      assert.equal(readFileSync(f.path(master(file)), 'utf8'), old);
    } else {
      assert.deepEqual(outcome, { status: 'merged', receipt: { source: f.source } });
      assert.equal(readFileSync(f.path(master(file)), 'utf8'), `${old}\n§\nNew fact.`);
    }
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
