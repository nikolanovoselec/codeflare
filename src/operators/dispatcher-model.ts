import { measuredStep, type StepObserver } from './dispatcher-diagnosis';
/** Activity-local Pi generation. No application request, session environment or global model registry. */
import { createProvider, getDeclaredTools, type Api, type AssistantMessageEvent,
  type AuthResult, type Model, type Provider, type TranscriptContext } from '@earendil-works/pi-ai';
import { dispatcherCapacities, type DispatcherCapacityPolicy } from './dispatcher-capacity-limits';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { hashDiagnostic } from './dispatcher-diagnostics-wire';
import { DEFAULT_ROUTE_CONTEXT_WINDOW } from '../lib/constants';
import { readBoundedResponse } from '../lib/bounded-stream';
import { requestAuth } from './native-pi-profile';
import { dispatcherNativeModel } from './dispatcher-sdk-storage';
import { discoverDispatcherOwnerProfile, type ConfiguredDispatcherInference } from './dispatcher-owner-inference';
import { dispatcherSdkCredentials, forwardDispatcherSdkHttp, type SdkInput } from './dispatcher-sdk-services';
import { nativePiAuthFailure, PiAuthRequiredError, type SafePiAuthFailure } from './pi-auth-failure';

export type ModelInput = SdkInput & { operationId: string; selection: ConfiguredDispatcherInference; signal: AbortSignal;
  observeStep?: StepObserver; onAuthFailure?: (failure: SafePiAuthFailure) => void };

/** A saved profile is not an entitlement. Reopen current policy, including for a cache hit. */
export async function currentModel(input: ModelInput) {
  return (await discoverDispatcherOwnerProfile(input, input.selection)).owner;
}

/** Validate the normalized transcript before acquiring a slot or opening any credentials. */
export function modelTranscript(context: TranscriptContext, policy: DispatcherCapacityPolicy, limit: number) {
  const { inferenceMessageLimit, inferenceToolLimit } = dispatcherCapacities(policy);
  if (!Array.isArray(context.messages) || !context.messages.length || context.messages.length > inferenceMessageLimit
    || getDeclaredTools(context.messages).length > inferenceToolLimit) throw new Error('Model transcript exceeds policy');
  const transcript = JSON.stringify(context.messages);
  if (new TextEncoder().encode(transcript).byteLength > limit) throw new Error('Model input exceeds policy');
  return transcript;
}

async function adapter(input: ModelInput, owner: Awaited<ReturnType<typeof currentModel>>): Promise<AuthResult & {
  provider: Provider; model: Model<Api>;
}> {
  const { selection } = input;
  if (selection.source === 'managed') {
    const model: Model<'openai-completions'> = { provider: selection.provider, id: selection.model, name: selection.model,
      api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', input: ['text'], reasoning: true,
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
      contextWindow: owner.routeContextWindows[selection.routeId] ?? DEFAULT_ROUTE_CONTEXT_WINDOW, maxTokens: 16384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
    const auth = { apiKey: 'codeflare-enterprise' };
    const provider = createProvider({ id: selection.provider, models: [model], api: openAICompletionsApi(),
      auth: { apiKey: { name: 'Gateway', resolve: async () => ({ auth }) } } });
    return { provider, model, auth, env: undefined };
  }
  const { provider, model } = dispatcherNativeModel(selection.provider, selection.model, selection.reasoningLevel);
  const credentials = requestAuth(await dispatcherSdkCredentials(input), provider, model);
  const headerAuth = model.api === 'openai-completions' && Object.entries(credentials.auth.headers ?? {})
    .some(([name, value]) => name.toLowerCase() === 'authorization' && !!value?.trim());
  if (!credentials.auth.apiKey && !headerAuth) throw new Error('Missing private model key');
  return { provider, model: credentials.auth.baseUrl ? { ...model, baseUrl: credentials.auth.baseUrl } : model, ...credentials };
}

/** Only the terminal Pi message is retained. Pi, not a local SSE parser, decides
 * whether the stream ended with a usable answer. A second transport call is denied. */
export async function* generateModel(input: ModelInput, context: TranscriptContext, limit: number,
  owner: Awaited<ReturnType<typeof currentModel>>, claimNative: () => Promise<boolean>,
  secrets: (string | undefined)[]): AsyncGenerator<AssistantMessageEvent> {
  const { selection, signal } = input;
  const { provider, model, auth, env } = await measuredStep(input.observeStep, 'credential-read', () => adapter(input, owner)).catch(error => {
    if (error instanceof PiAuthRequiredError) input.onAuthFailure?.(error.authFailure);
    throw error;
  });
  // The Activity's frame writer checks the exact outgoing bytes, including
  // credentials discovered later by the scoped transport.
  secrets.push(auth.apiKey, owner.authority.accessJwt ?? owner.authority.sessionJwt, ...Object.values(env ?? {}));
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value && /authorization|token|key|secret/i.test(name)) secrets.push(value, value.replace(/^Bearer\s+/i, ''));
  }
  // Snapshot bytes only as they cross Pi's existing fetch boundary. Never tee
  // the response, retain growing AssistantMessage partials or log raw deltas.
  const observe = (stage: string, supply: () => unknown) => {
    if (input.raw?.loggingEnabled === false) return;
    try { input.raw?.privateArchive?.(stage, supply()); } catch { /* Optional evidence. */ }
  };
  let requested = false;
  let accepted = false;
  const send: typeof fetch = async (target, init) => {
    if (requested) throw new Error('Duplicate model send');
    requested = true;
    const raw = new Request(target, init);
    const account = raw.headers.get('chatgpt-account-id');
    if (account) secrets.push(account);
    const transportSignal = AbortSignal.any([signal, raw.signal]);
    const bytes = await readBoundedResponse(new Response(raw.body), limit, 'Pi request', transportSignal);
    if (selection.source === 'pi-native') observe('model-request', () => ({ operationId: input.operationId, bytes }));
    const request = new Request(raw.url, { method: raw.method, headers: raw.headers, body: bytes, signal: transportSignal, redirect: 'manual' });
    await currentModel(input);
    transportSignal.throwIfAborted();
    const { response, transportCredentials } = await measuredStep(input.observeStep, 'network',
      () => forwardDispatcherSdkHttp({ ...input, signal: transportSignal, ownerScope: owner, request, claimNative }),
      ({ response }) => {
        const id = response.headers.get('x-request-id') ?? response.headers.get('cf-ray');
        return { status: response.status, ...(id ? { upstreamDigest: hashDiagnostic(id) } : {}) };
      });
    secrets.push(...transportCredentials);
    // Pi normalizes fetch failures into stream errors. Preserve only a recognized
    // authentication rejection before that conversion, never provider text.
    if (selection.source === 'pi-native' && (response.status === 401 || response.status === 403)) {
      const bytes = await readBoundedResponse(response, limit, 'Pi authentication response', transportSignal);
      let detail: unknown;
      try { detail = await measuredStep(input.observeStep, 'parse', () => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))); } catch { /* Not proof of a login failure. */ }
      const failure = nativePiAuthFailure(response.status, detail, selection.provider, selection.api);
      if (failure) {
        await currentModel(input);
        input.onAuthFailure?.(failure);
      }
      throw new Error('Native request refused');
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('Model request rejected');
    }
    accepted = true;
    let received = 0;
    return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (received > limit) throw new Error('Model response exceeds limit');
        observe('model-response-chunk', () => ({ operationId: input.operationId, offset: received - chunk.byteLength, chunk }));
        controller.enqueue(chunk);
      },
      flush() {
        observe('model-response-eof', () => ({ operationId: input.operationId, bytes: received }));
      },
    }), { signal: transportSignal }), { status: response.status, headers: response.headers });
  };
  const reasoning = selection.reasoningLevel;
  if (!('selection' in input.plan.receipt)) throw new Error('Missing model policy');
  const limits = dispatcherCapacities(input.plan.receipt.selection.operator.policy);
  const events = provider.streamSimple(model, context, {
    apiKey: auth.apiKey, headers: auth.headers, env, signal, fetch: send, transport: 'sse', maxRetries: 0, deferred: false, disableContinuation: true,
    maxTokens: Math.min(limits.inferenceDefaultTokens, limits.inferenceTokenLimit, model.maxTokens),
    ...(reasoning && reasoning !== 'off' ? { reasoning } : {}),
  });
  for await (const event of events) {
    signal.throwIfAborted();
    if (!accepted || event.type === 'error' || event.type === 'done' && event.reason === 'deferred') throw new Error('Model stream failed');
    yield event;
    if (event.type === 'done') return;
  }
  throw new Error('Incomplete model stream');
}
