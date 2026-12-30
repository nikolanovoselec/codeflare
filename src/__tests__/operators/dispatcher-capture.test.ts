import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { captureSqlite, type CaptureSqlite } from './fixtures/raw-capture-sqlite';
import { createDispatcherCapture, captureCounts, type StagedCapture } from '../../operators/dispatcher-capture';

const key = Buffer.alloc(32, 17).toString('base64');
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const scope = hash('original-admission');
const wire = (stage: string, value: unknown) => Buffer.from(JSON.stringify([{ stage, value }]));
const ack = ({ captureId, payload }: StagedCapture) => ({ captureId, bytes: payload.byteLength, digest: hash(payload) });
const connections: CaptureSqlite[] = [];
function database() { const db = captureSqlite(); connections.push(db); return db; }
function stored(db: CaptureSqlite) {
  return db.values().filter((v): v is Uint8Array => v instanceof Uint8Array).map(value => Buffer.from(value));
}
function session(db: CaptureSqlite, upload: (item: StagedCapture) => Promise<unknown>, encryptionKey = key) {
  const pending = new Set<Promise<void>>();
  const capture = createDispatcherCapture({ storage: db.storage, encryptionKey: () => encryptionKey, upload,
    schedule(work) { pending.add(work); void work.finally(() => pending.delete(work)); } });
  return { ...capture, pending, settled: () => Promise.all(pending) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const db of connections.splice(0)) db.close(); });

describe('REQ-OPERATOR-090/091/231: synchronous Dispatcher staging', () => {
  it('compares ON and OFF through growing bursts, a stalled acknowledgement and same-run recovery', async () => {
    const large = { text: 'SYNTHETIC_ASSESSMENT_😀'.repeat(16_384) };
    const event = (index: number) => ({ index, text: `event-${index}-漢字`.repeat(96) });
    const largeBytes = wire('assessment', large);
    for (const enabled of [false, true]) {
      const db = database(); const binding = enabled ? scope : undefined;
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let enter!: (value: StagedCapture) => void;
      const entered = new Promise<StagedCapture>(resolve => { enter = resolve; });
      let active = 0, peak = 0, evaluated = 0;
      const buffer = session(db, async item => {
        active++; peak = Math.max(peak, active); enter(item);
        try { await held; return ack(item); } finally { active--; }
      });
      const samples = [];
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const start = performance.now();
      buffer.record(binding, 'assessment', () => { evaluated++; return large; });
      const original = enabled ? await entered : undefined;
      const singleMs = performance.now() - start;
      if (original) expect(Buffer.from(original.payload).equals(largeBytes)).toBe(true);
      const singleRead = db.readBytes;
      let count = 0;
      try {
        for (const total of [32, 128, 512]) {
          const began = performance.now();
          for (; count < total; count++) {
            const index = count;
            buffer.record(binding, 'tool', () => { evaluated++; return event(index); });
          }
          await Promise.resolve();
          const elapsedMs = performance.now() - began;
          const { heapUsed, arrayBuffers } = process.memoryUsage();
          samples.push({ total, elapsedMs, heapUsed, arrayBuffers, active, scheduled: buffer.pending.size,
            readBytes: db.readBytes - singleRead, counts: captureCounts(db.storage, scope) });
          expect(active).toBe(Number(enabled));
          expect(buffer.pending.size).toBe(Number(enabled));
          expect(db.readBytes - singleRead).toBeLessThan(256 * 1024);
          expect(db.largestRead).toBeLessThan(66 * 1024);
          expect(evaluated).toBe(enabled ? total + 1 : 0);
          if (enabled) expect(captureCounts(db.storage, scope)).toMatchObject({ verified: 0, pending: total + 1 });
          else expect(db.rows()).toEqual([]);
        }
        expect(peak).toBe(Number(enabled));
        const blobs = stored(db);
        const stagedBytes = blobs.reduce((sum, blob) => sum + blob.length, 0);
        if (enabled) expect(stagedBytes).toBeGreaterThan(largeBytes.length + count * 1024);
        else expect(stagedBytes).toBe(0);
        expect(blobs.every(blob => blob.byteLength <= 64 * 1024)).toBe(true);
        await vi.advanceTimersByTimeAsync(25_000);
        await buffer.settled();
        if (original) expect(original.signal.aborted).toBe(true);
        console.info('Raw capture burst comparison', { enabled, singleMs, singleRead, largestRecordBytes: largeBytes.length,
          stagedBytes, samples });
      } finally { release(); vi.useRealTimers(); await buffer.settled(); }
      db.reconnect();
      const ids = new Set<string>(); const received: string[] = [];
      const cold = session(db, async item => { ids.add(item.captureId); received.push(hash(item.payload)); return ack(item); });
      const began = performance.now();
      cold.resume(binding); await cold.settled();
      const expected = enabled ? [hash(largeBytes), ...Array.from({ length: count }, (_, i) => hash(wire('tool', event(i))))] : [];
      expect(received).toEqual(expected);
      expect(ids.size).toBe(expected.length);
      if (original) {
        expect([...ids][0]).toBe(original.captureId);
        expect(captureCounts(db.storage, scope)).toEqual({ pending: 0, verified: expected.length, unacknowledged: 1, missing: null });
      }
      expect(stored(db)).toHaveLength(0);
      console.info('Raw capture recovery', { enabled, elapsedMs: performance.now() - began,
        delivered: received.length, missing: expected.length - received.length, remainingBytes: 0 });
    }
  });

  it('does not open a second upload behind a timed-out recipient or count a late reply', async () => {
    const db = database(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const received: string[] = [];
    const buffer = session(db, async item => { received.push(item.captureId); await held; return ack(item); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    buffer.record(scope, 'tool', () => 'first');
    await vi.advanceTimersByTimeAsync(25_000); await buffer.settled();
    buffer.record(scope, 'tool', () => 'second');
    await Promise.resolve(); await Promise.resolve();
    expect(received).toHaveLength(1);
    release(); await vi.advanceTimersByTimeAsync(0);
    expect(captureCounts(db.storage, scope)).toEqual({ pending: 1, verified: 0, unacknowledged: 1, missing: null });
    buffer.resume(scope); await buffer.settled();
    expect(received).toHaveLength(3); expect(received[1]).toBe(received[0]);
    expect(stored(db)).toHaveLength(0);
  });

  it('holds a damaged record while acknowledging subsequent intact observations independently', async () => {
    const db = database(); const good = hash(wire('tool', 'good'));
    const first = session(db, async item => hash(item.payload) === good ? ack(item) : undefined);
    first.record(scope, 'tool', () => 'unverified'); first.record(scope, 'tool', () => 'good');
    await first.settled();
    expect(captureCounts(db.storage, scope)).toEqual({ pending: 0, verified: 1, unacknowledged: 1, missing: null });
    expect(stored(db)).toHaveLength(1);
  });

  it.each(['missing', 'wrong bytes', 'fractional', 'string', 'digest', 'foreign id', 'lost acknowledgement', 'deletion rollback'])(
    '%s preserves exact original identity and bytes until verified once after reopening', async fault => {
      const db = database(); const attempts: ReturnType<typeof ack>[] = [];
      const first = session(db, async item => {
        const receipt = ack(item); attempts.push(receipt);
        if (fault === 'lost acknowledgement') throw Error('after archive write');
        if (fault === 'deletion rollback') { db.failNextCommit(); return receipt; }
        if (fault === 'missing') return undefined;
        if (fault === 'foreign id') return { ...receipt, captureId: 'other' };
        if (fault === 'digest') return { ...receipt, digest: '0'.repeat(64) };
        return { ...receipt, bytes: fault === 'string' ? String(receipt.bytes) : receipt.bytes + (fault === 'fractional' ? 0.1 : 1) };
      });
      const value = { text: 'PRIVATE_ORIGINAL 😀'.repeat(16000) };
      const expected = hash(wire('tool', value));
      first.record(scope, 'tool', () => value);
      expect(stored(db).length).toBeGreaterThan(4);
      value.text = 'mutated after callback'; await first.settled();
      expect(attempts).toEqual([{ digest: expected, bytes: expect.any(Number), captureId: expect.any(String) }]);
      expect(stored(db).length).toBeGreaterThan(4);
      db.reconnect();
      const cold = session(db, async item => { attempts.push(ack(item)); return ack(item); });
      cold.resume(scope); await cold.settled(); cold.resume(scope); await cold.settled();
      expect(attempts).toEqual([attempts[0], attempts[0]]); expect(stored(db)).toHaveLength(0);
    });

  it.each(['key', 'binding', 'swapped', 'corrupt'])('%s cannot disclose or replace a retained observation', async fault => {
    const db = database(); const first = session(db, async () => undefined);
    const value = { authorization: 'Bearer PRIVATE_CREDENTIAL', text: 'PRIVATE_TRANSCRIPT' };
    first.record(scope, 'log', () => value); first.record(scope, 'log', () => value); await first.settled();
    const blobs = stored(db);
    expect(blobs).toHaveLength(2); expect(blobs[0].equals(blobs[1])).toBe(false);
    for (const cell of db.values()) {
      const text = cell instanceof Uint8Array ? Buffer.from(cell).toString('utf8') : String(cell);
      expect(text).not.toContain(key); expect(text).not.toMatch(/PRIVATE_/);
    }
    if (fault === 'corrupt') db.corruptBlobs();
    if (fault === 'swapped') expect(db.swapEqualBlobs()).toBe(true);
    const retained = stored(db); db.reconnect();
    const sent: string[] = [];
    const cold = session(db, async item => { sent.push(item.captureId); return ack(item); },
      fault === 'key' ? Buffer.alloc(32, 23).toString('base64') : key);
    cold.resume(fault === 'binding' ? hash('other owner, release or generation') : scope); await cold.settled();
    expect(sent).toEqual([]); expect(stored(db)).toEqual(retained);
  });

  it('rolls back interrupted staging and counts missing observations without replacing later results', async () => {
    const db = database(); const delivered: string[] = [];
    const capture = session(db, async item => { delivered.push(hash(item.payload)); return ack(item); });
    capture.resume(scope); await capture.settled(); db.failNextCommit();
    expect(capture.record(scope, 'tool', () => 'ROLLBACK_PRIVATE'.repeat(20_000))).toBe(false);
    expect(capture.record(scope, 'tool', () => { throw Error('PRIVATE'); })).toBe(false);
    expect(stored(db)).toEqual([]);
    capture.record(scope, 'tool', () => 'valid'); await capture.settled();
    expect(delivered).toEqual([hash(wire('tool', 'valid'))]);
    expect(captureCounts(db.storage, scope)).toMatchObject({ pending: 0, verified: 1, missing: 2 });
  });
});
