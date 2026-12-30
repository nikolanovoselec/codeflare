/** One logical Flue provider. The module registry contains no owner or transport state.
 * Activity runs the selected stock Pi adapter; only Pi events cross the private RPC. */
import { createAssistantMessageEventStream, createProvider, type Api, type AssistantMessage,
  type Model, type SimpleStreamOptions, type TranscriptContext } from '@earendil-works/pi-ai';
import { getDurableObjectIdentity } from '@flue/runtime/cloudflare';
import { env } from 'cloudflare:workers';
import { readModelEvents } from './dispatcher-model-stream';

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const model: Model<Api> = { id: 'owner', name: 'Owner default', provider: 'codeflare', api: 'codeflare',
  baseUrl: 'https://operator.internal', input: ['text'], reasoning: true, cost, contextWindow: 0, maxTokens: 0 };
interface Parent {
  getByName(activityId: string): { streamAssessmentModel(id: string, context: TranscriptContext): Promise<Response> };
}

function stream(_model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) {
  const output = createAssistantMessageEventStream();
  const run = async () => {
    options?.signal?.throwIfAborted();
    const id = getDurableObjectIdentity().name;
    const locator = id && /^([A-Za-z0-9_-]{1,128})\.[a-f0-9]{64}$/.exec(id);
    const parent = (env as unknown as { OPERATOR_ACTIVITY?: Parent }).OPERATOR_ACTIVITY;
    if (!parent || !id || !locator) throw new Error('Assessment owner unavailable');
    const response = parent.getByName(locator[1]).streamAssessmentModel(id, context);
    return readModelEvents(response, event => output.push(event), options?.signal);
  };
  void run().then(result => output.end(result), () => {
    const reason = options?.signal?.aborted ? 'aborted' : 'error';
    const error: AssistantMessage = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
      timestamp: Date.now(), stopReason: reason, errorMessage: 'Protected model generation unavailable',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { ...cost, total: 0 } } };
    output.push({ type: 'error', reason, error });
    output.end(error);
  });
  return output;
}

export const dispatcherProvider = createProvider({ id: model.provider, models: [model],
  auth: { apiKey: { name: 'Activity', resolve: async () => ({ auth: {} }) } }, api: { stream, streamSimple: stream } });
