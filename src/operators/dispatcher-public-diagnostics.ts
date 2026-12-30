import { hashDiagnostic, type Correlation, type ErrorMetadata, type PublicSdkMetadata } from './dispatcher-diagnostics-wire';
import type { DeliveryReceipt } from './dispatcher-result';

// v1 wire type only. No polling, private SDK store or installed observer.
export interface PublicSdkSnapshot {
  format: 'flue-public-v3';
  receipt: { submissionDigest: string; rootDigest: string; acceptedAt: string };
  submission: { status: 'queued' | 'running' | 'completed' | 'failed' | 'aborted' | 'unknown'; attemptCount: number | null; maxAttempts: number | null };
  observations: Array<{ sequence: number; capturedAt: number; correlation: Correlation;
    metadata: PublicSdkMetadata; error?: ErrorMetadata }>;
  coverage: { complete: false; gaps: string[] };
}

/** Bind a public return to the original parent receipt. Request IDs are the
 * original delivery tokens; numeric submissions are local to one instance. */
export function receiptCorrelation(receipt: DeliveryReceipt, original: DeliveryReceipt): Correlation {
  if (!receipt.id || !receipt.requestId || !Number.isSafeInteger(receipt.submissionId) || receipt.submissionId < 1
    || receipt.id !== original.id || receipt.requestId !== original.requestId || receipt.submissionId !== original.submissionId) {
    throw new Error('Assessment binding mismatch');
  }
  return { rootDigest: hashDiagnostic(original.id), deliveryDigest: hashDiagnostic(original.requestId),
    submissionDigest: hashDiagnostic(JSON.stringify([original.id, original.requestId, original.submissionId])) };
}
