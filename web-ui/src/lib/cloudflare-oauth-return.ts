export type CloudflareReturnOutcome = 'select-account' | 'error' | 'no-accounts' | 'invalid-scope';

export function parseCloudflareReturn(value: string | null): CloudflareReturnOutcome | undefined {
  if (value === 'select-account' || value === 'error' || value === 'no-accounts' || value === 'invalid-scope') return value;
}

export function cloudflareRetryMessage(outcome: CloudflareReturnOutcome | undefined): string | undefined {
  if (outcome === 'no-accounts') {
    return 'No Cloudflare accounts were authorized. Choose a Cloudflare account you can access and try again.';
  }
  if (outcome === 'invalid-scope') {
    return 'Cloudflare rejected a requested permission. Ask your admin to check the OAuth client’s allowed scopes and the custom scope list in Administration.';
  }
  if (outcome === 'error') return 'Cloudflare authorization could not be completed. Try again.';
}
