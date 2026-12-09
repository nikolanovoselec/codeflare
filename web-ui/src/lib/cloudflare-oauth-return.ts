const failureMessages = {
  'account-not-allowed': 'None of your authorized Cloudflare accounts are approved for this deployment. Try an approved account or ask your admin to check Allowed account IDs in Administration.',
  'no-accounts': 'No Cloudflare accounts were authorized. Choose a Cloudflare account you can access and try again.',
  'invalid-scope': 'Cloudflare rejected a requested permission. Ask your admin to check the OAuth client’s allowed scopes and the custom scope list in Administration.',
  denied: 'Cloudflare didn’t grant access. If you didn’t cancel, check your access in Cloudflare and try again.',
  expired: 'The Cloudflare authorization request expired or is no longer valid. Start a new connection and try again.',
  unavailable: 'Cloudflare Connect is unavailable. Ask your admin to check the integration configuration.',
  'provider-unavailable': 'Cloudflare is temporarily unavailable. Try again later.',
  error: 'Cloudflare authorization could not be completed. Try again.',
} as const;

type CloudflareFailure = keyof typeof failureMessages;
export type CloudflareReturnOutcome = 'select-account' | CloudflareFailure;

function isCloudflareFailure(value: string): value is CloudflareFailure {
  return Object.prototype.hasOwnProperty.call(failureMessages, value);
}

export function parseCloudflareReturn(value: string | null): CloudflareReturnOutcome | undefined {
  if (value !== null && (value === 'select-account' || isCloudflareFailure(value))) return value;
}

export function cloudflareRetryMessage(outcome: CloudflareReturnOutcome | undefined): string | undefined {
  if (outcome && outcome !== 'select-account') return failureMessages[outcome];
}
