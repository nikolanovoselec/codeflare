import { ApiError, apiErrorMessage } from '../api/fetch-helper';

export const capabilityTitle: Record<string, string> = { session: 'Session access', pi: 'Coding agent', storage: 'Scoped storage', inference: 'Inference', fetch: 'Mediated requests',
  'catalog-review': 'Catalog submission review' };
export const denied = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
export const isCloudflareChallenge = (error: unknown) =>
  error instanceof ApiError && error.status === 403 && error.code === 'CLOUDFLARE_CHALLENGE';

export function failure(error: unknown, mutation = false): string {
  if (isCloudflareChallenge(error)) {
    return 'Cloudflare blocked this request. Ask your administrator to review the security event before trying again.';
  }
  if (denied(error)) return 'Access denied. Sign in with an authorized account or ask your administrator for access.';
  if (mutation && error instanceof ApiError) {
    switch (error.code) {
      case 'PI_MODEL_REQUIRED': return 'Open a Pi session and choose a supported provider and model with /model. Check your reasoning level. Wait for sync, then refresh and activate again.';
      case 'PI_LOGIN_REQUIRED': return 'Open a Pi session and sign in to the selected provider with /login. Wait for sync, then refresh and activate again.';
      case 'DISPATCHER_DEFAULT_REQUIRED': return 'Ask your administrator to configure an eligible AI Gateway default. Then refresh and activate again.';
      case 'DISPATCHER_INFERENCE_DENIED': return 'Check your invocation permission, inference restrictions and support for the configured default before activating.';
      case 'DISPATCHER_SETUP_UNAVAILABLE': return 'Inference setup could not be verified. Refresh before activating again.';
      case 'DISPATCHER_GITHUB_REQUIRED': return 'Connect GitHub with write access to each configured repository. Signing in to Codeflare alone does not grant repository access.';
      case 'OPERATOR_CAPABILITY_LIMIT': return 'The release requires an action blocked by Capability Limits. Ask an administrator to review the permissions for this source.';
      case 'OPERATOR_ALREADY_INSTALLED': return 'This name or package is already installed. Check your copy in My Operators.';
      case 'OPERATOR_GITHUB_READ_REQUIRED': return 'Connect GitHub with read access to Contents and Actions before importing.';
      case 'OPERATOR_GITHUB_IMPORT_FAILED': return 'The newest release could not be verified. Check repository access, the compiler pin and the published build artifact.';
      case 'DISPATCHER_GITHUB_UNAVAILABLE': return 'Repository access could not be verified. Refresh before activating again.';
    }
  }
  if (error instanceof ApiError && error.status === 409) return 'This revision is stale. Refresh current state and review it before trying again.';
  if (mutation) return error instanceof ApiError && error.status === 400
    ? 'Invalid source, package or configuration. Check the fields and refresh before trying again.'
    : 'The operation was not confirmed. Refresh current state before retrying; do not assume it succeeded.';
  return apiErrorMessage(error, 'Operators could not be loaded. Retry when the service is available.');
}
