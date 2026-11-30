import type { D1Session } from '../lib/session-repository';

export const HERMES_MERGE_BUDGET_MS = 20 * 60_000;

/** The queue head is fenced from terminal use before this runs. Native model
 * access still belongs to the current, live container until teardown starts. */
export const HERMES_FINAL_SAVE_BUDGET_MS = 180_000;
const FINAL_SAVE_RETRIES = 3;

export async function mergeAfterFinalSave<T>(input: {
  signal: AbortSignal;
  finalSyncBudgetMs: number;
  assertCurrent(): Promise<void>;
  forwardExisting(request: Request): Promise<Response>;
  readSavedSnapshot(signal: AbortSignal): Promise<string | undefined>;
  startupDisabled?(generation: unknown): Promise<T>;
  merge(attempt: { deadline: number; signal: AbortSignal; finalSaveConfirmed: boolean; snapshotId?: string; legacyBaselineAbsent?: unknown }): Promise<T>;
}): Promise<T> {
  const { signal } = input;
  const saveDeadline = Date.now() + input.finalSyncBudgetMs;
  let finalSaveConfirmed = false;
  let snapshotId: string | undefined;
  let legacyBaselineAbsent: unknown;
  for (let attempt = 0; attempt <= FINAL_SAVE_RETRIES; attempt++) {
    signal.throwIfAborted();
    await input.assertCurrent();
    const remaining = saveDeadline - Date.now();
    if (remaining <= 0) break;
    const saveSignal = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
    let response: Response;
    let receipt: { synced?: unknown; snapshotId?: unknown; reason?: unknown; generation?: unknown; syncDispatched?: unknown } | null;
    try {
      response = await input.forwardExisting(new Request('http://localhost/internal/final-sync', {
        method: 'POST', headers: { 'x-codeflare-hermes-merge': '1' }, signal: saveSignal,
      }));
      receipt = await response.json();
      saveSignal.throwIfAborted();
    } catch { break; } // Lost acknowledgement can mean a save is still running.
    if (input.startupDisabled && response.status === 409
        && receipt?.synced === false && receipt.reason === 'hermes-disabled-at-startup') {
      return input.startupDisabled(receipt.generation);
    }
    if (response.ok && receipt?.synced === true) {
      finalSaveConfirmed = true;
      if (typeof receipt.snapshotId === 'string' && /^[a-f0-9]{64}$/.test(receipt.snapshotId)) snapshotId = receipt.snapshotId;
      if (receipt.reason === 'hermes-legacy-baseline-absent') legacyBaselineAbsent = receipt.generation;
      break;
    }
    // Only retry when the Host proves that no save was dispatched or it completed and failed.
    if (receipt?.synced !== false || !(
      response.status === 409 && receipt.reason === 'disk-space-blocked' && receipt.syncDispatched === false
      || response.status === 503 && ['hermes-save-not-started', 'hermes-merge-unavailable', 'daemon-not-running'].some(reason => reason === receipt.reason)
      || response.status === 500 && receipt.reason === 'bisync-failed'
    )) break;
  }
  signal.throwIfAborted();
  await input.assertCurrent();
  const deadline = Date.now() + HERMES_MERGE_BUDGET_MS;
  const mergeSignal = AbortSignal.any([signal, AbortSignal.timeout(HERMES_MERGE_BUDGET_MS)]);
  if (!snapshotId && legacyBaselineAbsent === undefined) snapshotId = await input.readSavedSnapshot(mergeSignal);
  await input.assertCurrent();
  mergeSignal.throwIfAborted();
  return input.merge({ deadline, signal: mergeSignal, finalSaveConfirmed, snapshotId, legacyBaselineAbsent });
}

export function verifiedHermesMerge(value: unknown, row: D1Session, snapshotId: string): boolean {
  // An old Host can acknowledge a versioned merge without writing the fixed masters.
  if (!value || typeof value !== 'object' || 'revision' in value) return false;
  const { source } = value as { source?: Record<string, unknown> };
  return source?.owner === row.ownerKey && source.sessionId === row.sessionId
    && source.generation === (row.shutdown?.sourceGeneration ?? row.lifecycleGeneration)
    && source.intent === row.shutdown?.intent && source.snapshotId === snapshotId;
}
