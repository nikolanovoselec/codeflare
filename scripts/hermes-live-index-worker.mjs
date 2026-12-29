// The disposable search index uses the locked Hermes parser and SQL. This
// worker never runs learning hooks, opens Markdown, or repairs SQLite files.
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as yieldToWriter } from 'node:timers/promises';
import { setPriority } from 'node:os';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

// Linux nice is per-thread. Zero targets this worker; process.pid would
// instead renice the interactive Pi thread sharing its process.
if (process.platform === 'linux' && !isMainThread) setPriority(0, 19);

const sdkRequire = createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const jiti = sdkRequire('jiti').createJiti(import.meta.url);
const { openSqliteDatabase } = await jiti.import('../store/sqlite/index.ts');
const { readSessionRecords } = await jiti.import('../store/session-stream.ts');
const { messageFromSearchEntry } = await jiti.import('../store/session-parser.ts');
const { deleteCheckpoint, deleteFailureRecord } = await jiti.import('../store/session-checkpoint.ts');
const { isDatabaseBusyError } = await jiti.import('../store/db.ts');
const { upsertSessionFileMetadata } = await jiti.import('../store/session-indexer.ts');
let checkpoint;
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

const BATCH_SIZE = 32;

async function index({ input, database, sessionId }) {
  const fd = openSync(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let records;
  try {
    const source = fstatSync(fd);
    if (!source.isFile()) throw new Error('not a transcript file');
    const dbFile = statSync(database);
    let bytesRead = 0;
    function readEdge(at, length) {
      const bytes = Buffer.alloc(length);
      const count = readSync(fd, bytes, 0, length, at);
      bytesRead += count;
      if (count !== length) throw new Error('incomplete transcript edge');
      return bytes;
    }
    function edgeAt(offset) {
      const width = Math.min(offset, 64);
      return Buffer.concat([readEdge(0, width), readEdge(offset - width, width)]);
    }
    // Managed trims replace the inode; Pi's migrations happen on open, before
    // this worker exists. For same-inode growth, also validate both ends of
    // the indexed prefix. These checks do not certify arbitrary file edits.
    const prior = checkpoint?.input === input && checkpoint.sessionId === sessionId
      && checkpoint.database === database && sameFile(checkpoint.dbFile, dbFile) && sameFile(checkpoint.source, source)
      && source.size >= checkpoint.source.size
      && (source.size > checkpoint.source.size || source.mtimeMs === checkpoint.source.mtimeMs)
      && edgeAt(checkpoint.offset).equals(checkpoint.edge)
      ? checkpoint : undefined;
    if (prior?.offset === source.size) return { bytesRead };
    const snapshotEdge = edgeAt(source.size);
    const start = prior?.offset ?? 0;
    records = readSessionRecords(fd, start, source.size, undefined, [], size => { bytesRead += size; });
    // Hermes yields undefined for progress inside a long line. The borrowed
    // descriptor is closed by this worker, including on an early failure.
    let first;
    for (;;) {
      const next = records.next();
      if (next.done) return { bytesRead };
      if (next.value) { first = next.value; break; }
    }
    const header = prior?.header ?? first.entry;
    if (header?.type !== 'session' || header.id !== sessionId || !header.cwd || !header.timestamp) {
      throw new Error('unexpected transcript identity');
    }
    let offset = first.offset;
    const cwd = header.cwd, project = cwd.split('/').pop();
    const db = openSqliteDatabase(database, { fileMustExist: true, timeout: 100 });
    let incomplete = false;
    try {
      db.pragma('foreign_keys = ON');
      // Durability is per connection. Only relax it for the disposable WAL index.
      if (db.pragma('journal_mode', { simple: true }) === 'wal') db.exec('PRAGMA synchronous = NORMAL');
      // Managed Hermes does not promote custom messages to user input.
      const manager = { getDb: () => db, sessionProjectionKey: '[]' };
      const verifySnapshot = () => {
        const current = statSync(input);
        if (!sameFile(source, current) || current.size < source.size
          || (current.size === source.size && current.mtimeMs !== source.mtimeMs)
          || !sameFile(dbFile, statSync(database))) throw Object.assign(new Error('index inputs changed'), { code: 'INDEX_CHANGED' });
      };
      const write = fn => {
        db.exec('BEGIN IMMEDIATE');
        try {
          verifySnapshot();
          const result = fn();
          db.exec('COMMIT');
          return result;
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch { /* Preserve the original failure. */ }
          throw error;
        }
      };
      if (!prior) checkpoint = undefined;
      const clearBatch = db.prepare(`DELETE FROM messages WHERE rowid IN
        (SELECT rowid FROM messages WHERE session_id = ? LIMIT ?)`);
      const insert = db.prepare(`INSERT OR IGNORE INTO messages
        (id, session_id, role, content, timestamp, tool_calls) VALUES (?, ?, ?, ?, ?, ?)`);

      // Publish neither a stale nor a partial file receipt as current. Release
      // the writer lock between bounded FTS batches so memory saves can proceed.
      write(() => {
        db.prepare('INSERT OR IGNORE INTO sessions (id, project, cwd, started_at) VALUES (?, ?, ?, ?)')
          .run(sessionId, project, cwd, header.timestamp);
        // A stock scan cursor must not survive a different writer rebuilding
        // this file. Keep only the live receipt until publication succeeds.
        deleteCheckpoint(manager, input);
        deleteFailureRecord(manager, input);
        upsertSessionFileMetadata(manager, input, sessionId, { path: input, size: -1, mtimeMs: Math.trunc(source.mtimeMs) });
      });
      incomplete = true;
      if (!prior) {
        while (write(() => clearBatch.run(sessionId, BATCH_SIZE).changes) === BATCH_SIZE) await yieldToWriter(1);
      }
      const batch = [];
      const publishBatch = () => {
        write(() => {
          for (const msg of batch) {
            insert.run(msg.id, sessionId, msg.role, msg.content, msg.timestamp,
              msg.toolCalls ? JSON.stringify(msg.toolCalls) : null);
          }
        });
        batch.length = 0;
      };
      // Do not retain the transcript or an unbounded line in memory. Upstream
      // bounds text and only projects allowed message fields and tool names.
      const accept = record => {
        offset = record.offset;
        if (!record.entry) return;
        const message = messageFromSearchEntry(record.entry, []);
        if (message) batch.push(message);
      };
      if (prior) accept(first);
      for (const record of records) {
        if (!record) continue;
        accept(record);
        if (batch.length === BATCH_SIZE) {
          publishBatch();
          await yieldToWriter(1);
        }
      }
      if (batch.length) publishBatch();
      const edge = edgeAt(offset);
      write(() => {
        if (!edgeAt(source.size).equals(snapshotEdge)) throw Object.assign(new Error('index inputs changed'), { code: 'INDEX_CHANGED' });
        db.prepare(`UPDATE sessions SET project = ?, cwd = ?, message_count =
          (SELECT COUNT(*) FROM messages WHERE session_id = ?) WHERE id = ?`).run(project, cwd, sessionId, sessionId);
        // A partial final line remains unread from the next committed offset.
        upsertSessionFileMetadata(manager, input, sessionId, { path: input, size: offset, mtimeMs: Math.trunc(source.mtimeMs) });
      });
      checkpoint = { input, database, sessionId, source, dbFile, header, offset, edge };
    } catch (error) {
      // A partial write can leave abandoned suffix rows under the old offset.
      if (incomplete || error.code === 'INDEX_CHANGED') checkpoint = undefined;
      throw error;
    } finally { db.close(); }
    return { bytesRead };
  } finally {
    try { records?.return(); }
    finally { closeSync(fd); }
  }
}

// The image verifier starts the same worker but only exercises its imports.
if (workerData !== 'codeflare-warm-jiti') {
  parentPort.on('message', async job => {
    try { parentPort.postMessage(await index(job)); }
    catch (error) {
      // Do not leak absolute paths, transcript text, or database content to Pi.
      const retry = isDatabaseBusyError(error) || error.code === 'INDEX_CHANGED';
      parentPort.postMessage({ error: retry ? 'search index could not settle' : 'could not update transcript search', retry });
    }
  });
}
