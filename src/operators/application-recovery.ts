import { z } from 'zod';
import type { Env } from '../types';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import type { ApplicationExecutionAuthority } from './application-workflow';
import { statePrefix, applicationStateRecordValid, verifyApplicationStateRecovery, type StateRecord, type ApplicationStateValue, type ApplicationCoordinationScope, type ApplicationStateRecoveryAudit } from './application-state';
import { invokeDispatcherChild } from './dispatcher-child';
import type { DispatcherApplication } from './distribution';
import { readBoundedResponse } from '../lib/bounded-stream';
import { AppError, ValidationError } from '../lib/error-types';

export interface RecoveryFactsRequest {
  human: VerifiedHumanAccessClaims;
  deadline: number;
  original: Omit<ApplicationExecutionAuthority['original'], 'owner'> & { owner?: ApplicationExecutionAuthority['original']['owner'] };
  ledger: ApplicationExecutionAuthority['ledger'];
}
export type RecoveryFacts = { resettable: false; reason: string } | {
  resettable: true; reason: string; proofDigest: string; invocation?: unknown;
  origin: { generation: number; deadline: number; terminalAt?: number };
};
// JSON escaping can expand a valid 1-KiB key sixfold; reserve room for
// its anchor metadata and the nested continuation cursor as well.
export const RECOVERY_CURSOR_MAX_CHARS = 16 * 1024;
const recoveryKey = z.string().min(1).max(1024);
const recoveryVersion = z.string().regex(/^[a-f0-9]{64}$/);
export const recoveryEntries = z.array(z.strictObject({ key: recoveryKey, version: recoveryVersion })).min(1).max(64)
  .refine(items => new Set(items.map(item => item.key)).size === items.length);
export interface RecoveryRecord {
  key: string; version: string; coordination?: ApplicationStateValue; value?: unknown; invocation?: unknown; activityId?: string;
  status: 'owned' | 'conflict' | 'unavailable'; reason: string; resettable: boolean;
}
export interface RecoveryInspection {
  record: RecoveryRecord; storageKey: string; raw?: StateRecord;
}
export const recoveryDigest = async (value: string): Promise<string> => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
const encode = (value: unknown) => JSON.stringify(value);
const bounded = (value: unknown) => new TextEncoder().encode(encode(value)).byteLength <= 64 * 1024;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export { statePrefix as applicationRecoveryPrefix };

/** Private values never cross the scope boundary. Recovery and live CAS use
 * the same stored envelope and byte identity; no domain-specific key parser. */
export async function inspectRecoveryRecord(storage: Pick<DurableObjectStorage, 'get'>, key: string, sourceId: string,
  ownerKey: string, shared?: (value: StateRecord) => ApplicationStateValue | undefined,
  installationId?: string): Promise<RecoveryInspection> {
  if (!recoveryKey.safeParse(key).success) throw new AppError('UNAVAILABLE', 503, 'Invalid stored recovery key');
  const storageKey = `${await statePrefix(sourceId)}${await recoveryDigest(key)}`;
  const raw = await storage.get<unknown>(storageKey);
  if (raw !== undefined && !bounded(raw)) throw new AppError('UNAVAILABLE', 503, 'Recovery record exceeds limit');
  const version = await recoveryDigest(`record:${encode(raw)}`);
  const base = { key, version, resettable: false };
  const blocked = (reason: string, status: RecoveryRecord['status'] = 'conflict'): RecoveryInspection =>
    ({ storageKey, record: { ...base, status, reason } });
  if (!applicationStateRecordValid(raw) || raw.key !== key) return blocked('malformed', 'unavailable');
  if (raw.sourceId !== sourceId) return blocked('source-mismatch');
  const coordination = shared?.(raw);
  if (raw.coordinationScope && Object.hasOwn(raw, 'coordination') && coordination === undefined) return blocked('scope-mismatch');
  if (coordination === undefined && (raw.ownerKey !== ownerKey
    || installationId !== undefined && raw.installationId !== installationId)) return blocked('record-owner-mismatch');
  if (raw.recovery && !await verifyApplicationStateRecovery(storage, raw)) return blocked('malformed', 'unavailable');
  return { storageKey, raw, record: { ...base, status: 'owned', reason: 'proof-required',
    ...(coordination === undefined ? { value: raw.value, activityId: raw.activityId } : { coordination }) } };
}

/** Shared Root vacancy writer. Call only inside the caller's revalidated CAS transaction. */
export async function releaseApplicationState(storage: Pick<DurableObjectTransaction, 'put'>,
  item: RecoveryInspection, input: { sourceId: string; actorHash: string; requestId: string; proofDigest: string;
    value: ApplicationStateValue; scope?: ApplicationCoordinationScope }): Promise<{ version: string; bytes: number }> {
  const original = item.raw;
  if (!original || original.sourceId !== input.sourceId) throw new Error('Recovery original unavailable');
  const prefix = await statePrefix(input.sourceId);
  const auditId = await recoveryDigest(JSON.stringify([input.actorHash, input.requestId, item.record.key]));
  const originalKey = `${prefix}original:${auditId}`;
  const record: StateRecord = { ...original, value: input.value,
    ...(input.scope ? { coordinationScope: input.scope } : {}),
    ...(item.record.coordination !== undefined ? { coordination: item.record.coordination } : {}),
    recovery: { auditId, phase: 'vacant' } };
  const version = await recoveryDigest(`record:${encode(record)}`);
  const audit: ApplicationStateRecoveryAudit = { sourceId: input.sourceId, key: item.record.key,
    originalVersion: item.record.version, originalKey,
    requestId: input.requestId, actorHash: input.actorHash, originalOwnerHash: original.ownerKey,
    time: Date.now(), proofDigest: input.proofDigest, releasedVersion: version };
  if (![record, original, audit].every(bounded)) throw new Error('Recovery record exceeds limit');
  await storage.put(originalKey, original);
  await storage.put(item.storageKey, record);
  await storage.put(`${prefix}audit:${auditId}`, audit);
  return { version, bytes: new TextEncoder().encode(encode(record)).byteLength
    + new TextEncoder().encode(encode(original)).byteLength + new TextEncoder().encode(encode(audit)).byteLength };
}

// Progress only, never authority: Registry revalidates the owned anchor and
// package-selected scope on every continuation.
const previewCursor = z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('scope'), after: z.string().max(3000).optional() }),
  z.strictObject({ phase: z.literal('records'), after: z.string().max(3000).optional(),
    anchor: z.strictObject({ key: recoveryKey, version: recoveryVersion }) }),
]);
export function parseRecoveryCursor(value?: string): z.infer<typeof previewCursor> {
  try {
    return value === undefined ? { phase: 'scope' } : previewCursor.parse(JSON.parse(z.string().max(RECOVERY_CURSOR_MAX_CHARS).parse(value)));
  } catch { throw new ValidationError('Invalid recovery cursor'); }
}

/** Fixed namespace traversal, bounded pages, explicit cursor; no arbitrary storage prefix. */
export async function recoveryInventoryPage(storage: Pick<DurableObjectStorage, 'list' | 'get'>, sourceId: string,
  after?: string): Promise<{ keys: string[]; nextCursor: string | null }> {
  const prefix = await statePrefix(sourceId);
  let cursor = after;
  if (cursor !== undefined && (!cursor.startsWith(prefix) || cursor.length > 2048)) throw new ValidationError('Invalid recovery cursor');
  const page = new Map<string, unknown>();
  let pageBytes = 0, exhausted = false;
  for (let index = 0; index < 64; index++) {
    const next = await storage.list<unknown>({ prefix, limit: 1, ...(cursor ? { startAfter: cursor } : {}) });
    if (!next.size) { exhausted = true; break; }
    const [storageKey, value] = [...next][0];
    const size = new TextEncoder().encode(encode(value)).byteLength;
    if (size > 64 * 1024) throw new AppError('UNAVAILABLE', 503, 'Recovery record exceeds limit');
    if (pageBytes + size > 1024 * 1024) break;
    pageBytes += size;
    page.set(storageKey, value);
    cursor = storageKey;
  }
  const keys: string[] = [];
  for (const [storageKey, value] of page) {
    // Audit and request receipts share the namespace but are not state.
    if (storageKey.slice(prefix.length).includes(':')) continue;
    if (object(value) && typeof value.key === 'string') keys.push(value.key);
  }
  return { keys, nextCursor: exhausted ? null : cursor! };
}

const responseSchema = z.strictObject({ scope: z.strictObject({ prefix: recoveryKey, anchorKey: recoveryKey }).optional(),
  items: z.array(z.strictObject({ key: recoveryKey, label: z.string().min(1).max(256),
    disposition: z.enum(['reset', 'skip']), reason: z.string().min(1).max(256), value: z.json().optional() })).max(64) });
/** Management asks the pinned application for a decision, not a protected effect.
 * No OPERATOR binding, identity, network or installation credential enters this step. */
export async function callApplicationRecovery(env: Env, application: DispatcherApplication,
  operation: 'scope' | 'reset', configuration: unknown, records: RecoveryRecord[], requestId: string,
  reauthorize: () => Promise<void>) {
  if (records.length > 64 || new TextEncoder().encode(encode(records)).byteLength > 1024 * 1024) throw Error('Recovery batch exceeded');
  await reauthorize();
  if (!env.LOADER) throw Error('Application recovery unavailable');
  const signal = AbortSignal.timeout(15_000);
  const response = await invokeDispatcherChild(env.LOADER, application, null, { kind: 'recovery',
    operation, configuration, records, requestId, now: Date.now() }, signal);
  const bytes = await readBoundedResponse(response, 1024 * 1024, 'Application recovery', signal);
  if (!response.ok) throw Error('Application recovery unavailable');
  const result = responseSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  const allowed = new Set(records.map(record => record.key));
  if (new Set(result.items.map(item => item.key)).size !== result.items.length
    || result.items.some(item => !allowed.has(item.key))) throw Error('Unbound application recovery result');
  await reauthorize();
  return result;
}
