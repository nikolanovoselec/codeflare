import { z } from 'zod';
import { getOrImportKey, encryptForKV, decryptFromKV } from '../lib/kv-crypto';
import { bindingSchema, counter, digestSchema, diagnosticBytes, canonicalDiagnostic, hashDiagnostic, encodeOpaque, decodeOpaque,
  eventSchema, handoff, boundaries, dispatcherFunctionalFailure, type DispatcherFunctionalFailure,
  type DiagnosticBinding, type DiagnosticEvent } from './dispatcher-diagnostics-wire';
import { DIAGNOSTIC_INDEX, indexSchema, eventKey, capsuleKey, capsuleSchema, readDiagnosticHealth, sameBinding,
  diagnosticPointers, type FenceReason } from './dispatcher-diagnostics-store';
import type { DispatcherOperationDiagnostics } from './dispatcher-runtime-diagnostics';
import { explainHandoffs, lastDiagnostic, matchPlatformEvidence, recovers, type PlatformEvidence } from './dispatcher-diagnosis';
import { safePiAuthFailure, type SafePiAuthFailure } from './pi-auth-failure';

const rawCounts = z.strictObject({ verified: counter.nullable(), pending: counter.nullable(),
  unacknowledged: counter.nullable(), missing: counter.nullable() });
const settlementSchema = z.enum(['pending', 'answered', 'model_error', 'faulted', 'interrupted', 'reset', 'aborted', 'unconfirmed', 'not-requested']);

// Transport refusal details are separate summary fields, not part of the public handoff.
function failureHandoff({ transportReason: _reason, transportDisposition: _disposition, ...value }: DispatcherFunctionalFailure) {
  return value;
}

export class DiagnosticReadError extends Error {
  constructor(public readonly status: 400 | 404 | 409 | 503, public readonly code: string) { super(code); }
}
export interface DiagnosticReadState {
  ownerKey?: string; activityId: string; binding: DiagnosticBinding; bindingValid: boolean;
  expectedIndex: boolean; logging: boolean; status?: string; operations: number | null;
  publicSdkVersion?: string; rootDigest?: string; submissionDigest?: string; deliveryDigest?: string; fence?: FenceReason;
  lastHandoff?: z.infer<typeof handoff>; collection?: 'collected' | 'unconfirmed'; cleanup?: 'aborted' | 'unconfirmed';
  authFailure?: SafePiAuthFailure; platform?: PlatformEvidence; rawCapture?: z.infer<typeof rawCounts>;
  observation?: { rootDigest: string; submissionDigest: string; status: 'pending' };
  settlement?: z.infer<typeof settlementSchema>; failedDelivery?: boolean; statusReadGap?: boolean;
  unresolved?: number | null;
  recorderUnavailable?: boolean; functionalFailure?: DispatcherFunctionalFailure;
}
export type OperationRecord = DispatcherOperationDiagnostics['records'][number] & {
  kind: 'operation'; id: string; generation: number; availability: 'retained' | 'unavailable';
  correlation?: DiagnosticEvent['correlation']; cause?: DiagnosticEvent['cause'];
  association: 'verified' | 'unassociated' | 'changed-binding' | 'legacy' | 'unavailable';
};
type PublicRecord = DiagnosticEvent | OperationRecord;
const cursorSchema = z.strictObject({ version: z.literal(1), ownerScope: digestSchema, activityId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  binding: bindingSchema, highWater: z.strictObject({ events: counter.nullable(), operations: counter.nullable() }), epoch: counter,
  segment: z.enum(['events', 'operations', 'complete']), lastSequence: counter, position: z.string().max(1024).nullable() });
type Cursor = z.infer<typeof cursorSchema>;
type DiagnosticReadView = 'summary' | 'history' | 'detail' | 'export';
export interface DiagnosticReadOptions { view: DiagnosticReadView; cursor?: string; recordId?: string }
export async function readActivityDiagnostics(input: {
  storage: DurableObjectStorage; env: { ENCRYPTION_KEY?: string }; ownerKey: string;
  state: () => Promise<DiagnosticReadState | null>;
  projectOperation: (id: string, raw: unknown, state: DiagnosticReadState, generation: number) => Promise<OperationRecord>;
}, options: DiagnosticReadOptions): Promise<Record<string, unknown> | null> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ensureLive = () => { if (timedOut) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE'); };
  const run = async (): Promise<Record<string, unknown> | null> => {
    const before = await input.state(); ensureLive();
    if (!before || before.ownerKey !== input.ownerKey) return null;
    if (!before.bindingValid) throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
    const rawIndex = await input.storage.get(DIAGNOSTIC_INDEX); ensureLive();
    const parsedIndex = indexSchema.safeParse(rawIndex);
    let index = parsedIndex.success && diagnosticBytes(parsedIndex.data) <= 8192
      && sameBinding(parsedIndex.data, before.binding) ? parsedIndex.data : null;
    let unavailable = before.expectedIndex && !index;
    // Reads never repair a missing/corrupt recorder, migrate legacy entries or create a cursor secret.
    let gapList: string[];
    try { gapList = unavailable ? ['recorder-unavailable'] : index ? await readDiagnosticHealth(input.storage, index) : ['legacy-uncaptured']; }
    catch { index = null; unavailable = true; gapList = ['recorder-unavailable']; }
    if (before.recorderUnavailable && !gapList.includes('recorder-unavailable')) gapList.push('recorder-unavailable');
    if (!before.logging && !gapList.includes('logging-disabled')) gapList.push('logging-disabled');
    if ((['unknown', 'failed', 'cancel-requested'].includes(before.status ?? '') && !before.fence
      || before.fence?.code === 'platform-evidence-required') && !gapList.includes('platform-evidence-required')) gapList.push('platform-evidence-required');
    const knownLoss = !!index && (index.evictedRoutine > 0 || index.droppedFailure > 0 || index.droppedTerminal > 0
      || index.oversized > 0 || index.rejected > 0 || gapList.some(gap => !['legacy-uncaptured', 'logging-disabled'].includes(gap)));
    const health = { status: knownLoss ? 'loss' : unavailable ? 'unavailable' : 'available',
      sdkImport: unavailable ? 'unavailable' : index?.sdkImport ?? 'legacy', gaps: gapList };
    const retention = { epoch: index?.epoch ?? null, firstSequence: index?.firstSequence ?? null,
      lastSequence: index ? index.nextSequence - 1 : null, routineLimit: 1536, failureLimit: 64, terminalLimit: 64,
      evictedRoutine: index?.evictedRoutine ?? null, droppedFailure: index?.droppedFailure ?? null,
      droppedTerminal: index?.droppedTerminal ?? null, oversized: index?.oversized ?? null, rejected: index?.rejected ?? null };
    let highWater = { events: index ? index.nextSequence - 1 : null, operations: before.operations };
    const ownerScope = hashDiagnostic(input.ownerKey);
    const aad = `operator-diagnostics-v2:${ownerScope}:${before.activityId}`;
    let cryptoKey: CryptoKey | null = null;
    let cursor: Cursor = { version: 1, ownerScope, activityId: before.activityId, binding: before.binding,
      highWater, epoch: index?.epoch ?? 0, segment: 'events', lastSequence: 0, position: null };
    if (options.view === 'history' || options.view === 'export') {
      try { cryptoKey = await getOrImportKey(input.env); } catch { throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE'); }
      if (!cryptoKey) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
    }
    if (options.cursor) {
      try {
        const sealed = decodeOpaque(options.cursor, 4096);
        if (!sealed.startsWith('v1:')) throw new Error('Invalid cursor');
        const plaintext = await decryptFromKV(sealed.slice(3), cryptoKey!, aad);
        cursor = cursorSchema.parse(JSON.parse(plaintext));
        if (canonicalDiagnostic(cursor) !== plaintext) throw new Error('Noncanonical cursor');
        if (cursor.ownerScope !== ownerScope || cursor.activityId !== before.activityId) throw new Error('Foreign cursor');
      } catch { throw new DiagnosticReadError(400, 'INVALID_DIAGNOSTICS_CURSOR'); }
      if (!sameBinding(cursor.binding, before.binding) || cursor.epoch !== (index?.epoch ?? 0)) throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
      if (cursor.highWater.events !== null && (highWater.events === null || cursor.highWater.events > highWater.events)
        || cursor.highWater.events === null && highWater.events !== null || cursor.highWater.operations !== null
        && (highWater.operations === null || cursor.highWater.operations > highWater.operations)) throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
      highWater = cursor.highWater;
    }
    const common = () => ({ version: 2, activityId: before.activityId, capturedAt: Date.now(), consistency: 'stable-binding',
      binding: before.binding, highWater, health, retention });
    const readEvent = async (id: string): Promise<DiagnosticEvent> => {
      const record = eventSchema.parse(await input.storage.get(eventKey(Number(id.slice(2))))); ensureLive();
      if (record.id !== id || record.generation > before.binding.generation || diagnosticBytes(record) > 4096
        || (record.publicSdk ? !before.publicSdkVersion || record.source.baseVersion !== before.publicSdkVersion
          : record.owner === 'sdk' || record.source.frames.length > 0)) {
        throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
      }
      return record;
    };
    const eventIds = index ? [...new Set([...index.routineIds, ...index.pinnedEventIds])]
      .filter(id => Number(id.slice(2)) <= (highWater.events ?? 0)).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))) : [];
    let response: Record<string, unknown>;
    if (options.view === 'summary') {
      const fenced = before.fence;
      const functional = dispatcherFunctionalFailure.safeParse(before.functionalFailure);
      const original = functional.success && functional.data.generation === before.binding.generation ? functional.data : undefined;
      const essential = original && failureHandoff(original);
      const retained = index && !unavailable ? await diagnosticPointers(input.storage) : undefined;
      const pointers = retained?.ids ?? [];
      const lastHandoff = handoff.safeParse(before.lastHandoff).data;
      // Always include the first incident, its predecessor and exact recovery. Fill
      // only the remaining places from the tail, even for long-running activities.
      const selected = [...new Set([...pointers.filter(id => eventIds.includes(id)), ...eventIds.slice(-32).reverse()])]
        .slice(0, 32).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
      const records = await Promise.all(selected.map(readEvent));
      // Retain every interrupted read in history, but a subsequent successful
      // status observation for this exact submission closes its active gap.
      const statusGap = before.statusReadGap && before.submissionDigest && before.settlement === 'pending'
        ? { boundary: 'settlement', correlation: { rootDigest: before.rootDigest, deliveryDigest: before.deliveryDigest,
          submissionDigest: before.submissionDigest } } : undefined;
      const timeline = explainHandoffs(records.filter(row => !(row.owner === 'host' && row.boundary === 'settlement'
        && row.code === 'continuation-not-ready' && row.outcome === 'unknown' && row.generation === before.binding.generation
        && row.correlation.submissionDigest && row.correlation.submissionDigest === before.submissionDigest
        && (before.statusReadGap === false || ['answered', 'model_error', 'faulted'].includes(before.settlement ?? '')))));
      let failure = timeline.failure;
      const progress = timeline.last;
      if (fenced && failure && failure.code !== 'effect-unknown' && progress && progress.sequence > failure.sequence) {
        failure = lastDiagnostic(records, row => row.owner === 'host' && row.generation === fenced.generation && row.outcome === 'unknown'
          && row.code === fenced.code && row.boundary === fenced.boundary && row.sequence > progress.sequence);
      }
      const first = timeline.firstFailure;
      // A failure committed with its transition outranks a later wrapper. Enrich it
      // only with the exact same event, not the most recent matching boundary.
      const joined = essential && first && essential.generation === first.generation && essential.boundary === first.boundary
        && essential.code === first.code && canonicalDiagnostic(essential.correlation) === canonicalDiagnostic(first.correlation)
        && canonicalDiagnostic(essential.childFailure ?? null) === canonicalDiagnostic(first.childFailure ?? null);
      const firstFailure = joined && first && essential ? { ...first, ...essential, previousSuccess: essential.previousSuccess ?? first.previousSuccess }
        : essential ?? first ?? null;
      const missing = timeline.missing;
      const predecessor = essential?.previousSuccess;
      const toolGap = essential?.boundary === 'settlement' && predecessor?.boundary === 'effect' && predecessor.correlation.taskId
        ? { boundary: 'tool', correlation: predecessor.correlation, previousSuccess: predecessor } : undefined;
      const authFailure = safePiAuthFailure(before.authFailure);
      const recovered = !fenced && (before.unresolved === 0 || before.unresolved === undefined)
        && (essential?.disposition === 'recovered' && (!failure || failure.code === 'effect-unknown'
        && failure.correlation.logicalOrdinal === essential.correlation.logicalOrdinal
        && failure.correlation.requestDigest === essential.correlation.requestDigest)
        || failure && records.some(event => recovers(failure!, event)));
      const incomplete = unavailable || before.recorderUnavailable || health.status === 'loss' || !before.logging || before.unresolved === null
        || !index || missing || statusGap || ['unknown', 'failed', 'cancel-requested'].includes(before.status ?? '') && !fenced;
      const subject = records.find(row => row.id === before.platform?.target.eventId
        && (firstFailure && 'id' in firstFailure && row.id === firstFailure.id || row.id === missing?.id));
      const platform = before.platform || missing?.code === 'platform-evidence-required' || gapList.includes('platform-evidence-required')
        ? matchPlatformEvidence(before.activityId, subject?.generation ?? before.binding.generation, subject?.id, before.platform) : undefined;
      const observedPending = before.observation?.status === 'pending' && before.submissionDigest
        && before.observation.rootDigest === before.rootDigest && before.observation.submissionDigest === before.submissionDigest;
      const settlement = settlementSchema.safeParse(before.settlement ?? (observedPending ? 'pending' : undefined)).data;
      // A reconciled write closes only that incident. The final receipt or the
      // collected report's delivery coverage can still prove a failed assessment.
      const assessmentFailure = !fenced && (recovered || !firstFailure && !failure)
        && (settlement === 'model_error' || settlement === 'faulted' || before.failedDelivery === true);
      if (assessmentFailure) failure = undefined; // Do not link the current blocker to an earlier recovered event.
      const raw = before.logging && rawCounts.safeParse(before.rawCapture).data;
      const rawCapture = !raw ? { status: before.logging ? 'unavailable' : 'disabled', verified: null, pending: null,
        unacknowledged: null, missing: null } : { ...raw, status: raw.missing ? 'missing' : raw.unacknowledged ? 'unacknowledged'
          : raw.pending ? 'pending' : raw.verified ? 'verified' : 'unavailable' };
      let openWrite: OperationRecord | undefined;
      // Only a current journal row can establish an open effect. Optional events
      // may describe an earlier uncertainty that has since been resolved.
      const unresolvedEffects: Array<Pick<OperationRecord, 'id' | 'correlation' | 'operationKind'>> =
        before.unresolved === undefined ? timeline.unresolvedEffects : [];
      if (before.unresolved) {
        let startAfter: string | undefined;
        for (let page = 0; page < 32 && unresolvedEffects.length < Math.min(before.unresolved, 8); page++) {
          const prefix = `dispatcher:operation:${before.binding.generation}:`;
          const rows = await input.storage.list({ prefix, limit: 32, ...(startAfter ? { startAfter } : {}) }); ensureLive();
          for (const [key, row] of rows) {
            startAfter = key;
            if (row && typeof row === 'object' && 'phase' in row && row.phase === 'completed') continue;
            const projected = await input.projectOperation(key.slice(prefix.length), row, before, before.binding.generation);
            ensureLive();
            if (projected.status === 'unknown' && projected.operationKind === 'source-mutation') openWrite ??= projected;
            if (projected.status !== 'completed') unresolvedEffects.push({ id: projected.id, correlation: projected.correlation ?? {},
              operationKind: projected.operationKind });
            if (unresolvedEffects.length === 8) break;
          }
          if (rows.size < 32) break;
        }
      }
      const activeWrite = openWrite && !fenced ? openWrite : undefined;
      const writeEvent = activeWrite && lastDiagnostic(records, row => row.code === 'effect-unknown'
        && row.generation === activeWrite.generation && row.correlation.logicalOrdinal === activeWrite.ordinal
        && row.correlation.requestDigest === activeWrite.requestDigest);
      if (activeWrite) failure = writeEvent;
      const state = assessmentFailure || activeWrite ? 'observed-failure'
        : fenced?.code === 'platform-evidence-required' || essential?.code === 'platform-evidence-required' ? 'evidence-incomplete'
        : recovered ? 'recovered-failure' : fenced || firstFailure || failure || authFailure ? 'observed-failure'
          : incomplete ? 'evidence-incomplete' : 'no-failure-observed';
      const primary = !failure && !activeWrite && !fenced && !assessmentFailure ? essential : undefined;
      const cause = failure?.cause ?? primary?.cause;
      const childFailure = !fenced || failure && fenced.code === failure.code && fenced.boundary === failure.boundary
        && fenced.generation === failure.generation ? failure?.childFailure ?? primary?.childFailure : undefined;
      const publicCode = cause?.publicCode ?? failure?.error?.publicCode;
      const nextCheck = activeWrite ? 'inspect-failure' : authFailure ? 'inspect-provider-login' : assessmentFailure ? 'inspect-failure'
        : settlement === 'pending' && !fenced ? 'inspect-pending-handoff'
        : platform?.status === 'unavailable' && (missing || fenced?.code === 'platform-evidence-required') ? 'inspect-platform-events'
          : fenced || (essential || failure) && !recovered || before.unresolved ? 'inspect-failure'
            : gapList.includes('sdk-import-incomplete') ? 'inspect-sdk-import'
              : gapList.includes('platform-evidence-required') ? 'inspect-platform-events' : incomplete ? 'inspect-retention-gap' : 'none';
      response = { ...common(), rawCapture, capture: unavailable ? 'unavailable' : !before.logging ? 'disabled' : index ? 'enabled' : 'legacy',
        provenance: { hostRevision: null, sdkBaseRuntime: before.publicSdkVersion ?? null, sdkBaseAgents: null, patchSetDigest: null },
        capabilities: boundaries.map(boundary => ({ boundary, availability: boundary === 'platform' ? 'platform-required'
          : ['canonical-commit', 'release'].includes(boundary) || !before.logging ? 'unavailable' : 'supported',
          persistence: unavailable || !before.logging || ['canonical-commit', 'release', 'platform'].includes(boundary)
            ? 'unavailable' : 'host-persisted' })),
        sdkBinding: before.rootDigest && before.submissionDigest ? { status: 'available', rootDigest: before.rootDigest,
          submissionDigest: before.submissionDigest } : { status: 'unavailable', reason: 'unbound' },
        fence: fenced ?? null, diagnosis: { state,
          ...(['queued', 'running', 'waiting', 'completed', 'failed', 'cancel-requested', 'unknown'].includes(before.status ?? '')
            ? { executionStatus: before.status } : {}),
          code: activeWrite ? 'effect-unknown' : assessmentFailure ? 'settlement-failed'
            : fenced?.code ?? failure?.code ?? firstFailure?.code ?? missing?.code ?? (statusGap ? 'continuation-not-ready' : 'none'),
          firstFailure, lastHandoff, collection: before.collection, cleanup: before.cleanup,
          stages: timeline.stages, unresolvedEffects, unresolvedCount: before.unresolved ?? null,
          ...(platform ? { platform } : {}), ...(settlement ? { settlement } : {}), ...(authFailure ? { authFailure } : {}),
          missingHandoff: timeline.missingHandoff ?? statusGap ?? toolGap ?? (settlement === 'unconfirmed' ? { boundary: before.submissionDigest ? 'settlement' : 'submission' } : undefined),
          lastConfirmedId: timeline.confirmed?.id ?? null, failedId: failure?.id ?? activeWrite?.id ?? cause?.operationId ?? null,
          ...(publicCode ? { publicCode } : {}),
          ...(childFailure ? { childFailure } : failure?.error?.sdkService || essential?.sdkService
            ? { sdkService: failure?.error?.sdkService ?? essential?.sdkService } : {}),
          ...(failure?.error?.journal ? { journal: failure.error.journal } : {}),
          ...(cause ? { transportStatus: cause.transportStatus }
            : failure?.error?.transportStatus === undefined ? (primary?.transportStatus
              ? { transportStatus: primary.transportStatus, transportReason: original?.transportReason,
                transportDisposition: original?.transportDisposition } : {}) : {
            transportStatus: failure.error.transportStatus, transportReason: failure.error.transportReason,
            transportDisposition: failure.error.transportDisposition }),
          ...(failure && progress && progress.sequence > failure.sequence
            ? { continuedId: progress.id } : {}),
          nextCheck } };
    } else {
      if (unavailable || before.recorderUnavailable) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
      const prefix = 'dispatcher:operation:';
      let inspected = 0;
      let pages = 0;
      let probe: { position: string | undefined; entries: Map<string, unknown> } | undefined;
      const operationPage = async (position?: string, limit = 32) => {
        if (probe && probe.position === position) { const entries = probe.entries; probe = undefined; return entries; }
        if (pages >= 32 || inspected >= 1024) return null;
        const entries = await input.storage.list<unknown>({ prefix, limit: Math.min(limit, 1024 - inspected),
          ...(position ? { startAfter: position } : {}) }); ensureLive();
        pages++; inspected += entries.size;
        return entries;
      };
      // Probe once for the passive read boundary, then consume that same page rather
      // than enumerating/counting it again. Stay within the 1024-entry/32-page budget.
      const probePosition = cursor.segment === 'operations' ? cursor.position ?? undefined : undefined;
      const probeEntries = await operationPage(probePosition);
      if (probeEntries) probe = { position: probePosition, entries: probeEntries };
      const operationIdentity = (key: string, raw: unknown) => {
        const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as { generation?: unknown } : null;
        const match = /^dispatcher:operation:(0|[1-9][0-9]*):(.+)$/.exec(key);
        const generation = match ? Number(match[1]) : NaN;
        if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0
          || generation > before.binding.generation || stored?.generation !== generation || !match) {
          throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        }
        const operationId = match[2];
        return { operationId, generation, id: `o-${generation}-${hashDiagnostic(operationId)}` };
      };
      const project = async (key: string, raw: unknown) => {
        const identity = operationIdentity(key, raw);
        const record = await input.projectOperation(identity.operationId, raw, before, identity.generation); ensureLive();
        if (record.id !== identity.id || record.generation !== identity.generation) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        if (diagnosticBytes(record) > 4096) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        return record;
      };
      if (options.view === 'detail') {
        const id = options.recordId ?? '';
        let record: PublicRecord | undefined;
        if (/^e-[1-9][0-9]*$/.test(id) && eventIds.includes(id)) record = await readEvent(id);
        else if (/^o-(0|[1-9][0-9]*)-[a-f0-9]{64}$/.test(id)) {
          let position: string | undefined;
          let exhausted = false;
          while (!record) {
            const entries = await operationPage(position);
            if (!entries) break;
            for (const [key, raw] of entries) {
              position = key;
              if (operationIdentity(key, raw).id === id) { record = await project(key, raw); break; }
            }
            if (entries.size < 32) { exhausted = true; break; }
          }
          if (!record && !exhausted) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        }
        if (!record) throw new DiagnosticReadError(404, 'DIAGNOSTICS_RECORD_NOT_FOUND');
        let capsule;
        if (record.kind === 'event' && record.capsuleId) {
          capsule = capsuleSchema.parse(await input.storage.get(capsuleKey(record.capsuleId))); ensureLive();
          if (capsule.id !== record.capsuleId || capsule.binding.generation !== record.generation
            || capsule.binding.artifactDigest !== before.binding.artifactDigest || capsule.binding.inputDigest !== before.binding.inputDigest
            || capsule.kind === 'terminal' && capsule.id !== `t-${record.generation}`
            || capsule.eventId !== record.id || diagnosticBytes(capsule) > 8192) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        }
        response = { ...common(), record, ...(capsule ? { capsule } : {}) };
      } else {
        const records: PublicRecord[] = [];
        let usedBytes = 0;
        const accept = (record: PublicRecord) => {
          const bytes = diagnosticBytes(record);
          if (records.length >= 32 || usedBytes + bytes > 65536 - 8192) return false;
          records.push(record); usedBytes += bytes; return true;
        };
        if (cursor.segment === 'events') {
          for (const id of eventIds) {
            if (Number(id.slice(2)) <= cursor.lastSequence) continue;
            if (records.length >= 32) break;
            const record = await readEvent(id);
            if (!accept(record)) break;
            cursor.lastSequence = record.sequence;
          }
          if (!eventIds.some(id => Number(id.slice(2)) > cursor.lastSequence)) { cursor.segment = 'operations'; cursor.position = null; }
        }
        if (cursor.segment === 'operations') {
          let stop = false;
          while (!stop && records.length < 32) {
            const entries = await operationPage(cursor.position ?? undefined);
            if (!entries) break;
            for (const [key, raw] of entries) {
              if (records.length >= 32) { stop = true; break; }
              const record = await project(key, raw);
              if (record.generation < before.binding.generation || highWater.operations === null || record.ordinal === null || record.ordinal < highWater.operations) {
                if (!accept(record)) { stop = true; break; }
              }
              cursor.position = key;
            }
            if (!stop && entries.size < 32) { cursor.segment = 'complete'; cursor.position = null; break; }
          }
        }
        const complete = cursor.segment === 'complete';
        let nextCursor: string | null = null;
        if (!complete) {
          try { nextCursor = encodeOpaque(await encryptForKV(canonicalDiagnostic(cursor), cryptoKey!, aad)); }
          catch { throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE'); }
          if (nextCursor.length > 4096) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
        }
        const retainedStatus = health.status === 'loss' ? 'loss' : health.status === 'unavailable' ? 'unavailable' : 'complete';
        response = { ...common(), records, nextCursor, pageStatus: complete ? 'complete' : 'more', retainedStatus,
          sourceOrder: 'diagnostic-sequence-then-operation-storage-key' };
        if (options.view === 'export') {
          const snapshot = { binding: before.binding, highWater, epoch: retention.epoch };
          response.snapshotDigest = hashDiagnostic(canonicalDiagnostic(snapshot));
          response.partDigest = hashDiagnostic(canonicalDiagnostic({ ...snapshot, records, pageStatus: response.pageStatus, retainedStatus }));
        }
      }
    }
    const after = await input.state(); ensureLive();
    if (!after || after.ownerKey !== input.ownerKey || after.activityId !== before.activityId) return null;
    if (!after.bindingValid || !sameBinding(after.binding, before.binding)) throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
    if (options.view === 'summary' && (before.unresolved !== after.unresolved || before.operations !== after.operations
      || before.status !== after.status || before.deliveryDigest !== after.deliveryDigest || before.submissionDigest !== after.submissionDigest || before.rootDigest !== after.rootDigest
      || before.settlement !== after.settlement || before.failedDelivery !== after.failedDelivery || before.statusReadGap !== after.statusReadGap
      || before.collection !== after.collection || before.cleanup !== after.cleanup
      || JSON.stringify(before.functionalFailure) !== JSON.stringify(after.functionalFailure)
      || JSON.stringify(before.lastHandoff) !== JSON.stringify(after.lastHandoff))) {
      throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
    }
    const finalIndexRaw = await input.storage.get(DIAGNOSTIC_INDEX); ensureLive();
    const finalIndex = indexSchema.safeParse(finalIndexRaw);
    if (index && (!finalIndex.success || !sameBinding(finalIndex.data, index) || finalIndex.data.epoch !== index.epoch)) throw new DiagnosticReadError(409, 'DIAGNOSTICS_BINDING_CHANGED');
    if (diagnosticBytes(response) > 65536) throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
    return response;
  };
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { timedOut = true; reject(new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE')); }, 10000);
    })]);
  } catch (error) {
    if (error instanceof DiagnosticReadError) throw error;
    throw new DiagnosticReadError(503, 'DIAGNOSTICS_UNAVAILABLE');
  } finally { clearTimeout(timer); }
}
