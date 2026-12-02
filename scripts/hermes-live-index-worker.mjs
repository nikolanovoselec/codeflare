// The disposable search index uses the locked Hermes parser and SQL. This
// worker never runs learning hooks, opens Markdown, or repairs SQLite files.
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';
import Database from 'better-sqlite3';

const sdkRequire = createRequire(import.meta.resolve('@earendil-works/pi-coding-agent'));
const jiti = sdkRequire('jiti').createJiti(import.meta.url, { fsCache: false });
const { parseSessionText } = await jiti.import('../store/session-parser.ts');
const { indexSession, truncateMessageContent, upsertSessionFileMetadata } = await jiti.import('../store/session-indexer.ts');
let checkpoint;
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

function index({ input, database, sessionId }) {
  const fd = openSync(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const source = fstatSync(fd);
    if (!source.isFile()) throw new Error('not a transcript file');
    const dbFile = statSync(database);
    const prior = checkpoint?.input === input && checkpoint.sessionId === sessionId
      && checkpoint.database === database && sameFile(checkpoint.dbFile, dbFile) && sameFile(checkpoint.source, source)
      && source.size >= checkpoint.source.size
      && (source.size > checkpoint.source.size || source.mtimeMs === checkpoint.source.mtimeMs)
      ? checkpoint : undefined;
    if (prior?.offset === source.size) return { bytesRead: 0 };
    let header = prior?.header, offset = prior?.offset ?? 0;
    const start = offset;
    let cursor = offset;
    const chunk = Buffer.allocUnsafe(256 * 1024);
    let partial = [];
    const messages = [];
    function consume(block) {
      let text = block.toString('utf8');
      if (!header) {
        const end = text.indexOf('\n');
        header = text.slice(0, end + 1);
        if (parseSessionText(header)?.id !== sessionId) throw new Error('unexpected transcript identity');
        text = text.slice(end + 1);
      }
      for (const message of parseSessionText(header + text).messages) {
        messages.push({ ...message, content: truncateMessageContent(message.content) });
      }
    }
    while (cursor < source.size) {
      const count = readSync(fd, chunk, 0, Math.min(chunk.length, source.size - cursor), cursor);
      if (!count) throw new Error('transcript changed during indexing');
      const data = chunk.subarray(0, count);
      const last = data.lastIndexOf(10);
      if (last < 0) {
        partial.push(Buffer.from(data));
      } else {
        const complete = data.subarray(0, last + 1);
        consume(partial.length ? Buffer.concat([...partial, complete]) : complete);
        partial = last + 1 < count ? [Buffer.from(data.subarray(last + 1))] : [];
        offset = cursor + last + 1;
      }
      cursor += count;
    }
    if (!header || offset === start) return { bytesRead: cursor - start };
    const db = new Database(database, { fileMustExist: true, timeout: 100 });
    try {
      db.pragma('foreign_keys = ON');
      const manager = { getDb: () => db, withCorruptionRecovery: operation => operation() };
      db.transaction(() => {
        const current = statSync(input);
        if (!sameFile(source, current) || current.size < source.size
          || (current.size === source.size && current.mtimeMs !== source.mtimeMs)
          || !sameFile(dbFile, statSync(database))) throw new Error('index inputs changed during read');
        if (!prior) db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
        indexSession(manager, { ...parseSessionText(header), messages });
        // Never label a partial final line or an unindexed concurrent append as complete.
        if (offset === source.size) {
          upsertSessionFileMetadata(manager, input, sessionId, { path: input, size: offset, mtimeMs: Math.trunc(source.mtimeMs) });
        }
      })();
      checkpoint = { input, database, sessionId, source, dbFile, header, offset };
    } finally { db.close(); }
    return { bytesRead: cursor - start };
  } finally { closeSync(fd); }
}

parentPort.on('message', job => {
  try { parentPort.postMessage(index(job)); }
  catch (error) {
    // Do not leak absolute paths, transcript text, or database content to Pi.
    parentPort.postMessage({ error: error.code === 'SQLITE_BUSY' ? 'search index is busy' : 'could not update transcript search' });
  }
});
