import { getDurableObjectIdentity } from '@flue/runtime/cloudflare';
import { env } from 'cloudflare:workers';

interface AssessmentBinding {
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
    readAssessmentTool(binding: AssessmentBinding, name: string, args: Record<string, never>, taskId: number): Promise<Record<string, string>>;
  };
}

export async function runAssessmentTool(binding: AssessmentBinding, name: string, args: Record<string, never>,
  taskId: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (getDurableObjectIdentity().name !== binding.assessmentId) throw new Error('Assessment identity mismatch');
  const parent = (env as unknown as { OPERATOR_ACTIVITY?: AssessmentParent }).OPERATOR_ACTIVITY;
  if (!parent) throw new Error('Assessment parent unavailable');
  return parent.getByName(binding.activityId).readAssessmentTool(binding, name, args, taskId);
}
