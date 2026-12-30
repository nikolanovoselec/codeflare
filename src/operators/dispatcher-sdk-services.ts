import { RpcTarget } from 'cloudflare:workers';
/** Trusted Pi credential and HTTP services. No installation-facing configuration or permit wire.
 * This module never resolves a model, refreshes OAuth, or parses vendor completions.
 */
import type { Env } from '../types';
import type { container } from '../container';
import type { OperatorRuntimePlan } from './activity';
import { dispatcherSdkOwnerContext, type ConfiguredDispatcherInference } from './dispatcher-owner-inference';
import { DispatcherSdkStorageError } from './dispatcher-sdk-storage';
import { inferenceDiagnosticWire, type InferenceDiagnosticContext, type InferencePrivateArchiveSink } from '../lib/inference-diagnostics';
import { getAigConfig } from '../lib/aig-config';
import { isDisallowedEgressHost } from '../lib/controller-egress';
import { authorizeDispatcherPlan, type createDispatcherOperation } from './operator-runtime-capability';
import { DispatcherRefusal } from './dispatcher-refusal';
import { sdkServiceFailureSchema, type SdkServiceFailure } from './dispatcher-diagnostics-wire';
import { emitRaw } from '../../host/src/operator-raw-logging';
import { PiAuthRequiredError, safePiAuthFailure } from './pi-auth-failure';
import { personalTransportStrict, type PersonalPiProps } from '../lib/personal-pi-forwarding';
import { inspectNativeRequest } from './dispatcher-native';
import { awaitModelResponse } from './dispatcher-model-stream';
import { inferenceRequestBytes } from './dispatcher-inference-limits';
import { isPersonalPiDestination } from '../lib/personal-pi-destinations';

export interface SdkInput {
  generation: number;
  plan: OperatorRuntimePlan;
  env: Env;
  current(): Promise<boolean>;
  signal?: AbortSignal;
  observeFailure?: (failure: SdkServiceFailure) => void;
  raw?: InferenceDiagnosticContext;
  archive?: () => Promise<InferencePrivateArchiveSink | undefined>;
  exports?: Parameters<typeof createDispatcherOperation>[0]['exports'] & {
    EgressController?: (input: { props: { strict: boolean; operatorDispatcherNative?: PersonalPiProps['operatorDispatcherNative'] } }) => Fetcher;
  };
}
type Owner = Awaited<ReturnType<typeof dispatcherSdkOwnerContext>>;
async function sameOwner(input: SdkInput, original: Owner) {
  const current = await dispatcherSdkOwnerContext(input, input.plan.configuredSelection);
  if (current.bucket !== original.bucket || current.email !== original.email || current.source !== original.source) {
    throw new Error('SDK owner scope changed');
  }
  return current;
}
/** Own data fields only: RPC causes may be plain objects or inaccessible errors. */
function sdkServiceFailure(error: unknown): SdkServiceFailure | undefined {
  const own = (value: unknown, key: string): unknown => {
    if (!value || typeof value !== 'object') return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  };
  try {
    const cause = own(error, 'cause');
    const parsed = sdkServiceFailureSchema.safeParse({
      sdkCode: own(cause, 'sdkCode'), sdkStage: own(cause, 'sdkStage'),
      httpStatus: own(cause, 'httpStatus'), oauthError: own(cause, 'oauthError'),
      exceptionCategory: own(cause, 'exceptionCategory'), requestAborted: own(cause, 'requestAborted'),
      wrapperStatus: own(error, 'status'),
    });
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
}
function failure(input: SdkInput, error: unknown): never {
  // Observers are synchronous and optional. Their failures cannot replace the SDK result.
  try {
    if (input.observeFailure) {
      const classification = sdkServiceFailure(error);
      if (classification) input.observeFailure(classification);
    }
  } catch { /* Diagnostics never settle SDK work. */ }
  emitRaw(input.raw ?? { activityId: input.plan.activityId, generation: input.generation,
    loggingEnabled: 'selection' in input.plan.receipt && input.plan.receipt.selection.operator.policy.loggingEnabled !== false },
  'sdk-service-failure', () => error);
  let conflict = false;
  try {
    const status = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'status') : undefined;
    conflict = !!status && 'value' in status && status.value === 409;
  } catch { /* Preserve uninspectable original errors, never execute a status getter. */ }
  if (conflict) throw new DispatcherRefusal('operation-conflict');
  throw error;
}

/** Revoked when the request returns, even if SDK refresh ignores caller abort. */
class SdkRequestAuthority extends RpcTarget {
  #open = true;
  constructor(private readonly check: () => Promise<void>) { super(); }
  close(): void { this.#open = false; }
  async current(): Promise<boolean> {
    if (!this.#open) return false;
    try { await this.check(); return this.#open; } catch { return false; }
  }
}

export async function dispatcherSdkCredentials(input: SdkInput) {
  try {
    const selection = input.plan.configuredSelection;
    if (selection?.source !== 'pi-native') throw new Error('Native credentials denied');
    const owner = await dispatcherSdkOwnerContext(input, selection);
    const scope = { bucket: owner.bucket, email: owner.email, activityId: input.plan.activityId,
      generation: input.generation, deadline: owner.deadline, provider: selection.provider, model: selection.model,
      reasoningLevel: selection.reasoningLevel };
    const metadata = input.env.CONTAINER.get(input.env.CONTAINER.idFromName(`bucket-owner:${owner.bucket}`)) as unknown as
      Pick<container, 'dispatcherSdkCredentials'>;
    const authority = new SdkRequestAuthority(async () => { await sameOwner(input, owner); });
    let result;
    try { result = await metadata.dispatcherSdkCredentials(scope, authority); }
    finally { authority.close(); }
    if (!result.ok) {
      const failure = safePiAuthFailure(result.authFailure);
      if (failure && failure.provider === selection.provider) throw new PiAuthRequiredError(failure.provider, failure.reason);
      const error = new DispatcherSdkStorageError(result.status, result.message,
        Object.hasOwn(result, 'cause') ? { cause: result.cause } : undefined);
      if (result.stack) error.stack = result.stack;
      throw error;
    }
    await sameOwner(input, owner);
    return result.value;
  } catch (error) { return failure(input, error); }
}

export async function forwardDispatcherSdkHttp(input: SdkInput & {
  selection: ConfiguredDispatcherInference;
  ownerScope: Pick<Owner, 'bucket' | 'email'>;
  request: Request;
  operationId: string;
  claimNative?: () => Promise<boolean>;
}): Promise<{ response: Response; transportCredentials: string[] }> {
  const owner = await dispatcherSdkOwnerContext(input, input.selection);
  if (owner.bucket !== input.ownerScope.bucket || owner.email !== input.ownerScope.email) throw new Error('SDK HTTP owner changed');
  const url = new URL(input.request.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || isDisallowedEgressHost(url.hostname) || url.hostname === 'operator.internal'
    || url.hostname.endsWith('.internal') || url.hostname.endsWith('.local')) throw new Error('SDK HTTP target denied');
  const headers = new Headers(input.request.headers);
  // Pi's HTTP client can compute a length for its own JSON. Never forward a supplied framing header.
  headers.delete('content-length');
  for (const name of headers.keys()) {
    if (/^(?:host|connection|transfer-encoding|upgrade|proxy-.*|cf-access-.*|x-codeflare-.*)$/i.test(name)) {
      throw new Error('SDK HTTP header denied');
    }
  }
  const signal = AbortSignal.any([...(input.signal ? [input.signal] : []),
    AbortSignal.timeout(Math.max(1, input.plan.deadline - Date.now()))]);
  const request = new Request(input.request, { headers, redirect: 'manual', signal });
  await sameOwner(input, owner);
  let response: Response;
  const transportCredentials: string[] = [];
  const dispatcher = { activityId: input.plan.activityId, generation: input.generation, operationId: input.operationId,
    profileDigest: input.selection.profileDigest };
  if (input.selection.source === 'managed') {
    if (url.href !== 'https://api.openai.com/v1/chat/completions' || request.method !== 'POST') throw new Error('Managed SDK HTTP target denied');
    const { authority, inferencePolicies } = await authorizeDispatcherPlan(input.plan, input.env, 'inference');
    if (!inferencePolicies[0]) throw new Error('SDK policy unavailable');
    const policy = { ...inferencePolicies[0],
      inference: { routeIds: [input.selection.routeId], defaultRouteId: input.selection.routeId,
        reasoningLevels: input.selection.reasoningLevel === null ? [] : [input.selection.reasoningLevel],
        defaultReasoningLevel: input.selection.reasoningLevel, inheritUserDefaults: false } };
    const trusted = { routeId: input.selection.routeId, reasoningLevel: input.selection.reasoningLevel };
    const aig = await getAigConfig(input.env);
    // Match this transport's actual token, including its existing env fallback.
    // Retain it only in the Root-local result, never SDK configuration or receipts.
    const token = aig.token ?? input.env.AIG_TOKEN;
    if (token) transportCredentials.push(token);
    if (!input.exports?.LlmInterceptor) throw new Error('SDK Gateway transport unavailable');
    let diagnosticContext: ReturnType<typeof inferenceDiagnosticWire>;
    try { diagnosticContext = inferenceDiagnosticWire(input.raw, input.raw?.loggingEnabled === false ? undefined : await input.archive?.()); }
    catch {
      // Do not export the callback or fall back to unprotected logging. The
      // Activity records the unavailable boundary; authentication is unchanged.
      try { input.raw?.privateArchive?.('interceptor-archive-unavailable', { operationId: input.operationId }); }
      catch { /* Optional evidence cannot replace the original transport. */ }
      diagnosticContext = input.raw && { activityId: input.raw.activityId, generation: input.generation, loggingEnabled: false };
    }
    const transport = input.exports.LlmInterceptor({ props: { user: authority.human.email, groups: owner.groups,
      sessionId: input.plan.activityId, gatewayUrl: aig.gatewayUrl, gatewayId: aig.gatewayId, token,
      operatorInference: { activityId: input.plan.activityId, operatorId: input.plan.executionContext.operatorId, policy, trusted, dispatcher, diagnosticContext } } });
    await sameOwner(input, owner);
    signal.throwIfAborted();
    response = await awaitModelResponse(transport.fetch(request), signal);
  } else {
    if (!('selection' in input.plan.receipt) || !isPersonalPiDestination(url, input.env)
      || !await inspectNativeRequest(request, input.selection,
        inferenceRequestBytes(input.plan.receipt.selection.operator.policy), signal)) throw new Error('Native destination denied');
    // Unlike container-start discovery, execution cannot interpret an unavailable
    // policy as permission for direct credential-bearing I/O. Failed reads throw.
    const strict = await personalTransportStrict(input.env);
    await sameOwner(input, owner);
    signal.throwIfAborted();
    if (strict) {
      if (!input.env.EGRESS || !input.exports?.EgressController) throw new Error('SDK strict transport unavailable');
      const transport = input.exports.EgressController({ props: { strict: true, operatorDispatcherNative: dispatcher } });
      response = await awaitModelResponse(transport.fetch(request), signal);
    } else {
      if (!await input.claimNative?.() || await personalTransportStrict(input.env)) throw new Error('Native send denied');
      signal.throwIfAborted();
      response = await awaitModelResponse(fetch(request), signal);
    }
  }
  try {
    await sameOwner(input, owner);
    signal.throwIfAborted();
    if (response.redirected || response.status >= 300 && response.status < 400) throw new Error('SDK redirect denied');
  }
  catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
  return { response, transportCredentials };
}
