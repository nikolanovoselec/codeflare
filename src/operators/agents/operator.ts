'use agent';

import { useDataWriter, useInitialData, useModel, useTool, type AgentProps } from '@flue/runtime';
import * as v from 'valibot';
import { runAssessmentTool } from '../dispatcher-agent-services';

const digest = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));
const text = v.pipe(v.string(), v.nonEmpty());
const seed = v.strictObject({
  activityId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,128}$/)),
  generation: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  artifactDigest: digest, inputDigest: digest,
  model: text, instructions: text,
  // The proof supports one declared, zero-argument read. No executable schema crosses the boundary.
  tools: v.pipe(v.array(v.strictObject({ name: v.literal('read_release'), description: text })), v.length(1)),
});

/** REQ-OPERATOR-229. One render definition, never one shared conversation. */
export function Operator({ id }: AgentProps) {
  const { model, instructions, tools: [read], ...binding } = useInitialData<v.InferOutput<typeof seed>>();
  // A retry or compaction can buy another model request without the parent.
  useModel(model, { compaction: false, retry: { enabled: false }, stream: { maxRetries: 0, deferred: false } });
  const evidence = useDataWriter(read.name);
  const assessment = useDataWriter('assessment');
  useTool({
    name: read.name, description: read.description, input: v.strictObject({}), replay: 'safe',
    async run({ data, context, taskId, memo }) {
      // A restart before memo commit reuses the parent journal key (object, task).
      const saved = await memo<Record<string, string>>('read', context);
      const output = saved ?? await memo('read', await runAssessmentTool(
        { ...binding, assessmentId: id }, read.name, data, taskId, context.abortSignal,
      ), context);
      context.abortSignal?.throwIfAborted();
      evidence(output);
      return JSON.stringify(output);
    },
  });
  useTool({
    name: 'finish', description: 'Submit the proposed result as JSON for application validation.',
    input: v.strictObject({ result: text }),
    run({ data }) {
      const value: unknown = JSON.parse(data.result);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a result object');
      assessment(value);
      return { output: [{ type: 'text', text: 'Submitted for validation' }], control: { terminate: true } };
    },
  });
  return instructions;
}
Operator.initialData = seed;
