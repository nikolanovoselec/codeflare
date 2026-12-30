import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Real SQLite, not an in-memory implementation of the capture schema.
 * Adapter covers the public synchronous DO SQL/cursor/transaction surface.
 * Native Worker transaction/crypto compatibility still requires qualification.
 */
export function captureSqlite() {
  const directory = mkdtempSync(join(tmpdir(), 'dispatcher-capture-'));
  const file = join(directory, 'storage.sqlite');
  let db = new DatabaseSync(file);
  let rollback = false;
  let readBytes = 0;
  let largestRead = 0;
  const track = (row: Record<string, unknown>) => {
    const bytes = Object.values(row).reduce<number>((total, value) => total +
      (typeof value === 'string' ? Buffer.byteLength(value) : value instanceof Uint8Array ? value.byteLength : 0), 0);
    readBytes += bytes; largestRead = Math.max(largestRead, bytes);
    return row;
  };
  const storage = {
    sql: {
      exec(query: string, ...bindings: Array<string | number | null | Uint8Array>) {
        const statement = db.prepare(query);
        const columnNames = statement.columns().map(column => column.name);
        const rows = columnNames.length ? statement.iterate(...bindings) : undefined;
        const result = rows ? undefined : statement.run(...bindings);
        let rowsRead = 0;
        let used = false;
        const iterator = function* () {
          if (used) throw new Error('SQL cursor already consumed');
          used = true;
          for (const row of rows ?? []) { rowsRead++; yield track(row); }
        };
        return {
          columnNames,
          get rowsRead() { return rowsRead; },
          rowsWritten: Number(result?.changes ?? 0),
          [Symbol.iterator]: iterator,
          toArray: () => [...iterator()],
          one() { const values = [...iterator()]; if (values.length !== 1) throw new Error('Expected one row'); return values[0]; },
          raw: () => ({ *[Symbol.iterator]() { for (const row of iterator()) yield columnNames.map(name => row[name]); } }),
        };
      },
    },
    transactionSync<T>(work: () => T): T {
      db.exec('SAVEPOINT capture_fixture');
      try {
        const result = work();
        if (rollback) { rollback = false; throw new Error('Synthetic SQL commit failure'); }
        db.exec('RELEASE capture_fixture');
        return result;
      } catch (error) { db.exec('ROLLBACK TO capture_fixture; RELEASE capture_fixture'); throw error; }
    },
  };
  let publicStorage = storage;
  const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
  function rows() {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all().flatMap(({ name }) => db.prepare(`SELECT * FROM ${quote(String(name))}`).all()
        .map(row => ({ table: String(name), row })));
  }
  return {
    get storage() { return publicStorage; },
    rows,
    values: () => rows().flatMap(({ row }) => Object.values(row)),
    /** Tamper all encrypted cells without relying on table/column names. */
    corruptBlobs() {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        const table = quote(String(name));
        for (const row of db.prepare(`SELECT rowid AS fixture_rowid, * FROM ${table}`).all()) {
          for (const [column, value] of Object.entries(row)) if (value instanceof Uint8Array && value.length) {
            const changed = Buffer.from(value); changed[Math.floor(changed.length / 2)] ^= 1;
            db.prepare(`UPDATE ${table} SET ${quote(column)} = ? WHERE rowid = ?`).run(changed, row.fixture_rowid as number);
          }
        }
      }
    },
    /** Move intact ciphertext to a different SQL coordinate, not a bit flip. */
    swapEqualBlobs() {
      const cells: Array<{ table: string; column: string; id: number; value: Uint8Array }> = [];
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        const table = quote(String(name));
        for (const row of db.prepare(`SELECT rowid AS fixture_rowid, * FROM ${table}`).all())
          for (const [column, value] of Object.entries(row)) if (value instanceof Uint8Array && value.length > 64)
            cells.push({ table, column, id: row.fixture_rowid as number, value });
      }
      for (let a = 0; a < cells.length; a++) for (let b = a + 1; b < cells.length; b++) {
        const left = cells[a], right = cells[b];
        if (left.value.length !== right.value.length || left.table !== right.table || left.column !== right.column) continue;
        db.prepare(`UPDATE ${left.table} SET ${quote(left.column)} = ? WHERE rowid = ?`).run(right.value, left.id);
        db.prepare(`UPDATE ${right.table} SET ${quote(right.column)} = ? WHERE rowid = ?`).run(left.value, right.id);
        return true;
      }
      return false;
    },
    failNextCommit() { rollback = true; },
    reconnect() {
      db.close(); db = new DatabaseSync(file);
      // New native object identity is essential: a WeakMap of live managers
      // must not masquerade as constructor reconstruction after eviction.
      publicStorage = { sql: { ...storage.sql }, transactionSync: storage.transactionSync };
      return publicStorage;
    },
    resetReadMetrics() { readBytes = 0; largestRead = 0; },
    get readBytes() { return readBytes; },
    get largestRead() { return largestRead; },
    close() { db.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
export type CaptureSqlite = ReturnType<typeof captureSqlite>;
