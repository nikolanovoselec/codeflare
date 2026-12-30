import { createHash } from 'node:crypto';
import { FlueApiError, init, type DispatchReceipt } from '@flue/runtime';
import { Operator } from './agents/operator';

export interface PreparedAssessment {
  id: string;
  requestId: string;
  initialData: unknown;
  message: string;
}
export type AssessmentReceipt = DispatchReceipt & Pick<PreparedAssessment, 'id' | 'requestId'>;

class AssessmentMismatch extends Error {}

/** A connection loss can hide an admission commit. A rejected request or a
 * contradictory binding is not evidence that waiting or retrying can repair. */
export function assessmentRefused(error: unknown): boolean {
  return error instanceof AssessmentMismatch || error instanceof FlueApiError
    && error.status >= 400 && error.status < 500 && error.status !== 408;
}

// A fresh request ID makes even identical assessments independent. Flue deduplicates
// by request ID alone; bind the destination to the original bytes before any I/O.
function address({ requestId, initialData, message }: Omit<PreparedAssessment, 'id'>) {
  const activityId = (initialData as { activityId?: unknown } | null)?.activityId;
  if (typeof activityId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(activityId)) throw new Error('Invalid assessment locator');
  // The trusted provider wakes with just the real object name. The prefix is a
  // locator, not authority: Activity must match the entire name to its live intent.
  return `${activityId}.${createHash('sha256').update(JSON.stringify([requestId, initialData, message])).digest('hex')}`;
}

/** REQ-OPERATOR-229. The trusted parent persists this record before dispatch. It never
 * accepts a prepared record, request ID or receipt from the application. */
export function prepareAssessment(initialData: unknown, message: string, requestId: string = crypto.randomUUID()): PreparedAssessment {
  const intent = { requestId, initialData, message };
  return { id: address(intent), ...intent };
}

export function verifyAssessmentIntent(prepared: PreparedAssessment) {
  if (!prepared.requestId || !prepared.message.trim() || prepared.id !== address(prepared)) {
    throw new AssessmentMismatch('Assessment intent mismatch');
  }
}

function instance(prepared: PreparedAssessment) {
  verifyAssessmentIntent(prepared);
  return init(Operator, { id: prepared.id });
}

export async function dispatchAssessment(prepared: PreparedAssessment, signal?: AbortSignal): Promise<AssessmentReceipt> {
  const { id, requestId, initialData, message } = prepared;
  const { submissionId } = await instance(prepared).dispatch({ requestId, initialData, message }, { signal });
  if (!Number.isSafeInteger(submissionId) || submissionId <= 0) throw new AssessmentMismatch('Invalid assessment receipt');
  return { id, requestId, submissionId };
}

async function admittedInstance(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (receipt.id !== prepared.id || receipt.requestId !== prepared.requestId
    || !Number.isSafeInteger(receipt.submissionId) || receipt.submissionId <= 0) {
    throw new AssessmentMismatch('Assessment receipt mismatch');
  }
  const client = instance(prepared);
  // One initial delivery, never a follow-up. Don't adopt an absent or recreated object.
  const page = await client.entries({ order: 'ascending', limit: 1 }, { signal });
  const first = page.items[0];
  const data = first?.data;
  if (first?.kind !== 'flue.message' || !data || typeof data !== 'object' || Array.isArray(data)
    || data.requestId !== receipt.requestId) throw new AssessmentMismatch('Assessment admission mismatch');
  return client;
}

export async function readAssessment(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  const client = await admittedInstance(prepared, receipt, signal);
  const reply = await client.read(receipt, { signal });
  if (reply.requestId !== receipt.requestId || reply.submissionId !== receipt.submissionId) {
    throw new AssessmentMismatch('Assessment settlement mismatch');
  }
  return reply;
}

/** Fence the grant first. Withdrawal/abort acknowledgements are not settlement. */
export async function abortAssessment(prepared: PreparedAssessment, receipt: AssessmentReceipt, signal?: AbortSignal) {
  const client = await admittedInstance(prepared, receipt, signal);
  const status = await client.abortSubmission(receipt, { signal });
  if (status === 'already_placed') await client.abort({ signal });
}
