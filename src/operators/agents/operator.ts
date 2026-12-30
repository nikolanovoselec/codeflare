'use agent';

import { useDataWriter, useInitialData, useModel, useTool, type AgentProps } from '@flue/runtime';
import * as v from 'valibot';
import { proposalValue } from '../dispatcher-result';
import { runAssessmentTool } from '../dispatcher-agent-services';

const digest = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));
const text = v.pipe(v.string(), v.nonEmpty());
const seed = v.strictObject({
  activityId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,128}$/)),
  generation: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  artifactDigest: digest, inputDigest: digest,
  model: text, instructions: text,
  tools: v.pipe(v.array(v.strictObject({
    name: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_-]+$/), v.check(name => name !== 'finish')),
    description: text, input: v.optional(v.literal('query')),
  })), v.check(tools => new Set(tools.map(tool => tool.name)).size === tools.length)),
});

/** REQ-OPERATOR-229. One render definition, never one shared conversation. */
export function Operator({ id }: AgentProps) {
  const { model, instructions, tools, ...binding } = useInitialData<v.InferOutput<typeof seed>>();
  // A retry or compaction can buy another model request without the parent.
  useModel(model, { compaction: false, retry: { enabled: false }, stream: { maxRetries: 0, deferred: false } });
  const assessment = useDataWriter('assessment');
  for (const read of tools) {
    useTool({
      name: read.name, description: read.description, input: read.input === 'query' ? v.strictObject({ query: text }) : v.strictObject({}), replay: 'safe',
      // Even replay goes through the parent. A memo hit must not outlive the grant,
      // and the latest data part for a tool cannot stand in for all its reads.
      async run({ data, context, taskId, toolCallId }) {
        return runAssessmentTool({ ...binding, assessmentId: id }, read.name, data, taskId, toolCallId, context.abortSignal);
      },
    });
  }
  useTool({
    name: 'finish', description: 'Submit the proposed result as JSON for application validation.',
    input: v.strictObject({ result: text }),
    run({ data }) {
      let value: unknown;
      try { value = JSON.parse(data.result, proposalValue); }
      catch { throw new Error('Invalid proposal JSON'); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a result object');
      assessment(value);
      return { output: [{ type: 'text', text: 'Submitted for validation' }], control: { terminate: true } };
    },
  });
  return instructions;
}
Operator.initialData = seed;
