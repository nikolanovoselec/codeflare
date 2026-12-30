import type { OAuthCredential } from '@earendil-works/pi-ai';

/** Bundled from the pinned SDK at install. No transport exists outside this invocation. */
export function refresh(provider: string, credential: OAuthCredential, signal: AbortSignal,
  send: typeof fetch): Promise<OAuthCredential>;
