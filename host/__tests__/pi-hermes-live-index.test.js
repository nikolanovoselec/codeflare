// Exercise the exact image transform and the shipped Hermes SQLite search index.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFileSync, cpSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const installed = resolve(process.env.HERMES_TEST_PACKAGE ?? join(repo, 'preseed/agents/pi/node_modules/pi-hermes-memory'));
const patch = join(repo, 'scripts/patch-pi-hermes-live-index.mjs');
function fixture(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'hermes-index-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pkg = join(tmp, 'pi-hermes-memory');
  cpSync(join(installed, 'src'), join(pkg, 'src'), { recursive: true });
  cpSync(join(installed, 'package.json'), join(pkg, 'package.json'));
  const require = createRequire(join(installed, 'package.json'));
  const sdk = join(dirname(installed), '@earendil-works/pi-coding-agent');
  mkdirSync(join(pkg, 'node_modules/@earendil-works'), { recursive: true });
  symlinkSync(sdk, join(pkg, 'node_modules/@earendil-works/pi-coding-agent'), 'dir');
  symlinkSync(dirname(require.resolve('better-sqlite3/package.json')), join(pkg, 'node_modules/better-sqlite3'), 'dir');
  return { tmp, pkg, require, prepare: () => spawnSync(process.execPath, [patch, pkg], { encoding: 'utf8' }) };
}

const ts = '2026-12-02T00:00:00.000Z';
const line = obj => JSON.stringify(obj) + '\n';
const header = line({ type: 'session', id: 'fixture', timestamp: ts, cwd: '/fixture' });
const message = (id, content = `${id} marker`) => line({ type: 'message', id, timestamp: ts, message: { role: 'user', content } });

test('REQ-MEM-035: live transcript search reads appended bytes without blocking on the baseline', { timeout: 30000 }, async t => {
  const f = fixture(t);
  const prepared = f.prepare();
  assert.equal(prepared.status, 0, prepared.stderr);
  const input = join(f.tmp, 'transcript.jsonl');
  const database = join(f.tmp, 'sessions.db');
  writeFileSync(input, header + message('original'));
  const noise = line({ type: 'custom', data: 'x'.repeat(35000) }).repeat(1050);
  appendFileSync(input, noise);
  const Database = f.require('better-sqlite3');
  const db = new Database(database);
  t.after(() => db.close());
  const schema = readFileSync(join(f.pkg, 'src/store/schema.ts'), 'utf8');
  db.exec(schema.split('export const SCHEMA_SQL = `')[1].split('`;')[0]);
  db.pragma('journal_mode = WAL');
  const worker = new Worker(join(f.pkg, 'src/handlers/codeflare-live-index-worker.mjs'));
  t.after(() => worker.terminate());
  const run = () => new Promise((ok, fail) => {
    worker.once('message', response => response.error ? fail(new Error(response.error)) : ok(response));
    worker.postMessage({ input, database, sessionId: 'fixture' });
  });
  const search = term => db.prepare('SELECT messages.id FROM message_fts JOIN messages ON messages.rowid=message_fts.rowid WHERE message_fts MATCH ?').pluck().all(term);
  let tickWhileIndexing = false;
  const baseline = run();
  setImmediate(() => { tickWhileIndexing = true; });
  assert.ok((await baseline).bytesRead >= 35 * 1024 * 1024);
  assert.ok(tickWhileIndexing);
  assert.deepEqual(search('original'), ['original']);
  const next = message('appended', 'appended résumé');
  appendFileSync(input, next.slice(0, -1));
  await run();
  assert.deepEqual(search('appended'), []);
  appendFileSync(input, '\n' + message('following'));
  assert.ok((await run()).bytesRead < 1024, 'does not reread the 35 MiB prefix');
  assert.deepEqual(search('résumé'), ['appended']);
  assert.deepEqual(search('following'), ['following']);
  writeFileSync(input + '.next', header + message('replacement'));
  renameSync(input + '.next', input);
  await run();
  assert.deepEqual(search('replacement'), ['replacement']);
  assert.deepEqual(search('original OR appended OR following'), []);
  db.exec(`CREATE TRIGGER reject_batch BEFORE INSERT ON messages WHEN new.id='retriable' BEGIN SELECT RAISE(FAIL,'fixture transaction failure'); END`);
  appendFileSync(input, message('retriable'));
  await assert.rejects(run());
  assert.deepEqual(search('retriable'), []);
  db.exec('DROP TRIGGER reject_batch');
  assert.ok((await run()).bytesRead < 1024);
  assert.deepEqual(search('retriable'), ['retriable']);
  // In-place truncate is also a rebuild, even if the inode survives.
  writeFileSync(input, header + message('trimmed'));
  await run();
  assert.deepEqual(search('replacement OR retriable'), []);
  assert.deepEqual(search('trimmed'), ['trimmed']);
  await worker.terminate();

  const handler = join(f.pkg, 'src/handlers/codeflare-live-index.mjs');
  const { createLiveIndex } = await import(pathToFileURL(handler).href);
  const errors = [];
  const index = createLiveIndex(database, error => errors.push(error));
  appendFileSync(input, message('queued'));
  index.enqueue(input, 'fixture');
  appendFileSync(input, message('shutdown'));
  await index.close(input, 'fixture');
  assert.deepEqual(errors, []);
  assert.deepEqual(search('queued'), ['queued']);
  assert.deepEqual(search('shutdown'), ['shutdown']);
});

test('REQ-MEM-035: image qualification rejects Hermes source drift before changing package files', t => {
  const f = fixture(t);
  const entry = join(f.pkg, 'src/index.ts');
  const before = readFileSync(entry);
  appendFileSync(join(f.pkg, 'src/store/session-parser.ts'), '\n// unreviewed parser layout\n');
  const result = f.prepare();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Hermes .*source drift/);
  assert.deepEqual(readFileSync(entry), before);
});
