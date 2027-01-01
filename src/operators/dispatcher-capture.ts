import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { decodeBase64Key } from '../lib/kv-crypto';
import { captureRawValue } from '../../host/src/operator-raw-logging';

// The original Dispatcher outbox now lives in the Activity's SQLite storage.
// A pin hashes the original owner/receipt/artifact/generation; it is not a grant.
type Storage = {
  sql: { exec(query: string, ...args: Array<string | number | Uint8Array>): Iterable<Record<string, unknown>> };
  transactionSync<T>(work: () => T): T;
};
export type StagedCapture = { pin: string; captureId: string; payload: Uint8Array; signal: AbortSignal };
type Options = { storage: Storage; encryptionKey(): string | undefined;
  schedule(work: Promise<void>): void; upload(item: StagedCapture): Promise<unknown> };
type Head = { sequence: number; capture_id: string; bytes: number; digest: string; failed: number };
const chunkBytes = 64 * 1024 - 28; // Include nonce and GCM tag in the blob budget.
const purpose = 'codeflare/dispatcher/activity-capture/v1';
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const aad = (pin: string, row: Head, index: number) =>
  Buffer.from(JSON.stringify([purpose, pin, row.sequence, row.capture_id, row.bytes, row.digest, index]));
const counter = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Passive, constant-size summary. No schema creation, payload reads or retry on owner GET. */
export function captureCounts(storage: Storage, pin: string | undefined) {
  if (!pin) return;
  try {
    const [row] = storage.sql.exec('SELECT pending, verified, unacknowledged, missing FROM dispatcher_capture_health WHERE pin = ?', pin);
    if (row && counter(row.pending) && counter(row.verified) && counter(row.unacknowledged) && counter(row.missing)) {
      return { pending: row.pending, verified: row.verified, unacknowledged: row.unacknowledged, missing: row.missing || null };
    }
  } catch { /* No capture or unavailable storage is not a successful acknowledgement. */ }
}

export function createDispatcherCapture({ storage, encryptionKey, schedule, upload }: Options) {
  let initialized = false;
  let active: string | undefined;
  let next: string | undefined;
  let interrupted = false;
  const exec = (query: string, ...args: Array<string | number | Uint8Array>) => storage.sql.exec(query, ...args);
  function initialize() {
    if (initialized) return;
    storage.transactionSync(() => {
      exec('CREATE TABLE IF NOT EXISTS dispatcher_capture_health (pin TEXT PRIMARY KEY, pending INTEGER NOT NULL DEFAULT 0, verified INTEGER NOT NULL DEFAULT 0, unacknowledged INTEGER NOT NULL DEFAULT 0, missing INTEGER NOT NULL DEFAULT 0)');
      exec('CREATE TABLE IF NOT EXISTS dispatcher_capture_queue (sequence INTEGER PRIMARY KEY AUTOINCREMENT, pin TEXT NOT NULL, capture_id TEXT UNIQUE NOT NULL, bytes INTEGER NOT NULL, digest TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0)');
      exec('CREATE INDEX IF NOT EXISTS dispatcher_capture_order ON dispatcher_capture_queue (pin, sequence)');
      exec('CREATE TABLE IF NOT EXISTS dispatcher_capture_chunks (sequence INTEGER NOT NULL, part INTEGER NOT NULL, envelope BLOB NOT NULL, PRIMARY KEY (sequence, part))');
    });
    initialized = true;
  }
  function key(pin: string) {
    return Buffer.from(hkdfSync('sha256', decodeBase64Key(encryptionKey() ?? ''), purpose, pin, 32));
  }
  function incomplete() {
    try { console.log(JSON.stringify({ module: 'operator-execution', message: 'raw-capture-incomplete' })); } catch { /* Optional only. */ }
  }
  function missing(pin: string) {
    try { exec('INSERT INTO dispatcher_capture_health (pin, missing) VALUES (?, 1) ON CONFLICT(pin) DO UPDATE SET missing = missing + 1', pin); }
    catch { /* Even gap accounting may be unavailable. */ }
    incomplete();
  }
  function record(pin: string | undefined, stage: string, supply: () => unknown): boolean {
    if (!pin) return false;
    try {
      initialize();
      const secret = key(pin);
      // Match the protected archive's single-record JSON frame exactly. Nothing
      // from the supplier, including mutable Pi views, escapes this stack.
      const payload = Buffer.from(JSON.stringify([{ stage, value: captureRawValue(supply()) }]));
      const captureId = randomUUID();
      const digest = hash(payload);
      storage.transactionSync(() => {
        const [saved] = [...exec('INSERT INTO dispatcher_capture_queue (pin, capture_id, bytes, digest) VALUES (?, ?, ?, ?) RETURNING sequence',
          pin, captureId, payload.length, digest)];
        if (!counter(saved?.sequence) || !saved.sequence) throw Error('Capture sequence unavailable');
        const row = { sequence: saved.sequence, capture_id: captureId, bytes: payload.length, digest, failed: 0 };
        for (let offset = 0, part = 0; offset < payload.length; offset += chunkBytes, part++) {
          const nonce = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', secret, nonce);
          cipher.setAAD(aad(pin, row, part));
          const envelope = Buffer.concat([nonce, cipher.update(payload.subarray(offset, offset + chunkBytes)), cipher.final(), cipher.getAuthTag()]);
          exec('INSERT INTO dispatcher_capture_chunks VALUES (?, ?, ?)', row.sequence, part, envelope);
        }
        exec('INSERT INTO dispatcher_capture_health (pin, pending) VALUES (?, 1) ON CONFLICT(pin) DO UPDATE SET pending = pending + 1', pin);
      });
    } catch {
      missing(pin); return false;
    }
    resume(pin, false);
    return true;
  }
  function load(pin: string, row: Head) {
    if (!counter(row.sequence) || !row.sequence || !counter(row.bytes) || !row.bytes || typeof row.capture_id !== 'string'
      || !row.capture_id || !/^[a-f0-9]{64}$/.test(row.digest) || ![0, 1].includes(row.failed)) throw Error('Invalid capture');
    const secret = key(pin);
    const chunks: Buffer[] = [];
    let bytes = 0;
    for (const { part, envelope } of exec('SELECT part, envelope FROM dispatcher_capture_chunks WHERE sequence = ? ORDER BY part', row.sequence)) {
      if (part !== chunks.length || !(envelope instanceof ArrayBuffer || envelope instanceof Uint8Array)) throw Error('Invalid chunk');
      const blob = Buffer.from(new Uint8Array(envelope));
      if (blob.length !== Math.min(chunkBytes, row.bytes - bytes) + 28) throw Error('Invalid length');
      const cipher = createDecipheriv('aes-256-gcm', secret, blob.subarray(0, 12));
      cipher.setAAD(aad(pin, row, chunks.length)); cipher.setAuthTag(blob.subarray(-16));
      const data = Buffer.concat([cipher.update(blob.subarray(12, -16)), cipher.final()]);
      bytes += data.length; chunks.push(data);
    }
    if (bytes !== row.bytes) throw Error('Incomplete capture');
    const payload = Buffer.concat(chunks, bytes);
    if (hash(payload) !== row.digest) throw Error('Invalid capture digest');
    return payload;
  }
  // Retain a historical acknowledgement gap even if recovery later verifies
  // the same capture. Repeated failures do not count the same record twice.
  function settle(pin: string, row: Head, verified: boolean) {
    if (!verified && row.failed) return;
    storage.transactionSync(() => {
      const change = verified ? 'DELETE FROM dispatcher_capture_queue' : 'UPDATE dispatcher_capture_queue SET failed = 1';
      const [changed] = [...exec(`${change} WHERE pin = ? AND sequence = ? AND capture_id = ? AND bytes = ? AND digest = ? AND failed = ? RETURNING sequence`,
        pin, row.sequence, row.capture_id, row.bytes, row.digest, row.failed)];
      if (!changed) throw Error('Capture changed');
      if (verified) exec('DELETE FROM dispatcher_capture_chunks WHERE sequence = ?', row.sequence);
      exec('UPDATE dispatcher_capture_health SET pending = pending - ?, verified = verified + ?, unacknowledged = unacknowledged + ? WHERE pin = ?',
        1 - row.failed, Number(verified), Number(!verified), pin);
    });
  }
  async function deliver(pin: string, row: Head) {
    const payload = load(pin, row);
    const controller = new AbortController();
    const sent = upload({ pin, captureId: row.capture_id, payload, signal: controller.signal });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Stop waiting even for non-cooperative storage. Hold this isolate's
          // only slot until that I/O actually ends; its late reply cannot ack.
          interrupted = true;
          const release = () => { interrupted = false; };
          void sent.then(release, release);
          controller.abort(); reject(Error('Capture observation expired'));
        }, 25_000);
      });
      const receipt = await Promise.race([sent, timeout]);
      if (controller.signal.aborted || !receipt || typeof receipt !== 'object' || !('captureId' in receipt)
        || receipt.captureId !== row.capture_id || !('bytes' in receipt) || receipt.bytes !== row.bytes
        || !('digest' in receipt) || receipt.digest !== row.digest) throw Error('Unconfirmed capture');
    } finally { clearTimeout(timer); }
  }
  async function drain(pin: string, recover: boolean) {
    // Visit each staged identity at most once in this pass. A corrupt head must
    // neither certify nor block unrelated records; only a stall holds the slot.
    let after = 0;
    try {
      for (;;) {
        const [row] = exec('SELECT sequence, capture_id, bytes, digest, failed FROM dispatcher_capture_queue WHERE pin = ? AND sequence > ? AND failed <= ? ORDER BY sequence LIMIT 1',
          pin, after, Number(recover)) as Iterable<Head>;
        if (!row) return;
        after = row.sequence;
        try { await deliver(pin, row); settle(pin, row, true); }
        catch { settle(pin, row, false); incomplete(); if (interrupted) return; }
      }
    } catch { incomplete(); }
    finally {
      // Clear in the same turn as the empty read, so an arriving record cannot
      // attach to an already-finished drain and be stranded until a later wake.
      active = undefined;
      const queued = next; next = undefined;
      if (queued) resume(queued);
    }
  }
  // One scheduled drain, never one promise per callback. Only another admitted
  // producer can resume after interruption; no alarm, owner read or business retry.
  function resume(pin: string | undefined, recover = true) {
    if (!pin || interrupted) return;
    if (active) { if (active !== pin) next = pin; return; }
    try { initialize(); } catch { incomplete(); return; }
    active = pin;
    const work = Promise.resolve().then(() => drain(pin, recover));
    try { schedule(work); } catch { /* The original bytes remain durable. */ }
  }
  return { record, resume, missing };
}
