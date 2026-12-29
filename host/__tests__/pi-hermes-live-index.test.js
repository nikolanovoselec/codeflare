// Exercise the exact image transform and the shipped Hermes SQLite search index.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { MessageChannel, Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const installed = resolve(process.env.HERMES_TEST_PACKAGE ?? join(repo, 'preseed/agents/pi/node_modules/pi-hermes-memory'));
const patch = join(repo, 'scripts/patch-pi-hermes-live-index.mjs');

// Real scheduler workers inherit TMPDIR. Never populate the running image cache.
const previousTmp = process.env.TMPDIR;
let scratch;
before(() => {
  scratch = mkdtempSync(join(tmpdir(), 'hermes-jiti-tests-'));
  process.env.TMPDIR = scratch;
});
after(() => {
  if (previousTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmp;
  rmSync(scratch, { recursive: true, force: true });
});

function fixture(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'hermes-index-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pkg = join(tmp, 'pi-hermes-memory');
  cpSync(join(installed, 'src'), join(pkg, 'src'), { recursive: true });
  cpSync(join(installed, 'package.json'), join(pkg, 'package.json'));
  // Use the same hoisted and package-local dependencies as the locked install.
  symlinkSync(dirname(installed), join(tmp, 'node_modules'), 'dir');
  if (existsSync(join(installed, 'node_modules'))) symlinkSync(join(installed, 'node_modules'), join(pkg, 'node_modules'), 'dir');
  return { tmp, pkg, prepare: () => spawnSync(process.execPath, [patch, pkg], { encoding: 'utf8' }) };
}

const verifier = join(repo, 'scripts/verify-pi-lockstep.mjs');

test('Hermes watchdog runs memory children at nice 19 without renicing the owner', t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const owner = getPriority(0);
  const handlers = join(f.pkg, 'src/handlers');
  const child = spawnSync(process.execPath, [join(handlers, 'child-process-watchdog.mjs'), '5000', '-',
    process.execPath, '-e', `console.log(require('node:os').getPriority(0), process.env.PI_HERMES_MEMORY_CHILD)`], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), '19 1');
  assert.equal(getPriority(0), owner);
});

test('REQ-MEM-035: a Hermes review subprocess gets only the memory write tools, not MCP or skill management', async t => {
  const f = fixture(t);
  const result = f.prepare();
  assert.equal(result.status, 0, result.stderr);
  const sdkRequire = createRequire(join(dirname(installed), '@earendil-works/pi-coding-agent/dist/index.js'));
  const jiti = sdkRequire('jiti').createJiti(import.meta.url, { fsCache: false });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = f.tmp;
  try {
    const { buildChildPiPromptArgs } = await jiti.import(join(f.pkg, 'src/handlers/pi-child-process.ts'));
    const args = buildChildPiPromptArgs('fixture', {}, [], { provider: 'fixture', id: 'memory' });
    assert.ok(args.includes('--no-session') && args.includes('--no-extensions'));
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--tools'), ['memory_add,memory_replace,memory_remove']);
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--exclude-tools'), ['mcp__*']);
    assert.deepEqual(args.filter((_, i) => args[i - 1] === '--model'), ['fixture/memory']);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test('REQ-AGENT-271 AC5: a fresh Hermes worker reuses the disk cache without a transcript', t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const worker = join(f.pkg, 'src/handlers/codeflare-live-index-worker.mjs');
  const cwd = join(f.tmp, 'workspace');
  mkdirSync(join(cwd, 'node_modules'), { recursive: true });
  mkdirSync(join(f.tmp, 'image-cache'));
  symlinkSync(join(f.tmp, 'image-cache'), join(f.tmp, 'jiti'), 'dir');
  const verify = (cwd, fsCache, ...flags) => spawnSync(process.execPath, [verifier, '--warm-hermes-worker', worker, ...flags], {
    cwd, env: { ...process.env, TMPDIR: f.tmp, JITI_FS_CACHE: fsCache }, encoding: 'utf8', timeout: 15000,
  });
  // Bake from the final Docker stage's cwd; never prime from the workspace.
  const cold = verify(cwd, '1', '--replay-only');
  assert.notEqual(cold.status, 0);
  assert.match(cold.stderr, /Hermes worker JITI cache misses/);
  rmSync(join(f.tmp, 'image-cache'), { recursive: true });
  mkdirSync(join(f.tmp, 'image-cache'));
  const warmed = verify('/', '1');
  assert.equal(warmed.status, 0, warmed.stderr);
  const workspace = verify(cwd, '1', '--replay-only');
  assert.equal(workspace.status, 0, workspace.stderr);
  const disabled = verify(cwd, '0', '--replay-only');
  assert.notEqual(disabled.status, 0);
  assert.match(disabled.stderr, /Hermes worker JITI cache hit missing/);
});

test('REQ-AGENT-271 AC4: the warm inventory rejects a missing package or omitted entrypoint', t => {
  const f = fixture(t);
  const agentDir = join(f.tmp, 'agent');
  const npm = join(agentDir, 'npm');
  const pkg = join(npm, 'node_modules/warm-fixture');
  mkdirSync(join(pkg, 'extensions'), { recursive: true });
  writeFileSync(join(npm, 'package.json'), JSON.stringify({ dependencies: { 'warm-fixture': '1.0.0' } }));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'warm-fixture', version: '1.0.0', pi: { extensions: ['./extensions'] } }));
  const first = join(pkg, 'extensions/first.ts'), second = join(pkg, 'extensions/second.ts');
  const undiscovered = join(pkg, 'outside-manifest.ts');
  for (const file of [first, second, undiscovered]) writeFileSync(file, 'export default function () {}');
  const sdk = join(dirname(installed), '@earendil-works/pi-coding-agent/dist/index.js');
  const verify = (...paths) => spawnSync(process.execPath, [verifier, '--verify-jiti-inventory', sdk, agentDir, ...paths], {
    env: { ...process.env, PI_OFFLINE: '1' }, cwd: f.tmp, encoding: 'utf8', timeout: 10000,
  });
  const missing = verify(first);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing from JITI warm inventory:.*second\.ts/);
  const extra = verify(first, second, undiscovered);
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /JITI warm inventory lists undiscovered package extensions:.*outside-manifest\.ts/);
  const complete = verify(first, second);
  assert.equal(complete.status, 0, complete.stderr);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'warm-fixture', version: '2.0.0', pi: { extensions: ['./extensions'] } }));
  const mismatched = verify(first, second);
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /Installed Pi package does not match warm-fixture@1\.0\.0/);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'warm-fixture', version: '1.0.0', pi: { extensions: ['./extensions'] } }));
  writeFileSync(join(npm, 'package.json'), JSON.stringify({ dependencies: { 'warm-fixture': '1.0.0', 'absent-fixture': '1.0.0' } }));
  const absent = verify(first, second);
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /Missing locked Pi package: absent-fixture@1\.0\.0/);
});

const ts = '2026-12-02T00:00:00.000Z';
const line = obj => JSON.stringify(obj) + '\n';
const header = line({ type: 'session', id: 'fixture', timestamp: ts, cwd: '/fixture' });
const message = (id, content = `${id} marker`) => line({ type: 'message', id, timestamp: ts, message: { role: 'user', content } });

test('REQ-MEM-046: live transcript search reads appended bytes without blocking on the baseline', { timeout: 30000 }, async t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const input = join(f.tmp, 'transcript.jsonl');
  const database = join(f.tmp, 'sessions.db');
  writeFileSync(input, header + message('original', 'original policy-only marker') + line({
    type: 'custom_message', id: 'generated', timestamp: ts, customType: 'subagent-notification',
    content: 'machinegeneratedcanary', display: false,
  }));
  const noise = line({ type: 'custom', data: 'x'.repeat(35000) }).repeat(1050);
  appendFileSync(input, noise);
  const db = new DatabaseSync(database, { timeout: 5000 });
  t.after(() => db.close());
  const schema = readFileSync(join(f.pkg, 'src/store/schema.ts'), 'utf8');
  db.exec(schema.split('export const SCHEMA_SQL = `')[1].split('`;')[0]);
  db.exec('PRAGMA journal_mode = WAL');
  const worker = new Worker(join(f.pkg, 'src/handlers/codeflare-live-index-worker.mjs'));
  t.after(() => worker.terminate());
  const run = () => new Promise((ok, fail) => {
    worker.once('message', response => response.error ? fail(new Error(response.error)) : ok(response));
    worker.postMessage({ input, database, sessionId: 'fixture' });
  });
  const search = term => db.prepare('SELECT messages.id FROM message_fts JOIN messages ON messages.rowid=message_fts.rowid WHERE message_fts MATCH ?').all(term).map(row => row.id);
  const sdkRequire = createRequire(join(dirname(installed), '@earendil-works/pi-coding-agent/dist/index.js'));
  const jiti = sdkRequire('jiti').createJiti(import.meta.url, { fsCache: false });
  const { searchSessions } = await jiti.import(join(f.pkg, 'src/store/session-search.ts'));
  let tickWhileIndexing = false;
  const baseline = run();
  setImmediate(() => { tickWhileIndexing = true; });
  assert.ok((await baseline).bytesRead >= 35 * 1024 * 1024);
  assert.ok(tickWhileIndexing);
  assert.deepEqual(search('original'), ['original']);
  assert.deepEqual(searchSessions({ getDb: () => db }, 'unmatched OR policy-only').map(row => row.content), ['original policy-only marker']);
  assert.deepEqual(search('machinegeneratedcanary'), []);
  const next = message('appended', 'appended résumé');
  appendFileSync(input, next.slice(0, -1));
  await run();
  assert.deepEqual(search('appended'), []);
  appendFileSync(input, '\n' + message('following'));
  assert.ok((await run()).bytesRead < 1024, 'does not reread the 35 MiB prefix');
  assert.deepEqual(search('résumé'), ['appended']);
  assert.deepEqual(search('following'), ['following']);
  const huge = 'StreamingHead ' + 'x'.repeat(256 * 1024) + ' StreamingTail';
  appendFileSync(input, line({ type: 'message', id: 'streamed', timestamp: ts, message: { role: 'assistant', content: [
    { type: 'thinking', thinking: 'PrivateThoughtCanary' }, { type: 'text', text: huge },
    { type: 'toolCall', name: 'read', arguments: { path: 'HiddenArgumentCanary' } },
  ] } }));
  await run();
  assert.deepEqual(search('StreamingHead AND StreamingTail'), ['streamed']);
  assert.deepEqual(search('PrivateThoughtCanary OR HiddenArgumentCanary'), []);
  const streamed = db.prepare('SELECT content, tool_calls FROM messages WHERE id = ?').get('streamed');
  assert.ok(streamed.content.length <= 100 * 1024);
  assert.deepEqual(JSON.parse(streamed.tool_calls), ['read']);
  const replacement = header + message('replacement');
  writeFileSync(input + '.next', replacement);
  renameSync(input + '.next', input);
  await run();
  assert.deepEqual(search('replacement'), ['replacement']);
  assert.equal(readFileSync(input, 'utf8'), replacement);
  assert.deepEqual(search('original OR appended OR following'), []);
  db.exec(`CREATE TRIGGER reject_batch BEFORE INSERT ON messages WHEN new.id='retriable' BEGIN SELECT RAISE(FAIL,'fixture transaction failure'); END`);
  appendFileSync(input, message('retriable'));
  await assert.rejects(run());
  assert.deepEqual(search('retriable'), []);
  db.exec('DROP TRIGGER reject_batch');
  await run();
  assert.deepEqual(search('retriable'), ['retriable']);
  const committedPrefix = readFileSync(input);
  db.exec(`CREATE TRIGGER reject_late_batch BEFORE INSERT ON messages WHEN new.id='latefailure' BEGIN SELECT RAISE(FAIL,'fixture late failure'); END`);
  appendFileSync(input, Array.from({ length: 40 }, (_, i) => message(`abandoned${i}`)).join('') + message('latefailure'));
  await assert.rejects(run());
  assert.deepEqual(search('abandoned0'), ['abandoned0']);
  db.exec('DROP TRIGGER reject_late_batch');
  writeFileSync(input, Buffer.concat([committedPrefix, Buffer.from(message('newtail'))]));
  await run();
  assert.deepEqual(search('abandoned0'), []);
  assert.deepEqual(search('newtail'), ['newtail']);
  // In-place truncate is also a rebuild, even if the inode survives.
  writeFileSync(input, header + message('trimmed'));
  await run();
  assert.deepEqual(search('replacement OR retriable'), []);
  assert.deepEqual(search('trimmed'), ['trimmed']);
  // Regrow past the checkpoint on the original inode; removed entries stay out of FTS.
  writeFileSync(input, header + message('regrown') + line({ type: 'custom', data: 'y'.repeat(2048) }));
  await run();
  assert.deepEqual(search('trimmed'), []);
  assert.deepEqual(search('regrown'), ['regrown']);
  await worker.terminate();

  const handler = join(f.pkg, 'src/handlers/codeflare-live-index.mjs');
  const { createLiveIndex } = await import(pathToFileURL(handler).href);
  const errors = [];
  const index = createLiveIndex(database, error => errors.push(error));
  // Observe the real scheduler publish an entry before taking the competing lock.
  appendFileSync(input, message('workerready'));
  index.enqueue(input, 'fixture');
  // Cold start includes loading the Hermes parser on a low-priority worker.
  const readyBy = performance.now() + 10_000;
  while (!errors.length && !search('workerready').length && performance.now() < readyBy) await sleep(25);
  assert.deepEqual(errors, [], 'live index worker reported an error during startup');
  assert.deepEqual(search('workerready'), ['workerready'], 'live index worker did not publish within 10 seconds');
  db.exec('BEGIN IMMEDIATE');
  try {
    appendFileSync(input, message('busyappend'));
    index.enqueue(input, 'fixture');
    await sleep(210);
    assert.deepEqual(search('busyappend'), []);
  } finally { db.exec('ROLLBACK'); }
  for (let i = 0; i < 80 && !search('busyappend').length; i++) await sleep(25);
  assert.deepEqual(search('busyappend'), ['busyappend']);
  db.exec('BEGIN IMMEDIATE');
  try {
    appendFileSync(input, message('queued'));
    index.enqueue(input, 'fixture');
    await sleep(85); // First dispatch, before its SQLite busy timeout.
    index.stop();
    appendFileSync(input, message('shutdown'));
    const drained = index.close(input, 'fixture');
    await sleep(30);
    assert.deepEqual(search('queued'), []);
    db.exec('ROLLBACK');
    await drained;
  } finally { if (db.inTransaction) db.exec('ROLLBACK'); }
  assert.deepEqual(errors, []);
  assert.deepEqual(search('queued'), ['queued']);
  assert.deepEqual(search('shutdown'), ['shutdown']);
});

test('REQ-MEM-046: an interrupted rebuild stays hidden through backfill and recovers on resume', { timeout: 30000 }, async t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const sessions = join(f.tmp, 'sessions');
  mkdirSync(join(sessions, 'project'), { recursive: true });
  const input = join(sessions, 'project/transcript.jsonl');
  const database = join(f.tmp, 'sessions.db');
  const db = new DatabaseSync(database, { timeout: 5000 });
  t.after(() => db.close());
  db.exec(readFileSync(join(f.pkg, 'src/store/schema.ts'), 'utf8').split('export const SCHEMA_SQL = `')[1].split('`;')[0]);
  db.exec('PRAGMA journal_mode = WAL');
  const sdkRequire = createRequire(join(dirname(installed), '@earendil-works/pi-coding-agent/dist/index.js'));
  const jiti = sdkRequire('jiti').createJiti(import.meta.url, { fsCache: false });
  const { searchSessions } = await jiti.import(join(f.pkg, 'src/store/session-search.ts'));
  const { indexChangedSessions, indexChangedSessionsAsync } = await jiti.import(join(f.pkg, 'src/store/session-indexer.ts'));
  const manager = { getDb: () => db, withCorruptionRecovery: operation => operation(), userMessageCustomTypes: [], sessionProjectionKey: '[]' };
  const search = term => searchSessions(manager, term).map(row => row.content);
  const createWorker = () => {
    const worker = new Worker(join(f.pkg, 'src/handlers/codeflare-live-index-worker.mjs'));
    t.after(() => worker.terminate());
    return worker;
  };
  const index = worker => new Promise(resolve => {
    worker.once('message', resolve);
    worker.postMessage({ input, database, sessionId: 'fixture' });
  });
  writeFileSync(input, header + message('removed'));
  const retired = createWorker();
  assert.equal((await index(retired)).error, undefined);
  assert.deepEqual(search('removed'), ['removed marker']);
  const replacement = header + message('resumed');
  writeFileSync(input + '.next', replacement);
  renameSync(input + '.next', input);
  db.exec(`CREATE TRIGGER stop_rebuild BEFORE DELETE ON messages BEGIN SELECT RAISE(FAIL,'fixture interruption'); END`);
  assert.ok((await index(retired)).error);
  await retired.terminate();
  db.exec('DROP TRIGGER stop_rebuild');
  assert.deepEqual(search('removed'), []);
  const pass = indexChangedSessions(manager, sessions);
  assert.deepEqual(pass.errors, [], 'an incomplete live receipt is a skip, not a failed backfill');
  assert.equal(pass.sessionsSkipped, 1);
  const asyncPass = await indexChangedSessionsAsync(manager, sessions);
  assert.equal(asyncPass.sessionsSkipped, 1, 'async history discovery also respects an incomplete live receipt');
  assert.deepEqual(asyncPass.errors, []);
  writeFileSync(join(sessions, 'flat.jsonl'), header.replace('fixture', 'outside') + message('outside'));
  const excluded = await indexChangedSessionsAsync(manager, sessions, { excludeDirs: ['*'] });
  assert.equal(excluded.sessionsIndexed, 0, 'managed history exclusion covers flat transcripts');
  assert.deepEqual(excluded.errors, []);
  assert.deepEqual(search('outside'), []);
  assert.deepEqual(search('removed'), []);
  assert.deepEqual(search('resumed'), []);
  assert.equal((await index(createWorker())).error, undefined);
  assert.deepEqual(search('removed'), []);
  assert.deepEqual(search('resumed'), ['resumed marker']);
  assert.equal(readFileSync(input, 'utf8'), replacement);
});

test('REQ-MEM-046: foreground memory writes can finish before a message-heavy transcript rebuild completes', { timeout: 30000 }, async t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const input = join(f.tmp, 'transcript.jsonl');
  const database = join(f.tmp, 'sessions.db');
  const n = 3500;
  const transcript = header + Array.from({ length: n }, (_, i) => message(`msg${i}`, `searchable marker ${i} ` + 'alpha bravo charlie delta echo foxtrot golf hotel '.repeat(24))).join('');
  writeFileSync(input, transcript);
  const db = new DatabaseSync(database, { timeout: 100 });
  t.after(() => db.close());
  db.exec(readFileSync(join(f.pkg, 'src/store/schema.ts'), 'utf8').split('export const SCHEMA_SQL = `')[1].split('`;')[0]);
  db.exec('PRAGMA journal_mode = WAL');

  // Park only at the worker's first existing yield. Polling for partial rows
  // races the worker's next write transaction and can starve the fixture's INSERT.
  const entry = join(f.pkg, 'src/handlers/codeflare-live-index-worker.mjs');
  const boundary = "import { setTimeout as yieldToWriter } from 'node:timers/promises';";
  const source = readFileSync(entry, 'utf8');
  assert.equal(source.split(boundary).length, 2, 'fixture yield boundary changed');
  writeFileSync(entry, source.replace(boundary, `
    import { setTimeout as sleep } from 'node:timers/promises';
    let parked = false;
    async function yieldToWriter(ms) {
      if (parked) return sleep(ms);
      parked = true;
      const gate = workerData.gate;
      await new Promise(resolve => {
        gate.once('message', resolve);
        gate.postMessage('parked');
      });
      gate.close();
    }
  `));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(entry, { workerData: { gate: port2 }, transferList: [port2] });
  t.after(() => { port1.close(); return worker.terminate(); });
  const complete = new Promise((ok, fail) => {
    worker.once('message', response => response.error ? fail(new Error(response.error)) : ok(response));
    worker.once('error', fail);
  });
  const parked = new Promise(resolve => port1.once('message', resolve));
  worker.postMessage({ input, database, sessionId: 'fixture' });
  try {
    assert.equal(await Promise.race([parked, complete]), 'parked');
    const rows = db.prepare('SELECT COUNT(*) AS count FROM messages').get().count;
    assert.ok(rows > 0 && rows < n, 'the transcript rebuild is still in progress');
    db.prepare(`INSERT INTO memories (target, content, created, last_referenced) VALUES ('memory', ?, ?, ?)`)
      .run('foreground fact', ts, ts);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM session_files WHERE size >= 0').get().count, 0);
  } finally {
    port1.postMessage('continue');
  }
  await complete;
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, n);
  assert.equal(db.prepare('SELECT content FROM memories').get().content, 'foreground fact');
  assert.equal(readFileSync(input, 'utf8'), transcript);
});

test('a worker that exits during shutdown is replaced before the final transcript job', { timeout: 10000 }, async t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const input = join(f.tmp, 'transcript.jsonl');
  const database = join(f.tmp, 'sessions.db');
  const db = new DatabaseSync(database, { timeout: 5000 });
  t.after(() => db.close());
  db.exec(readFileSync(join(f.pkg, 'src/store/schema.ts'), 'utf8').split('export const SCHEMA_SQL = `')[1].split('`;')[0]);
  db.exec('PRAGMA journal_mode = WAL');
  writeFileSync(input, header + message('first'));
  const handlers = join(f.pkg, 'src/handlers');
  const worker = join(handlers, 'codeflare-live-index-worker.mjs');
  renameSync(worker, join(handlers, 'real-worker.mjs'));
  const armed = join(f.tmp, 'armed'), release = join(f.tmp, 'release');
  writeFileSync(worker, `
    import { existsSync, writeFileSync } from 'node:fs';
    import { parentPort } from 'node:worker_threads';
    if (existsSync(${JSON.stringify(armed)})) await import('./real-worker.mjs');
    else parentPort.once('message', () => {
      writeFileSync(${JSON.stringify(armed)}, '');
      const timer = setInterval(() => {
        if (existsSync(${JSON.stringify(release)})) { clearInterval(timer); throw new Error('fixture worker failure'); }
      }, 5);
    });
  `);
  const { createLiveIndex } = await import(pathToFileURL(join(handlers, 'codeflare-live-index.mjs')).href);
  const errors = [];
  const index = createLiveIndex(database, error => errors.push(error));
  try {
    index.enqueue(input, 'fixture');
    for (let i = 0; i < 80 && !existsSync(armed); i++) await sleep(20);
    assert.ok(existsSync(armed));
    appendFileSync(input, message('final'));
    const closed = index.close(input, 'fixture');
    writeFileSync(release, '');
    await closed;
    assert.deepEqual(errors, []);
    assert.deepEqual(db.prepare('SELECT id FROM messages ORDER BY rowid').all().map(row => row.id), ['first', 'final']);
  } finally {
    writeFileSync(release, '');
    await index.close();
  }
});

test('REQ-MEM-046: image qualification rejects an unsupported Hermes version before writing', t => {
  const f = fixture(t);
  const manifest = join(f.pkg, 'package.json');
  const entry = join(f.pkg, 'src/index.ts');
  const before = readFileSync(entry);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '0.12.0' }));
  const result = f.prepare();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unsupported Hermes version/);
  assert.deepEqual(readFileSync(entry), before);
  assert.equal(existsSync(join(f.pkg, 'src/handlers/codeflare-live-index.mjs')), false);
});

test('REQ-MEM-046: image qualification rejects Hermes source drift before changing package files', t => {
  const f = fixture(t);
  const entry = join(f.pkg, 'src/index.ts');
  const before = readFileSync(entry);
  appendFileSync(join(f.pkg, 'src/store/session-parser.ts'), '\n// unreviewed parser layout\n');
  const result = f.prepare();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Hermes .*source drift/);
  assert.deepEqual(readFileSync(entry), before);
});
