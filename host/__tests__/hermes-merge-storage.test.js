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
      assert.deepEqual(diffs['global/MEMORY.md'], { added: ['New fact.'], removed: [], delta: ['New fact.'], alreadyPresent: [] });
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


test('REQ-MEM-044: the shutdown runtime publishes an agent edit only after the guarded verifier approves', async t => {
  const { createHermesShutdownRuntime } = await import('../dist/hermes-shutdown-runtime.js');
  const f = fixture(t);
  const model = 'cf-native-12345678-1234-4321-8432-123456789abc';
  const old = 'Peer fact.';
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
    let delta, stop = 'stop';
    if (!body.tools?.length) {
      assert.match(prompt, /added.*New fact/);
      assert.doesNotMatch(prompt, /Known fact/);
      verified = true;
      delta = { content: '{}' };
    } else if (body.messages.some(message => message.role === 'tool')) {
      delta = { content: 'changed' };
    } else {
      assert.deepEqual(body.tools.map(tool => tool.function.name), ['stage_edit']);
      assert.match(prompt, /Peer fact.*New fact/);
      assert.doesNotMatch(prompt, /Known fact|Untouched/);
      delta = { tool_calls: [{ index: 0, id: 'call_fixture_edit', type: 'function', function: {
        name: 'stage_edit', arguments: JSON.stringify({ before: null, after: 'New fact.' }),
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
  assert.deepEqual(outcome, { status: 'merged', receipt: { source: f.source } });
  assert.equal(verified, true);
  assert.equal(readFileSync(f.path(master('global/MEMORY.md')), 'utf8'), `${old}\n§\nNew fact.`);
});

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
  assert.deepEqual(diagnostics, [{ stage: 'snapshot-read', reason: 'failed', sessionId: session, generation: 7, intent: f.source.intent }]);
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
