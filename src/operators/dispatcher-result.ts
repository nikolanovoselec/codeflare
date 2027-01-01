import { createHash } from 'node:crypto';
import type { AssessmentOutcome } from '../../scripts/operator-package/dispatcher';
export type { AssessmentOutcome } from '../../scripts/operator-package/dispatcher';

export interface DeliveryReceipt {
  id: string;
  requestId: string;
  submissionId: number;
}

// JSON.parse accepts exponents outside the finite number range. Reject them
// before Flue can serialize them as null and again on the received proposal.
export function proposalValue(_key: string, value: unknown) {
  if (typeof value === 'number' && !Number.isFinite(value) || value === undefined
    || typeof value === 'function' || typeof value === 'symbol') throw new Error('Invalid proposal JSON');
  return value;
}

/** Project only Flue's single proposal or a definite failure. Neither the SDK's
 * text nor an error detail is application progress or proof of a business effect. */
export function assessmentOutcome(receipt: DeliveryReceipt, reply: {
  requestId?: string; submissionId: number; status: string; reason?: string; detail?: unknown; text: string; data: Record<string, unknown>;
}, limit: number): AssessmentOutcome {
  if (reply.requestId === receipt.requestId && reply.submissionId === receipt.submissionId
    && Number.isSafeInteger(receipt.submissionId) && receipt.submissionId > 0 && receipt.requestId
    && reply.data && typeof reply.data === 'object' && !Array.isArray(reply.data)) {
    if (reply.status === 'unanswered' && (reply.reason === 'model_error' || reply.reason === 'faulted')
      && reply.text === '' && !Object.keys(reply.data).length) return { status: 'failed', reason: reply.reason };
    const proposal = reply.data.assessment;
    if (reply.status === 'done' && typeof reply.text === 'string' && reply.reason === undefined && reply.detail === undefined
      && Object.keys(reply.data).length === 1
      && Object.hasOwn(reply.data, 'assessment') && proposal && typeof proposal === 'object' && !Array.isArray(proposal)) {
      // The fixed finish tool wrote a JSON object; don't retain the RPC envelope.
      const wire = JSON.stringify(proposal, proposalValue);
      if (new TextEncoder().encode(wire).byteLength > limit) throw new Error('Assessment exceeds admitted capacity');
      return { status: 'answered', assessment: JSON.parse(wire) };
    }
  }
  throw new Error('Unconfirmed assessment');
}

interface Scope {
  activityId: string; generation: number; ownerKey: string; artifactDigest: string; inputDigest: string;
}
type Proof = Scope & { receipt: DeliveryReceipt; delivery: { digest: string; ordinal: number };
  terminalAt: number; outcome: 'failed' | 'completed'; reason?: 'faulted' | 'model_error'; noExternalWrites: boolean };

export function validDelivery(proof: Proof) {
  const { activityId, receipt, delivery, terminalAt, outcome, reason } = proof;
  return Number.isSafeInteger(terminalAt) && terminalAt > 0 && terminalAt <= Date.now()
    && Number.isSafeInteger(delivery.ordinal) && delivery.ordinal > 0
    && Number.isSafeInteger(receipt.submissionId) && receipt.submissionId > 0
    && receipt.id.startsWith(`${activityId}.`) && /^[a-f0-9]{64}$/.test(receipt.id.slice(activityId.length + 1))
    && !!receipt.requestId && delivery.digest === createHash('sha256').update(receipt.requestId).digest('hex')
    && (outcome === 'failed' ? reason === 'model_error' || reason === 'faulted' : outcome === 'completed' && reason === undefined);
}

/** Submission numbers are local to an instance. Check a bijection between the
 * retired deliveries and the original assessments, independent of storage order. */
export function verifiedDeliveries(scope: Scope, count: number, proofs: Proof[],
  writes: { steps: ReadonlySet<string>; current: string; pending: boolean }) {
  const assessments = new Map<string, string>();
  const instances = new Set<string>();
  const ordered = new Map<number, Proof>();
  let attention = false;
  if (proofs.length !== count) throw new Error('Incomplete assessment coverage');
  for (const proof of proofs) {
    const { receipt, delivery } = proof;
    if (proof.generation !== scope.generation || proof.ownerKey !== scope.ownerKey || proof.activityId !== scope.activityId
      || proof.artifactDigest !== scope.artifactDigest || proof.inputDigest !== scope.inputDigest || !validDelivery(proof)
      || delivery.ordinal > count || ordered.has(delivery.ordinal) || assessments.has(delivery.digest)
      || instances.has(receipt.id)) throw new Error('Invalid assessment coverage');
    assessments.set(delivery.digest, receipt.id);
    instances.add(receipt.id);
    ordered.set(delivery.ordinal, proof);
    attention ||= proof.outcome === 'failed';
  }
  // Step N+1 consumes assessment N. Its writes are recorded immediately, but
  // the no-write flag closes atomically with the consumer's decision.
  let accounted = 0;
  for (const [ordinal, proof] of ordered) {
    const consumer = ordered.get(ordinal + 1)?.delivery.digest ?? writes.current;
    const wrote = writes.steps.has(consumer);
    if (wrote) accounted++;
    const pending = ordinal === count && writes.pending;
    if (wrote && proof.outcome !== 'completed' || proof.noExternalWrites !== (pending || !wrote)) {
      throw new Error('Contradictory assessment writes');
    }
  }
  if (accounted !== writes.steps.size) throw new Error('Unbound application write');
  return { assessments, attention };
}
