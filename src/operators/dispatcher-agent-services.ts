import { getDurableObjectIdentity } from '@flue/runtime/cloudflare';
import { env } from 'cloudflare:workers';

export interface AssessmentBinding {
  activityId: string;
  assessmentId: string;
  generation: number;
  artifactDigest: string;
  inputDigest: string;
}

/** Private parent port. The build proof uses a synthetic Activity recipient; no installed
 * Dispatcher is admitted through this port until the application-only path is enabled. */
interface AssessmentParent {
  getByName(activityId: string): {
    readAssessmentTool(binding: AssessmentBinding, name: string, args: Record<string, never>, taskId: number, toolCallId: string): Promise<string>;
  };
}

export async function runAssessmentTool(binding: AssessmentBinding, name: string, args: Record<string, never>,
  taskId: number, toolCallId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (getDurableObjectIdentity().name !== binding.assessmentId) throw new Error('Assessment identity mismatch');
  const parent = (env as unknown as { OPERATOR_ACTIVITY?: AssessmentParent }).OPERATOR_ACTIVITY;
  if (!parent) throw new Error('Assessment parent unavailable');
  // Return only the parent-validated JSON text. A primitive cannot carry an RPC
  // lifetime (Symbol.dispose), a live stub, or an accidental second evidence store.
  let output: string;
  try { output = await parent.getByName(binding.activityId).readAssessmentTool(binding, name, args, taskId, toolCallId); }
  catch { throw new Error('Assessment read unavailable'); }
  signal?.throwIfAborted();
  if (typeof output !== 'string') throw new Error('Invalid assessment tool response');
  return output;
}
