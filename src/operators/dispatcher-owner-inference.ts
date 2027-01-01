import { measuredStep, type StepObserver } from './dispatcher-diagnosis';
/** Trusted profile resolution for the shared Flue runtime. */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { z } from 'zod';
import type { Env } from '../types';
import { emitRaw, type RawLogContext } from '../../host/src/operator-raw-logging';
import { getContainerId, getPersonalPiSession } from '../lib/container-helpers';
import { readBoundedStream } from '../lib/bounded-stream';
import { resolveBucketName } from '../lib/access';
import { loadDispatcherRoutes, operatorDeployment } from '../lib/operator-identity';
import { authorizeDispatcherPlan } from './operator-runtime-capability';
import { resolveDispatcherDefault } from './inference-selection';
import { dispatcherNativeModel, readDispatcherSdkFiles } from './dispatcher-sdk-storage';
import { hashDiagnostic } from './dispatcher-diagnostics-wire';
import type { OperatorRuntimePlan } from './activity';
import { selectReviewEnrollment } from './review-enrollment';
import { handleAgentLifecycle } from './agent-lifecycle';

const identity = z.string().min(1).max(512).refine(value => [...value].every(character =>
  character.charCodeAt(0) >= 0x20 && character.charCodeAt(0) !== 0x7f));
const profile = z.strictObject({ provider: identity, model: identity, api: identity,
  reasoningLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).nullable(),
  profileDigest: z.string().regex(/^[a-f0-9]{64}$/) });
export type ConfiguredDispatcherInference = z.infer<typeof profile> & (
  { source: 'pi-native' } | { source: 'managed'; routeId: string });
type Input = { generation: number; plan: OperatorRuntimePlan; env: Env; current(): Promise<boolean>; signal?: AbortSignal;
  raw?: RawLogContext; observeStep?: StepObserver };

/** Root authority/configuration scope only: never resolves models or opens a user Host. */
export async function dispatcherSdkOwnerContext(input: Input, selection?: ConfiguredDispatcherInference) {
  const { plan, env } = input;
  if (input.signal?.aborted || plan.authFailure || !await input.current() || !('selection' in plan.receipt)) throw new Error('Owner inference denied');
  const authorization = await authorizeDispatcherPlan(plan, env, 'inference');
  const { authority, inferencePolicies, routingGroups: groups } = authorization;
  const bucket = await resolveBucketName(env, authority.human.email);
  const routes = await loadDispatcherRoutes(env, groups);
  const { source, managed } = resolveDispatcherDefault(routes, inferencePolicies);
  if (selection && selection.source !== source) throw new Error('Owner inference source changed');
  if (managed && selection && (selection.source !== 'managed' || selection.routeId !== managed.routeId
    || selection.reasoningLevel !== managed.reasoningLevel)) throw new Error('Owner managed selection changed');
  // Neither live identity nor a delegation is renewed by a route lookup.
  const latest = await authorizeDispatcherPlan(plan, env, 'inference');
  if (latest.authority.human.subject !== authority.human.subject || latest.authority.human.issuer !== authority.human.issuer
    || latest.authority.human.email !== authority.human.email
    || JSON.stringify(latest.authority.human.groups) !== JSON.stringify(authority.human.groups)
    || JSON.stringify(latest.routingGroups) !== JSON.stringify(groups)) throw new Error('Owner groups changed');
  if (Date.now() >= plan.deadline || input.signal?.aborted || !await input.current()) throw new Error('Owner inference expired');
  return { bucket, email: authority.human.email.trim().toLowerCase(), authority, groups, source,
    managed, routeContextWindows: routes.routeContextWindows,
    deadline: plan.deadline };
}

/** No profile service, deployment credential, paid generation or running session.
 * An admitted selection must match the complete current identity, not just its hash. */
export async function discoverDispatcherOwnerProfile(input: Input, pinned = input.plan.configuredSelection) {
  const owner = await measuredStep(input.observeStep, 'policy-check', () => dispatcherSdkOwnerContext(input, pinned));
  const { source } = owner;
  let selected: Omit<z.infer<typeof profile>, 'profileDigest'>;
  if (source === 'managed') {
    if (!owner.managed) throw new Error('Missing managed inference');
    selected = profile.omit({ profileDigest: true }).parse({ provider: 'codeflare-gateway', model: owner.managed.routeId,
      api: 'openai-completions', reasoningLevel: owner.managed.reasoningLevel });
  } else {
    const saved = await readDispatcherSdkFiles({ bucket: owner.bucket, email: owner.email, deadline: owner.deadline,
      env: input.env, signal: input.signal, current: input.current, observeStep: input.observeStep }).catch(error => {
      emitRaw({ ...input.raw, activityId: input.plan.activityId, generation: input.generation,
        loggingEnabled: 'selection' in input.plan.receipt && input.plan.receipt.selection.operator.policy.loggingEnabled !== false },
      'sdk-service-failure', () => error);
      throw error;
    });
    const { defaultProvider: provider, defaultModel: model } = saved.settings;
    const reasoningLevel = saved.reasoningOverride ?? null;
    const { model: resolved } = dispatcherNativeModel(provider, model, reasoningLevel);
    selected = profile.omit({ profileDigest: true }).parse({ provider, model, api: resolved.api, reasoningLevel });
    const latest = await dispatcherSdkOwnerContext(input, pinned);
    if (latest.source !== source || latest.bucket !== owner.bucket || latest.email !== owner.email) throw new Error('SDK owner scope changed');
  }
  const profileDigest = hashDiagnostic(JSON.stringify({ source, ...selected }));
  const selection: ConfiguredDispatcherInference = { ...selected, profileDigest,
    ...(source === 'managed' ? { source, routeId: selected.model } : { source }) };
  if (pinned && (pinned.source !== source || pinned.provider !== selected.provider || pinned.model !== selected.model
    || pinned.api !== selected.api || pinned.reasoningLevel !== selected.reasoningLevel || pinned.profileDigest !== profileDigest)) {
    throw new Error('Model profile binding changed');
  }
  input.signal?.throwIfAborted();
  return { owner, selection };
}

/** The ordinary workspace transport never opens a Dispatcher model or a browser credential. */
export class OperatorOwnerInferenceAuthority extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method !== 'POST' || url.origin !== 'https://operator.internal' || url.search || url.hash) throw new Error('Denied');
      const props = z.strictObject({ bucket: identity, sessionId: identity, email: identity }).parse(this.ctx.props);
      if (url.pathname.startsWith('/v1/private/')) return handleAgentLifecycle(request, this.env, props, this.ctx);
      if (url.pathname !== '/v1/review/applicability' || operatorDeployment(this.env) === 'onboarding') throw new Error('Denied');
      const bytes = await readBoundedStream(request.body, 4096, 'Review enrollment', AbortSignal.timeout(5000));
      const input = z.strictObject({ repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/) })
        .parse(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)));
      const container = this.env.CONTAINER.getByName(getContainerId(props.bucket, props.sessionId));
      const before = await getPersonalPiSession(container, props, true);
      const selection = await selectReviewEnrollment(this.env, input.repository);
      const after = await getPersonalPiSession(container, props, true);
      if (before.generation !== after.generation) throw new Error('Session moved');
      return Response.json({ selection }, { headers: { 'cache-control': 'no-store' } });
    } catch { return Response.json({ error: 'Owner inference denied' }, { status: 403, headers: { 'cache-control': 'no-store' } }); }
  }
}
