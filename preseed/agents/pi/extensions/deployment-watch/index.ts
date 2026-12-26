import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { deploymentWatch } from './watch.ts';

export default function register(pi: ExtensionAPI) {
  const start = deploymentWatch(pi);
  pi.registerTool({
    name: 'watch_deployment', label: 'Watch deployment',
    description: 'Watch one authorized standalone GitHub Actions deployment. Wake this session on completion or lost coverage. Not for PR checks.',
    parameters: Type.Object({ repository: Type.String({ description: 'owner/repo' }), run: Type.Integer({ minimum: 1 }),
      workflowId: Type.Integer({ minimum: 1, description: 'Expected workflow ID from the deployment workflow selected for dispatch' }),
      branch: Type.String(), head: Type.String({ description: 'Full Git commit SHA' }) }),
    async execute(_id, input, _signal, _update, ctx) {
      return { content: [{ type: 'text', text: start(input, ctx) }], details: input };
    },
  });
}
