import { createHash } from 'node:crypto';
import { init, type DispatchReceipt } from '@flue/runtime';
import { Operator } from './agents/operator';

interface PreparedAssessment {
  id: string;
  requestId: string;
  initialData: unknown;
  message: string;
}
type AssessmentReceipt = DispatchReceipt & Pick<PreparedAssessment, 'id' | 'requestId'>;

// A fresh request ID makes even identical assessments independent. Flue deduplicates
// by request ID alone; bind the destination to the original bytes before any I/O.
function address({ requestId, initialData, message }: Omit<PreparedAssessment, 'id'>) {
  return createHash('sha256').update(JSON.stringify([requestId, initialData, message])).digest('hex');
}

/** REQ-OPERATOR-229. The trusted parent persists this record before dispatch. It never
 * accepts a prepared record, request ID or receipt from the application. */
export function prepareAssessment(initialData: unknown, message: string): PreparedAssessment {
  const intent = { requestId: crypto.randomUUID(), initialData, message };
  return { id: address(intent), ...intent };
}

function instance(prepared: PreparedAssessment) {
  if (!prepared.requestId || !prepared.message.trim() || prepared.id !== address(prepared)) {
    throw new Error('Assessment intent mismatch');
  }
  return init(Operator, { id: prepared.id });
}

export async function dispatchAssessment(prepared: PreparedAssessment, signal?: AbortSignal): Promise<AssessmentReceipt> {
  const { id, requestId, initialData, message } = prepared;
  const { submissionId } = await instance(prepared).dispatch({ requestId, initialData, message }, { signal });
  if (!Number.isSafeInteger(submissionId) || submissionId <= 0) throw new Error('Invalid assessment receipt');
  return { id, requestId, submissionId };
}

async function admittedInstance(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (receipt.id !== prepared.id || receipt.requestId !== prepared.requestId
    || !Number.isSafeInteger(receipt.submissionId) || receipt.submissionId <= 0) {
    throw new Error('Assessment receipt mismatch');
  }
  const client = instance(prepared);
  // One initial delivery, never a follow-up. Don't adopt an absent or recreated object.
  const page = await client.entries({ order: 'ascending', limit: 1 }, { signal });
  const first = page.items[0];
  const data = first?.data;
  if (first?.kind !== 'flue.message' || !data || typeof data !== 'object' || Array.isArray(data)
    || data.requestId !== receipt.requestId) throw new Error('Assessment admission mismatch');
  return client;
}

export async function readAssessment(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  const client = await admittedInstance(prepared, receipt, signal);
  const reply = await client.read(receipt, { signal });
  if (reply.requestId !== receipt.requestId || reply.submissionId !== receipt.submissionId) {
    throw new Error('Assessment settlement mismatch');
  }
  return reply;
}

/** Fence the grant first. Withdrawal/abort acknowledgements are not settlement. */
export async function abortAssessment(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  const client = await admittedInstance(prepared, receipt, signal);
  const status = await client.abortSubmission(receipt, { signal });
  if (status === 'already_placed') await client.abort({ signal });
}
