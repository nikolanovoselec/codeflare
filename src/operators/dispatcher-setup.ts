/** Shared owner setup checks. Route adapters retain their own authorization and revision fences. */
import type { Env } from '../types';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import type { loadDispatcherRoutes } from '../lib/operator-identity';
import { AppError, ValidationError } from '../lib/error-types';
import { OperatorInferenceSelectionError, resolveDispatcherDefault } from './inference-selection';
import { DispatcherSdkSettingsUnconfiguredError, readDispatcherSdkFiles } from './dispatcher-sdk-storage';
import { dispatcherGithubSetup } from './operator-runtime-capability';
import { applicationWriteRepositories } from './application-configuration';
import { sourceRestriction } from './policy';
import type { ManagementExecutionSelection } from './registry';

export type ManualInference = {
  source: 'pi-native' | 'managed'; status: 'profile' | 'selected' | 'blocked' | 'unconfigured' | 'unavailable';
  reason?: 'invocation-denied' | 'installation-unavailable' | 'installation-disabled' | 'policy-denied';
  provider?: string; model?: string; routeId?: string; reasoningLevel?: string | null;
};
export async function inspectDispatcherDefault(input: {
  env: Env; bucket: string; human: VerifiedHumanAccessClaims; signal: AbortSignal;
  routes: Awaited<ReturnType<typeof loadDispatcherRoutes>>; current: () => Promise<boolean>;
  selection?: ManagementExecutionSelection; enabling: boolean;
}): Promise<ManualInference> {
  const { env, bucket, human, signal, routes, current, selection, enabling } = input;
  const source = routes.piDefaultSource ?? 'managed';
  try {
    const { managed } = resolveDispatcherDefault(routes, selection ? [selection.operator.policy, selection.installation.policy] : []);
    let value: ManualInference = { source, status: selection ? 'selected' : 'profile' };
    if (managed) {
      value = { ...value, provider: 'codeflare-gateway', model: managed.routeId, ...managed };
    } else {
      const files = await readDispatcherSdkFiles({ env, bucket,
        email: human.email.trim().toLowerCase(), deadline: Math.min(human.expiresAt * 1000, Date.now() + 15_000),
        signal, current, checkLogin: enabling });
      const { defaultProvider: provider, defaultModel: model } = files.settings;
      const reasoningLevel = files.reasoningOverride ?? null;
      value = { ...value, provider, model, reasoningLevel };
    }
    if (!await current()) return { source, status: 'unavailable' };
    if (selection && !enabling && !selection.installation.enabled) {
      return { ...value, status: 'blocked', reason: 'installation-disabled' };
    }
    return value;
  } catch (error) {
    if (error instanceof DispatcherSdkSettingsUnconfiguredError) {
      if (enabling && error.missing === 'login') throw new AppError('PI_LOGIN_REQUIRED', 409,
        'Open a Pi session and sign in to your selected provider with /login. Wait for sync, then activate again.');
      return { source, status: 'unconfigured' };
    }
    if (error instanceof OperatorInferenceSelectionError) return error.code === 'ROUTE_SELECTION_REQUIRED'
      ? { source, status: 'unconfigured' } : { source, status: 'blocked', reason: 'policy-denied' };
    return { source, status: 'unavailable' };
  }
}

export async function checkDispatcherSetup(input: {
  env: Env; bucket: string; signal: AbortSignal; selection: ManagementExecutionSelection;
  current: () => Promise<void>; inference: () => Promise<ManualInference>;
}) {
  const { selection, current } = input;
  const application = selection.manifestJson ? JSON.parse(selection.manifestJson).application
    : selection.release.applicationJson && JSON.parse(selection.release.applicationJson);
  const blocked = sourceRestriction(selection.sourceLimits, selection.release.requestedCapabilities, !!application?.githubWriteRepositoriesPath);
  if (blocked) throw new AppError('OPERATOR_CAPABILITY_LIMIT', 409, `Capability Limits do not allow ${blocked}.`);
  if (application?.githubWriteRepositoriesPath) {
    const { operator, installation, release } = selection;
    if (!operator.policy.capabilities.includes('fetch') || !installation.policy.capabilities.includes('fetch')
      || !release.requestedCapabilities.includes('fetch')) throw new AppError('NOT_FOUND', 404, 'Operator not found');
    const repositories = applicationWriteRepositories(application, JSON.parse(installation.configurationJson));
    if (!repositories.length) throw new ValidationError('Configure the GitHub repositories before activating.');
    await current();
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]);
    let connected: boolean;
    try { connected = await dispatcherGithubSetup(input.env, input.bucket, repositories, current, signal); }
    catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('DISPATCHER_GITHUB_UNAVAILABLE', 503, 'Repository access could not be verified.');
    }
    if (!connected) throw new AppError('DISPATCHER_GITHUB_REQUIRED', 409,
      'Connect GitHub with write access to each configured repository before activating.');
  }
  if (!selection.release.requestedCapabilities.includes('inference')) return;
  const result = await input.inference();
  if (result.status === 'selected') return;
  if (result.status === 'unconfigured') {
    if (result.source === 'pi-native') throw new AppError('PI_MODEL_REQUIRED', 409,
      'Open a Pi session and choose a supported provider, model and reasoning level with /model. Wait for sync, then activate again.');
    throw new AppError('DISPATCHER_DEFAULT_REQUIRED', 409, 'Ask your administrator to configure an eligible AI Gateway default.');
  }
  if (result.status === 'blocked') throw new AppError('DISPATCHER_INFERENCE_DENIED', 409,
    'Check invocation permission, source restrictions and support for your configured default.');
  throw new AppError('DISPATCHER_SETUP_UNAVAILABLE', 503, 'Inference setup could not be verified.');
}
