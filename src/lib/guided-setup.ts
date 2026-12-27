import { getGuidedSetupKey } from './kv-keys';

type Account = { addedAt?: unknown; onboardingComplete?: unknown } | null;

// Keep the original recordless marker distinct. A late completion for a deleted
// account must not skip setup for a new account provisioned at the same email.
export function guidedSetupMarker(account: Account): string {
  if (account === null) return 'complete';
  return `account:${typeof account.addedAt === 'string' ? account.addedAt : ''}`;
}

export async function hasCompletedSetup(kv: KVNamespace, email: string, account: Account): Promise<boolean> {
  return account?.onboardingComplete === true
    || await kv.get(getGuidedSetupKey(email)) === guidedSetupMarker(account);
}
