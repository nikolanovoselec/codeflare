/**
 * Cloudflare OAuth token store + provider ("Connect to Cloudflare").
 *
 * Persists owner Cloudflare credentials independently of GitHub. OAuth access
 * tokens remain Worker-held, with placeholders used for container credentials.
 *
 * Cloudflare's OAuth Applications feature (3-legged authorization_code, with
 * refresh_token via `offline_access`) lets a user authorize their OWN Cloudflare
 * account; the resulting token deploys to that user's account. The admin
 * registers ONE OAuth client per deployment in the Setup wizard (id plain,
 * secret encrypted in KV); this module reads it via getCloudflareProvider.
 *
 * The configured client supports user connections in every deployment mode;
 * Enterprise admin Browser Run credentials remain separate from owner grants.
 */
import { readCloudflareOAuthAccountAllowlist } from './cloudflare-oauth-account-policy';
import { z } from 'zod';
import type { DeployKeys, Env } from '../types';
import { SETUP_KEYS } from './kv-keys';
import { getAndDecrypt, getOrImportKey } from './kv-crypto';
import { beginCloudflareCredentialWrite, CloudflareCredentialWriteRefused, cloudflareCredentialOwner, readCloudflareCredential, readCloudflareDeployKeys, writeCloudflareDeployKeys, type CloudflareDeployKeys } from './deploy-credentials';
import { CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER } from './constants';
import { isEnterpriseMode } from './subscription';
import { createLogger } from './logger';

const logger = createLogger('cloudflare-token');

/** Refresh an OAuth token this many ms before its hard expiry. */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** Cloudflare OAuth endpoints (verified live via the OIDC discovery doc). */
const OAUTH_AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth';
const OAUTH_TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token';
const OAUTH_REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke';
const ACCOUNTS_URL = 'https://api.cloudflare.com/client/v4/accounts';

export type CloudflareTokenSource = 'oauth' | 'pat';

/** A resolved Cloudflare connection, persisted across the cloudflare fields of DeployKeys. */
export interface CloudflareConnection {
  accessToken: string;
  source: CloudflareTokenSource;
  refreshToken?: string;
  /** Epoch ms when accessToken expires (OAuth tokens with expires_in). */
  expiresAt?: number;
  /** Selected Cloudflare account id; set once resolved (single account or user choice). */
  accountId?: string;
}

/** An account the connected token can act on. */
export interface CloudflareAccount {
  id: string;
  name: string;
}

/** Stable callback path for the Connect-Cloudflare flow (registered on the OAuth client). */
export const CONNECT_CALLBACK_PATH = '/auth/cloudflare/connect/callback';

// --- storage ---------------------------------------------------------------

function readConnection(dk: DeployKeys | null): CloudflareConnection | null {
  if (!dk?.cloudflareApiToken) return null;
  return {
    accessToken: dk.cloudflareApiToken,
    source: (dk.cloudflareTokenSource ?? 'pat') as CloudflareTokenSource,
    refreshToken: dk.cloudflareRefreshToken ?? undefined,
    expiresAt: dk.cloudflareTokenExpiresAt ?? undefined,
    accountId: dk.cloudflareAccountId ?? undefined,
  };
}

/**
 * Save the Cloudflare grant without writing GitHub. On a new grant, only
 * select an account proven accessible by it.
 */
export async function storeCloudflareConnection(
  env: Env,
  bucketName: string,
  conn: CloudflareConnection,
  accessibleAccounts?: readonly CloudflareAccount[],
  expectedEpoch?: string,
  expectedRevision?: string | null,
): Promise<string | undefined> {
  const existing = (await readCloudflareDeployKeys(env, bucketName)) ?? {};
  const previousAccountId = existing.cloudflareAccountId ?? undefined;
  let accountId = conn.accountId ?? previousAccountId;
  if (accessibleAccounts) {
    accountId = accessibleAccounts.length === 1
      ? accessibleAccounts[0].id
      : accessibleAccounts.find(account => account.id === previousAccountId)?.id;
  }
  const updated: DeployKeys = {
    cloudflareApiToken: conn.accessToken,
    cloudflareTokenSource: conn.source,
    cloudflareRefreshToken: conn.refreshToken ?? null,
    cloudflareTokenExpiresAt: conn.expiresAt ?? null,
    cloudflareAccountId: accountId ?? null,
  };
  await writeCloudflareDeployKeys(env, bucketName, updated, expectedEpoch, expectedRevision);
  return accountId;
}

/** Clear Cloudflare without touching the current GitHub grant. */
export async function clearCloudflareConnection(env: Env, bucketName: string): Promise<void> {
  await writeCloudflareDeployKeys(env, bucketName, {});
}

/** Non-secret connection status for the panel/settings. */
export async function getCloudflareConnectionStatus(
  env: Env,
  bucketName: string,
): Promise<{ connected: boolean; accountId?: string; source?: CloudflareTokenSource }> {
  let { keys, awaitingVisibility, pending } = await readCloudflareCredential(env, bucketName);
  if (pending) {
    if (!await cloudflareCredentialOwner(env, bucketName).settleOwnedCloudflareDeployKeys(bucketName)) {
      throw new CloudflareCredentialWriteRefused();
    }
    ({ keys, awaitingVisibility, pending } = await readCloudflareCredential(env, bucketName));
  }
  if (pending || awaitingVisibility) throw new CloudflareCredentialWriteRefused();
  const conn = readConnection(keys);
  if (!conn) return { connected: false };
  const policy = conn.source === 'oauth' ? await readCloudflareOAuthAccountAllowlist(env.USAGE_DB) : null;
  const accountId = conn.accountId && (!policy || policy.has(conn.accountId)) ? conn.accountId : undefined;
  return { connected: true, accountId, source: conn.source };
}

// --- accounts --------------------------------------------------------------

const accountsPageSchema = z.object({
  success: z.literal(true),
  result: z.array(z.object({ id: z.string().min(1), name: z.string() })),
  result_info: z.object({
    page: z.number().int().positive().optional(),
    count: z.number().int().nonnegative().optional(),
    per_page: z.number().int().positive().optional(),
    total_count: z.number().int().nonnegative().optional(),
  }).optional(),
});

/** List accounts without ever returning a partial paged result. */
export async function fetchCloudflareAccounts(accessToken: string, fetcher: typeof fetch = fetch): Promise<CloudflareAccount[]> {
  const accounts = new Map<string, CloudflareAccount>();
  let total: number | undefined;
  let pageSize: number | undefined;
  const signal = AbortSignal.timeout(8000);
  for (let page = 1; page <= 100; page++) {
    const res = await fetcher(page === 1 ? ACCOUNTS_URL : `${ACCOUNTS_URL}?page=${page}`, {
      headers: { Authorization: `Bearer ${accessToken}` }, signal,
    });
    if (!res.ok) throw new Error(`Cloudflare accounts endpoint returned ${res.status}`);
    const parsed = accountsPageSchema.safeParse(await res.json());
    if (!parsed.success) throw new Error('Cloudflare accounts API returned an invalid result');
    const { result, result_info: info } = parsed.data;
    if ((page > 1 && !info)
      || (info?.page !== undefined && info.page !== page)
      || (info?.count !== undefined && info.count !== result.length)
      || (info?.total_count !== undefined && total !== undefined && total !== info.total_count)
      || (info?.per_page !== undefined && pageSize !== undefined && pageSize !== info.per_page)) break;
    total ??= info?.total_count;
    pageSize ??= info?.per_page;
    if (info && total === undefined && pageSize === undefined) break;
    if (pageSize !== undefined) {
      if (result.length > pageSize || accounts.size !== (page - 1) * pageSize) break;
      if (total !== undefined && result.length !== Math.min(pageSize, total - accounts.size)) break;
    }
    for (const account of result) {
      if (accounts.has(account.id)) throw new Error('Cloudflare accounts API repeated an account');
      accounts.set(account.id, account);
    }
    if (total !== undefined) {
      if (accounts.size === total) return [...accounts.values()];
      if (accounts.size > total || result.length === 0) break;
    } else if (!info || (pageSize !== undefined && result.length < pageSize)) {
      return [...accounts.values()];
    }
  }
  throw new Error('Cloudflare accounts API returned an incomplete list');
}

// --- provider --------------------------------------------------------------

export interface CloudflareOAuthProviderInterface {
  readonly source: 'oauth';
  authorizeUrl(params: { state: string; redirectUri: string; scope: string }): string;
  exchangeCode(code: string, redirectUri: string): Promise<CloudflareConnection>;
  refresh(refreshToken: string): Promise<CloudflareConnection>;
  revoke(accessToken: string): Promise<void>;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number; // seconds
  token_type?: string;
  scope?: string;
  error?: string;
}

const TOKEN_ERROR_CODES = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client',
  'unsupported_grant_type', 'invalid_scope', 'server_error', 'temporarily_unavailable',
]);

export class CloudflareTokenEndpointError extends Error {
  readonly providerCode: string;
  constructor(readonly providerStatus: number, error: unknown) {
    const code = typeof error === 'string' && TOKEN_ERROR_CODES.has(error) ? error : 'unexpected_response';
    const hint = code === 'invalid_client' ? '; verify the registered client and client_secret_post authentication' : '';
    super(`Cloudflare token endpoint error: ${code} (HTTP ${providerStatus})${hint}`);
    this.providerCode = code;
  }
}

/** Standard OAuth2 token-endpoint POST (client_secret_post, form-encoded). */
async function postToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(10000),
  });
  // Keep the standard OAuth category on non-2xx; provider descriptions can echo secrets.
  let data: TokenResponse = {};
  try {
    data = (await res.json()) as TokenResponse;
  } catch {
    // Non-JSON body (unexpected) — fall back to the status code in the throw below.
  }
  if (!res.ok || data.error || !data.access_token) {
    throw new CloudflareTokenEndpointError(res.status, data.error);
  }
  return data;
}

class CloudflareOAuthProvider implements CloudflareOAuthProviderInterface {
  readonly source = 'oauth' as const;
  constructor(private clientId: string, private clientSecret: string) {}

  authorizeUrl({ state, redirectUri, scope }: { state: string; redirectUri: string; scope: string }): string {
    const p = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: redirectUri,
      state,
      scope,
    });
    return `${OAUTH_AUTHORIZE_URL}?${p.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<CloudflareConnection> {
    const t = await postToken({
      grant_type: 'authorization_code',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    return {
      accessToken: t.access_token!,
      source: 'oauth',
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
    };
  }

  async refresh(refreshToken: string): Promise<CloudflareConnection> {
    const t = await postToken({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: refreshToken,
    });
    return {
      accessToken: t.access_token!,
      source: 'oauth',
      // Cloudflare may rotate the refresh token; keep the prior one if it doesn't.
      refreshToken: t.refresh_token ?? refreshToken,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
    };
  }

  async revoke(accessToken: string): Promise<void> {
    try {
      const response = await fetch(OAUTH_REVOKE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: accessToken,
          client_id: this.clientId,
          client_secret: this.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`Cloudflare token revocation failed with HTTP ${response.status}`);
    } catch (err) {
      logger.warn('Cloudflare token revoke failed', { err: String(err) });
      throw err;
    }
  }
}

/** Shape of an encrypted Cloudflare client-secret blob at rest. */
interface StoredCloudflareSecret {
  secret: string;
}

/**
 * Resolve the admin-configured Cloudflare OAuth client from Setup→KV. The client
 * id is plain, the secret encrypted. Fails closed (null) when id/secret are not
 * both present or the stored secret cannot be read. The same registration is
 * used in every deployment mode.
 */
export async function getCloudflareProvider(env: Env): Promise<CloudflareOAuthProviderInterface | null> {
  const clientId = (await env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID))?.trim();
  if (!clientId) return null;
  const cryptoKey = await getOrImportKey(env);
  const stored = await getAndDecrypt<StoredCloudflareSecret>(
    env.KV,
    SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET,
    cryptoKey,
  );
  const clientSecret = stored?.secret?.trim();
  if (!clientSecret) return null;
  return new CloudflareOAuthProvider(clientId, clientSecret);
}

/**
 * Secret used to HMAC-sign the Connect-flow OAuth state (CSRF). Reuses the same
 * secret selection as the GitHub connect flow.
 */
export { connectStateSecret } from './github-token';

// --- orchestration ---------------------------------------------------------

/**
 * Return a currently-valid Cloudflare access token for the user, refreshing an
 * OAuth token at/near expiry. Returns null when not connected or when an expired
 * token cannot be refreshed — fail closed: never returns a stale token.
 */
export async function getValidCloudflareToken(env: Env, bucketName: string): Promise<string | null> {
  const credential = await getValidCloudflareCredential(env, bucketName);
  return credential && credential !== 'denied' ? credential.token : null;
}

/** Resolve source and token from the same credential revision, including refresh. */
export async function getValidCloudflareCredential(env: Env, bucketName: string,
  permits?: (source: CloudflareTokenSource) => Promise<boolean>,
): Promise<{ source: CloudflareTokenSource; token: string } | 'denied' | null> {
  const { keys, revision } = await readCloudflareCredential(env, bucketName);
  const conn = readConnection(keys);
  if (!conn) return null;
  if (permits && !await permits(conn.source)) return 'denied';
  if (!needsCloudflareRefresh(conn)) return { source: conn.source, token: conn.accessToken };
  if (!conn.refreshToken) return null;
  try {
    const token = await cloudflareCredentialOwner(env, bucketName).refreshOwnedCloudflareDeployKeys(bucketName, revision);
    // The owner refreshes only the expected OAuth revision or reuses its committed renewal.
    return token ? { source: conn.source, token } : null;
  } catch { logger.warn('Cloudflare token refresh failed; failing closed'); return null; }
}

function needsCloudflareRefresh(conn: CloudflareConnection): boolean {
  return conn.source === 'oauth' && !!conn.expiresAt && Date.now() >= conn.expiresAt - REFRESH_SKEW_MS;
}

/** Runs only inside the credential owner with the mutation queue held. */
export async function refreshCloudflareDeployKeys(env: Env, keys: CloudflareDeployKeys): Promise<CloudflareDeployKeys | null> {
  const conn = readConnection(keys);
  if (!conn?.refreshToken || !needsCloudflareRefresh(conn)) return null;
  const provider = await getCloudflareProvider(env);
  if (!provider) return null;
  const next = await provider.refresh(conn.refreshToken);
  return { ...keys, cloudflareApiToken: next.accessToken, cloudflareRefreshToken: next.refreshToken ?? null,
    cloudflareTokenExpiresAt: next.expiresAt ?? null };
}

/**
 * When the user connected Cloudflare via OAuth, substitute the CLOUDFLARE_API_TOKEN that
 * rides the deploy-keys env path into the container with a non-secret PLACEHOLDER
 * (REQ-AGENT-078) — the real short-lived OAuth access token NEVER enters the container.
 * The CloudflareBrowserInterceptor (OAuth mode) stamps a freshly-refreshed token at the
 * api.cloudflare.com boundary per request. Mirrors applyEnterpriseBrowserToken: PAT sources
 * (and the enterprise admin token) pass through untouched — only `cloudflareTokenSource ===
 * 'oauth'` is swapped. The placeholder is emitted only when the connection can still mint a
 * token, else `null` so `wrangler`/browser-run stay unregistered rather than authing dead.
 * Enterprise projection leaves the separate admin Browser Run placeholder/account
 * intact; owner grants are resolved only at the API boundary, not during projection.
 */
export async function applyCloudflareOAuthToken(
  env: Env,
  deployKeys: DeployKeys | null | undefined,
  bucketName: string,
): Promise<DeployKeys | null | undefined> {
  if (isEnterpriseMode(env)) return deployKeys;
  if (deployKeys?.cloudflareTokenSource !== 'oauth' || !deployKeys.cloudflareApiToken) {
    return deployKeys;
  }
  // Confirm the connection can still mint a token (refreshing if near expiry), but inject
  // ONLY the placeholder — the real token is stamped at the boundary, never in the container.
  const valid = await getValidCloudflareToken(env, bucketName);
  return { ...deployKeys, cloudflareApiToken: valid ? CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER : null };
}

/**
 * Exchange an authorization code, persist the connection, and resolve the
 * account. Eligibility requires grant access and compliance with the optional
 * allowlist. Zero eligible accounts leave the saved grant unchanged. Keep an
 * eligible prior selection or select the sole eligible account. If neither
 * applies and multiple accounts are eligible, let the user choose.
 */
export async function connectCloudflare(
  env: Env,
  bucketName: string,
  code: string,
  redirectUri: string,
): Promise<{ accounts: CloudflareAccount[]; accountId?: string }> {
  const provider = await getCloudflareProvider(env);
  if (!provider) throw new Error('Cloudflare integration not configured');
  const epoch = await beginCloudflareCredentialWrite(env, bucketName);
  const conn = await provider.exchangeCode(code, redirectUri);

  let writeAttempted = false;
  try {
    // Do not replace a saved grant unless the new grant exposes an eligible account.
    const accessible = await fetchCloudflareAccounts(conn.accessToken);
    const policy = await readCloudflareOAuthAccountAllowlist(env.USAGE_DB);
    const accounts = policy ? accessible.filter(account => policy.has(account.id)) : accessible;
    if (accounts.length === 0) {
      if (policy && accessible.length > 0) {
        throw new CloudflareAccountPolicyError('No accessible Cloudflare account matched the allowlist');
      }
      throw new CloudflareNoAccountsError('Cloudflare authorization returned no accessible accounts');
    }
    writeAttempted = true;
    const accountId = await storeCloudflareConnection(env, bucketName, conn, accounts, epoch);
    return { accounts, accountId };
  } catch (error) {
    // No write or a definite refusal means this grant was never published.
    // An uncertain acknowledgment is not a reason to revoke it.
    if (!writeAttempted || error instanceof CloudflareCredentialWriteRefused) {
      try { await provider.revoke(conn.refreshToken ?? conn.accessToken); }
      catch { logger.warn('Cloudflare could not revoke an unpublished grant'); }
    }
    throw error;
  }
}

export class CloudflareNoAccountsError extends Error {}
export class CloudflareAccountPolicyError extends Error {}

/**
 * Select the Cloudflare account for an already-connected token. Re-validates the
 * id against the token's accessible accounts (no arbitrary value can be stored).
 */
export async function setCloudflareAccount(
  env: Env,
  bucketName: string,
  accountId: string,
): Promise<boolean> {
  // Resolve a currently-valid token (refresh-on-expiry) and guard the API call so an
  // expired-but-refreshable token can still select an account instead of 500ing.
  const initial = readConnection((await readCloudflareCredential(env, bucketName)).keys);
  if (initial?.source === 'oauth') {
    const policy = await readCloudflareOAuthAccountAllowlist(env.USAGE_DB);
    if (policy && !policy.has(accountId)) return false;
  }
  const token = await getValidCloudflareToken(env, bucketName);
  if (!token) return false;
  const accounts = await fetchCloudflareAccounts(token).catch(() => null);
  if (!accounts || !accounts.some((a) => a.id === accountId)) return false;
  // Re-read after refresh and bind selection to the token whose accounts were checked.
  const { keys, revision } = await readCloudflareCredential(env, bucketName);
  const conn = readConnection(keys);
  if (!conn || conn.accessToken !== token) return false;
  if (conn.source === 'oauth') {
    const policy = await readCloudflareOAuthAccountAllowlist(env.USAGE_DB);
    if (policy && !policy.has(accountId)) return false;
  }
  await storeCloudflareConnection(env, bucketName, { ...conn, accountId }, undefined, undefined, revision);
  return true;
}

async function revokeConnection(env: Env, conn: CloudflareConnection | null): Promise<void> {
  if (conn?.source !== 'oauth') return;
  const provider = await getCloudflareProvider(env);
  if (!provider) throw new Error('Cloudflare provider unavailable; retaining local retry state');
  await provider.revoke(conn.refreshToken ?? conn.accessToken);
}

/** Cleanup owns the write gate and revokes before erasing the retained record. */
export async function revokeCloudflareConnection(env: Env, keys: CloudflareDeployKeys | null): Promise<void> {
  await revokeConnection(env, readConnection(keys));
}

export async function disconnectCloudflare(env: Env, bucketName: string): Promise<void> {
  if (!await cloudflareCredentialOwner(env, bucketName).disconnectOwnedCloudflareDeployKeys(bucketName)) {
    throw new CloudflareCredentialWriteRefused();
  }
}
