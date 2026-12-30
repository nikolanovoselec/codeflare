/**
 * GitHub token store + OAuth/App token providers.
 *
 * The per-user GitHub grant lives in a dedicated record. Legacy shared-record
 * GitHub fields are not reused; Connect and manual PAT entry save here.
 *
 * Two providers behind one seam, selected by deploy config:
 *  - GitHubAppUserProvider (enterprise / EMU): user-to-server tokens, ~8h, refreshable.
 *  - OAuthAppProvider: expiring or non-expiring OAuth App tokens.
 *
 * The container never holds the real token in enterprise mode (the interceptor injects
 * it at the github.com boundary); this module is the single server-side source of truth.
 */
import type { Env } from '../types';
import { getDeployKeysKey, getGithubDeployKeysKey, SETUP_KEYS } from './kv-keys';
import { CredentialRecordUnreadableError, encryptAndStore, getOrImportKey, readCredentialValue } from './kv-crypto';
import { createLogger } from './logger';
import { readGithubDeployKeys, clearRevokedLegacyGithubGrant, type GithubDeployKeys } from './deploy-credentials';
import { AppError } from './error-types';
import { githubScopeForTier } from './oauth-scopes';

const logger = createLogger('github-token');

/** Refresh expiring GitHub tokens this many ms before their hard expiry. */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

export type GithubTokenSource = 'app' | 'oauth' | 'pat';

/** A resolved GitHub connection, persisted across the github fields of DeployKeys. */
export interface GithubConnection {
  accessToken: string;
  source: GithubTokenSource;
  refreshToken?: string;
  /** Epoch ms when an App or OAuth App access token expires. */
  expiresAt?: number;
  /** GitHub login (handle) for display; never a secret. */
  login?: string;
  /** Opaque ID assigned to the stored credential, never derived from it. */
  grantRevision?: string;
}

/** Stable callback path for the Connect-GitHub flow (registered on the App/OAuth App). */
export const CONNECT_CALLBACK_PATH = '/auth/github/connect/callback';

/**
 * Secret used to HMAC-sign the Connect-flow OAuth state (CSRF). Prefers the SaaS
 * session-JWT secret; falls back to the encryption key (always present where the
 * integration is usable, since the token is encrypted at rest). Null ⇒ unusable.
 */
export function connectStateSecret(env: Env): string | null {
  return env.OAUTH_JWT_SECRET ?? env.ENCRYPTION_KEY ?? null;
}

// --- host helpers ----------------------------------------------------------

function webHost(env: Env): string {
  return env.GITHUB_HOST?.trim() || 'github.com';
}
/** Browser-only sign-in entry point on the deployment's GitHub web host. */
export function parseGithubSignInUrl(env: Env, value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.host !== webHost(env).toLowerCase()
        || url.username || url.password || /[?#]/.test(url.href)
        || !/^\/(?:[a-z0-9][a-z0-9-]*|(?:orgs|enterprises)\/[a-z0-9][a-z0-9-]*\/sso)\/?$/i.test(url.pathname)) return;
    return url.href;
  } catch {
    return undefined;
  }
}

export async function readGithubSignInUrl(env: Env): Promise<string | undefined> {
  const value = await env.KV.get(SETUP_KEYS.GITHUB_SIGN_IN_URL);
  return value ? parseGithubSignInUrl(env, value) : undefined;
}

function apiHost(env: Env): string {
  return env.GITHUB_API_HOST?.trim() || 'api.github.com';
}

// --- storage (GitHub-only credential record) --------------------------

async function readDeployKeys(env: Env, bucketName: string, strict = false): Promise<GithubDeployKeys | null> {
  const cryptoKey = await getOrImportKey(env);
  return readGithubDeployKeys(env, bucketName, cryptoKey, strict);
}

async function writeDeployKeys(env: Env, bucketName: string, value: GithubDeployKeys): Promise<string> {
  const cryptoKey = await getOrImportKey(env);
  const grantRevision = crypto.randomUUID();
  await encryptAndStore(env.KV, getGithubDeployKeysKey(bucketName), { ...value, grantRevision }, cryptoKey);
  logger.info('GitHub grant persisted', { grantRevision });
  return grantRevision;
}

function readConnection(dk: GithubDeployKeys | null): GithubConnection | null {
  if (typeof dk?.githubToken !== 'string' || !dk.githubToken) return null;
  return {
    accessToken: dk.githubToken,
    source: (dk.githubTokenSource ?? 'pat') as GithubTokenSource,
    refreshToken: dk.githubRefreshToken ?? undefined,
    expiresAt: dk.githubTokenExpiresAt ?? undefined,
    login: dk.githubLogin ?? undefined,
    grantRevision: typeof dk.grantRevision === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(dk.grantRevision)
      ? dk.grantRevision : undefined,
  };
}

/** Save an App, OAuth or manual PAT connection without writing Cloudflare. */
export async function storeGithubConnection(
  env: Env,
  bucketName: string,
  conn: GithubConnection,
): Promise<void> {
  if (conn.source === 'pat') {
    await writeDeployKeys(env, bucketName, { githubToken: conn.accessToken, githubTokenSource: 'pat' });
    return;
  }
  const existing = (await readDeployKeys(env, bucketName)) ?? {};
  await writeDeployKeys(env, bucketName, withGithubConnection(existing, conn));
}

function withGithubConnection(existing: GithubDeployKeys, conn: GithubConnection): GithubDeployKeys {
  return {
    githubToken: conn.accessToken,
    githubTokenSource: conn.source,
    githubRefreshToken: conn.refreshToken ?? null,
    githubTokenExpiresAt: conn.expiresAt ?? null,
    githubLogin: conn.login ?? existing.githubLogin ?? null,
  };
}

export async function clearGithubConnection(env: Env, bucketName: string): Promise<void> {
  await env.KV.delete(getGithubDeployKeysKey(bucketName));
}

/** Non-secret connection status for the panel. */
export async function getGithubConnectionStatus(
  env: Env,
  bucketName: string,
): Promise<{ connected: boolean; login?: string; source?: GithubTokenSource }> {
  const conn = readConnection(await readDeployKeys(env, bucketName));
  if (!conn) return { connected: false };
  return { connected: true, login: conn.login, source: conn.source };
}

// --- providers -------------------------------------------------------------

export interface GithubOAuthProvider {
  readonly source: 'app' | 'oauth';
  /** `scope` (OAuth-App only) overrides the default scope set; the App path ignores it. */
  authorizeUrl(params: { state: string; redirectUri: string; scope?: string }): string;
  exchangeCode(code: string, redirectUri: string): Promise<GithubConnection>;
  /** Exchanges a stored refresh token for the same provider's replacement grant. */
  refresh(refreshToken: string, send?: GithubRenewalTransport): Promise<GithubConnection>;
  /** Best-effort revoke at GitHub. */
  revoke(accessToken: string): Promise<void>;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number; // seconds
  scope?: string;
  error?: string;
}

type GithubTokenEndpointOutcome = 'rejected' | 'unavailable' | 'invalid_response';

class GithubTokenEndpointError extends Error {
  constructor(readonly outcome: GithubTokenEndpointOutcome, readonly upstreamStatus?: number) {
    super(`GitHub token endpoint: ${outcome}`);
  }
}

class GithubTokenEndpointUnavailable extends GithubTokenEndpointError {
  constructor(upstreamStatus?: number) { super('unavailable', upstreamStatus); }
}

function isOAuthToken(value: unknown): value is string {
  // GitHub tokens are printable ASCII without whitespace; never normalize credentials.
  return typeof value === 'string' && value.length > 0 && !/[^!-~]/.test(value);
}

type GithubRenewalTransport = (request: Request) => Promise<Response>;
type ScopedRenewal = { send: GithubRenewalTransport; authorize: () => Promise<void> };

async function postToken(env: Env, body: Record<string, string>, oauthExpiration?: 'optional' | 'required',
  send?: GithubRenewalTransport): Promise<TokenResponse> {
  let res: Response;
  try {
    const url = `https://${webHost(env)}/login/oauth/access_token`;
    const init: RequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    };
    res = send ? await send(new Request(url, { ...init, redirect: 'manual' })) : await fetch(url, init);
  } catch {
    throw new GithubTokenEndpointUnavailable();
  }
  if (res.status === 429 || res.status >= 500) {
    throw new GithubTokenEndpointUnavailable(res.status);
  }
  if (!res.ok) throw new GithubTokenEndpointError('rejected', res.status);
  let data: TokenResponse;
  try {
    data = (await res.json()) as TokenResponse;
  } catch (err) {
    // Invalid JSON is not a transport interruption.
    if (err instanceof SyntaxError) throw new GithubTokenEndpointError('invalid_response', res.status);
    throw new GithubTokenEndpointUnavailable(res.status);
  }
  if (!data) throw new GithubTokenEndpointError('invalid_response', res.status);
  if (data.error === 'temporarily_unavailable' || data.error === 'server_error') {
    throw new GithubTokenEndpointUnavailable(res.status);
  }
  if (data.error || typeof data.access_token !== 'string' || !data.access_token.trim()) {
    throw new GithubTokenEndpointError(data.error ? 'rejected' : 'invalid_response', res.status);
  }
  if (oauthExpiration) {
    const expiring = oauthExpiration === 'required' || data.expires_in !== undefined || data.refresh_token !== undefined;
    if (!isOAuthToken(data.access_token) || (expiring && (!isOAuthToken(data.refresh_token)
        || typeof data.expires_in !== 'number' || data.expires_in <= 0 || !Number.isSafeInteger(Date.now() + data.expires_in * 1000)))) {
      throw new GithubTokenEndpointError('invalid_response', res.status);
    }
  }
  return data;
}

async function fetchLogin(env: Env, accessToken: string): Promise<string | undefined> {
  try {
    const res = await fetch(`https://${apiHost(env)}/user`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Codeflare',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const u = (await res.json()) as { login?: string };
    return u.login;
  } catch {
    return undefined;
  }
}

class GithubRevocationError extends Error {
  constructor(readonly status: number) {
    super(`GitHub token revocation failed with HTTP ${status}`);
  }
}

async function revokeAtGithub(
  env: Env,
  clientId: string,
  clientSecret: string,
  accessToken: string,
): Promise<void> {
  const basic = btoa(`${clientId}:${clientSecret}`);
  const response = await fetch(`https://${apiHost(env)}/applications/${clientId}/token`, {
    method: 'DELETE',
    headers: {
      Authorization: `Basic ${basic}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Codeflare',
    },
    body: JSON.stringify({ access_token: accessToken }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new GithubRevocationError(response.status);
}

class GitHubAppUserProvider implements GithubOAuthProvider {
  readonly source = 'app' as const;
  constructor(private env: Env, readonly clientId: string, private clientSecret: string) {}

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string; scope?: string }): string {
    // GitHub App user-to-server: scopes come from the App's installed permissions,
    // so no `scope` param is sent (the tier-derived scope is ignored here).
    const p = new URLSearchParams({ client_id: this.clientId, state, redirect_uri: redirectUri });
    return `https://${webHost(this.env)}/login/oauth/authorize?${p.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<GithubConnection> {
    const t = await postToken(this.env, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    return {
      accessToken: t.access_token!,
      source: 'app',
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
      login: await fetchLogin(this.env, t.access_token!),
    };
  }

  async refresh(refreshToken: string, send?: GithubRenewalTransport): Promise<GithubConnection> {
    const t = await postToken(this.env, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }, undefined, send);
    // Login is unchanged across a refresh; the caller preserves the prior value.
    return {
      accessToken: t.access_token!,
      source: 'app',
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
    };
  }

  async revoke(accessToken: string): Promise<void> {
    await revokeAtGithub(this.env, this.clientId, this.clientSecret, accessToken);
  }
}

class OAuthAppProvider implements GithubOAuthProvider {
  readonly source = 'oauth' as const;
  constructor(private env: Env, readonly clientId: string, private clientSecret: string) {}

  authorizeUrl({ state, redirectUri, scope }: { state: string; redirectUri: string; scope?: string }): string {
    const p = new URLSearchParams({
      client_id: this.clientId,
      state,
      redirect_uri: redirectUri,
      scope: scope ?? githubScopeForTier(undefined),
    });
    return `https://${webHost(this.env)}/login/oauth/authorize?${p.toString()}`;
  }

  async exchangeCode(code: string, redirectUri: string): Promise<GithubConnection> {
    const t = await postToken(this.env, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: redirectUri,
    }, 'optional');
    return {
      accessToken: t.access_token!,
      source: 'oauth',
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in === undefined ? undefined : Date.now() + t.expires_in * 1000,
      login: await fetchLogin(this.env, t.access_token!),
    };
  }

  async refresh(refreshToken: string, send?: GithubRenewalTransport): Promise<GithubConnection> {
    const t = await postToken(this.env, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }, 'required', send);
    return { accessToken: t.access_token!, source: 'oauth', refreshToken: t.refresh_token,
      expiresAt: Date.now() + t.expires_in! * 1000 };
  }

  async revoke(accessToken: string): Promise<void> {
    await revokeAtGithub(this.env, this.clientId, this.clientSecret, accessToken);
  }
}

/** Shape of an encrypted GitHub client-secret blob at rest (REQ-GITHUB-008). */
interface StoredGithubSecret {
  secret: string;
}

type ConfiguredGithubProvider = GitHubAppUserProvider | OAuthAppProvider;

/**
 * Resolve the admin-configured provider from Setup→KV (REQ-GITHUB-008). Set by an
 * admin in the Setup wizard, which is admin-gated in ANY mode (enterprise AND
 * non-enterprise), so this path applies everywhere. GITHUB_PROVIDER_TYPE selects
 * the pair; the client ID is plain, and replacement secrets are encrypted on save.
 * A read must not migrate a legacy value: its write could clobber a later rotation.
 */
async function getProviderFromKv(env: Env, source?: 'app' | 'oauth'): Promise<ConfiguredGithubProvider | null> {
  const type = source ?? await env.KV.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE);
  if (type !== 'app' && type !== 'oauth') return null;
  const idKey = type === 'app' ? SETUP_KEYS.GITHUB_APP_CLIENT_ID : SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID;
  const secretKey = type === 'app' ? SETUP_KEYS.GITHUB_APP_CLIENT_SECRET : SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET;
  const clientId = (await env.KV.get(idKey))?.trim();
  if (!clientId) return null;
  const cryptoKey = await getOrImportKey(env);
  // Without a key, preserve the KV JSON read's rejection of encrypted records.
  const stored = cryptoKey
    ? await readCredentialValue<StoredGithubSecret>(env.KV, secretKey, cryptoKey)
    : await env.KV.get<StoredGithubSecret>(secretKey, 'json');
  const clientSecret = typeof stored?.secret === 'string' ? stored.secret.trim() : '';
  if (!clientSecret) return null;
  return type === 'app'
    ? new GitHubAppUserProvider(env, clientId, clientSecret)
    : new OAuthAppProvider(env, clientId, clientSecret);
}

/**
 * Select the GitHub OAuth/App provider. An admin can configure it in the Setup
 * wizard (KV) in ANY mode; a complete config wins. Otherwise deploy-time env vars
 * are used (GitHub App precedence over OAuth App) — the unchanged env fallback that
 * non-enterprise deployments without a Setup config keep relying on. Neither ⇒ null.
 */
export async function getGithubProvider(env: Env): Promise<GithubOAuthProvider | null> {
  return await getProviderFromKv(env) ?? getProviderFromEnv(env, 'app') ?? getProviderFromEnv(env, 'oauth');
}

/** Administration reports unknown when Connect could not resolve a provider. Never migrate on this read. */
export async function inspectGithubProviderSource(env: Env): Promise<'app' | 'oauth' | null | undefined> {
  try {
    return (await getGithubProvider(env))?.source ?? null;
  } catch {
    return undefined;
  }
}

function getProviderFromEnv(env: Env, source: 'app' | 'oauth'): ConfiguredGithubProvider | null {
  if (source === 'app' && env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET) {
    return new GitHubAppUserProvider(env, env.GITHUB_APP_CLIENT_ID, env.GITHUB_APP_CLIENT_SECRET);
  }
  if (source === 'oauth' && env.OAUTH_CLIENT_ID && env.OAUTH_CLIENT_SECRET) {
    return new OAuthAppProvider(env, env.OAUTH_CLIENT_ID, env.OAUTH_CLIENT_SECRET);
  }
  return null;
}

// --- orchestration ---------------------------------------------------------

export const GITHUB_REFRESH_UNAVAILABLE = Symbol('GitHub refresh unavailable');
export type GithubGrantDiagnostic = {
  grantSource: GithubTokenSource | 'unknown';
  grantRevision?: string;
  grantRevisionPresent: boolean;
  hasRefreshToken: boolean;
  hasExpiry: boolean;
  refreshTrigger?: 'proactive' | 'rejection';
};
type ResolvedGithubToken = { connection: GithubConnection; renewed: boolean; diagnostic: GithubGrantDiagnostic };
type GithubTokenResolution = ResolvedGithubToken | null | typeof GITHUB_REFRESH_UNAVAILABLE;

export type GithubGrantOutcome = `refresh_${GithubTokenEndpointOutcome}` | 'grant_unavailable' | 'refresh_token_missing'
  | 'refresh_provider_unavailable' | 'grant_changed' | 'refresh_configuration_error' | 'refresh_storage_error' | 'refresh_failed'
  | 'refresh_skipped_non_app' | 'refresh_skipped_no_expiry' | 'refresh_grant_unavailable' | 'refresh_storage_read_error'
  | 'refresh_persisted' | 'refresh_reused_concurrent';

function grantDiagnostic({ source, grantRevision, refreshToken, expiresAt }: GithubConnection): GithubGrantDiagnostic {
  return {
    grantSource: source === 'app' || source === 'oauth' || source === 'pat' ? source : 'unknown',
    ...(grantRevision && { grantRevision }), grantRevisionPresent: !!grantRevision,
    hasRefreshToken: !!refreshToken, hasExpiry: !!expiresAt,
  };
}

function supportsRenewal(source: GithubTokenSource): boolean {
  return source === 'app' || source === 'oauth';
}

function needsRenewal(connection: GithubConnection): boolean {
  return supportsRenewal(connection.source) && !!connection.expiresAt
    && !(Date.now() < connection.expiresAt - REFRESH_SKEW_MS);
}

/** Profile counts are optional and never start a second token renewal. */
export async function readGithubProfileGrant(env: Env, bucketName: string): Promise<{ login: string; accessToken: string } | null> {
  const connection = readConnection(await readDeployKeys(env, bucketName));
  if (!connection?.login || (connection.source !== 'oauth' && connection.source !== 'app')
      || needsRenewal(connection)) return null;
  return { login: connection.login, accessToken: connection.accessToken };
}

/** Return the currently usable token, or fail closed. */
export async function getValidGithubToken(env: Env, bucketName: string, renewal?: ScopedRenewal): Promise<string | null> {
  const result = await resolveGithubToken(env, bucketName, { renewal });
  return result === GITHUB_REFRESH_UNAVAILABLE ? null : result?.connection.accessToken ?? null;
}

function renewedGrant(previous: GithubConnection, current: GithubConnection | null): ResolvedGithubToken | null {
  if (!previous.login || !current || current.source !== previous.source || current.login?.toLowerCase() !== previous.login.toLowerCase()
      || !current.refreshToken || current.refreshToken === previous.refreshToken || current.accessToken === previous.accessToken
      || !current.expiresAt || needsRenewal(current)) return null;
  return { connection: current, renewed: true, diagnostic: grantDiagnostic(current) };
}

/** Revisions identify writes when both are known; compare credential fields for legacy grants too. */
function sameGithubGrant(left: GithubConnection, right: GithubConnection): boolean {
  return left.accessToken === right.accessToken && left.source === right.source && left.refreshToken === right.refreshToken
    && left.expiresAt === right.expiresAt && left.login === right.login
    && (!left.grantRevision || !right.grantRevision || left.grantRevision === right.grantRevision);
}

/** Distinguish temporary refresh outages without admitting expired credentials. */
export async function resolveGithubToken(
  env: Env,
  bucketName: string,
  { rejectedGrant, report, expiringOAuthOnly, signal, renewal }: {
    renewal?: ScopedRenewal;
    rejectedGrant?: GithubConnection;
    report?: (outcome: GithubGrantOutcome, upstreamStatus?: number, diagnostic?: Partial<GithubGrantDiagnostic>) => void;
    expiringOAuthOnly?: boolean;
    /** Prevent a new exchange after cancellation; allow an already-dispatched rotation to settle. */
    signal?: AbortSignal;
  } = {},
): Promise<GithubTokenResolution> {
  const refreshTrigger = rejectedGrant ? 'rejection' : 'proactive';
  const reportRefresh = (outcome: GithubGrantOutcome, status?: number, grant?: GithubGrantDiagnostic) =>
    report?.(outcome, status, { ...grant, refreshTrigger });
  let conn: GithubConnection | null;
  try {
    conn = readConnection(await readDeployKeys(env, bucketName, !!rejectedGrant));
  } catch (error) {
    if (!rejectedGrant || !(error instanceof CredentialRecordUnreadableError)) throw error;
    reportRefresh('refresh_storage_read_error');
    return null;
  }
  if (!conn) {
    if (rejectedGrant) reportRefresh('refresh_grant_unavailable');
    else report?.('grant_unavailable');
    return null;
  }
  if (expiringOAuthOnly && (conn.source !== 'oauth' || !conn.expiresAt)) return null;
  let diagnostic = grantDiagnostic(conn);
  if (!rejectedGrant) {
    if (!needsRenewal(conn)) return { connection: conn, renewed: false, diagnostic };
  } else {
    // Never replay a repository request under a different stored connection.
    if (!sameGithubGrant(rejectedGrant, conn)) { reportRefresh('grant_changed', undefined, diagnostic); return null; }
    if (!supportsRenewal(conn.source)) { reportRefresh('refresh_skipped_non_app', undefined, diagnostic); return null; }
    if (!conn.expiresAt) { reportRefresh('refresh_skipped_no_expiry', undefined, diagnostic); return null; }
  }

  const refreshToken = conn.refreshToken;
  if (!refreshToken) { reportRefresh('refresh_token_missing', undefined, diagnostic); return null; }
  let phase: 'configuration' | 'exchange' | 'storage-read' | 'storage' = 'configuration';
  try {
    const provider = await getGithubProvider(env);
    if (!provider || provider.source !== conn.source) { reportRefresh('refresh_provider_unavailable', undefined, diagnostic); return null; }
    if (signal?.aborted) return null;
    phase = 'exchange';
    let refreshed: GithubConnection;
    try {
      refreshed = await provider.refresh(refreshToken, renewal?.send);
    } catch (err) {
      // A repository replay must use a token obtained from this exchange.
      if (rejectedGrant) throw err;
      // A sibling may have rotated the token. A failed reread does not
      // replace the provider outcome or grant authority to use a token.
      const stored = await readDeployKeys(env, bucketName).catch(() => null);
      const winner = renewedGrant(conn, readConnection(stored));
      if (winner) {
        reportRefresh('refresh_reused_concurrent', undefined, winner.diagnostic);
        return winner;
      }
      throw err;
    }
    phase = 'storage-read';
    const currentKeys = await readDeployKeys(env, bucketName, true);
    phase = 'storage';
    const current = readConnection(currentKeys);
    if (!currentKeys || !current) { reportRefresh('refresh_grant_unavailable'); return null; }
    // Write from the checked record, not another reread. KV is not an atomic write fence.
    const matches = sameGithubGrant(conn, current) && (!rejectedGrant || sameGithubGrant(rejectedGrant, current));
    if (!matches) {
      const winner = rejectedGrant ? null : renewedGrant(conn, current);
      if (winner) {
        reportRefresh('refresh_reused_concurrent', undefined, winner.diagnostic);
        return winner;
      }
      reportRefresh('grant_changed', undefined, grantDiagnostic(current));
      return null;
    }
    diagnostic = grantDiagnostic(current);
    // The operation may have been revoked during the exchange or storage read.
    if (renewal) await renewal.authorize();
    const grantRevision = await writeDeployKeys(env, bucketName, withGithubConnection(currentKeys, refreshed));
    const connection = { ...refreshed, grantRevision };
    const persisted = grantDiagnostic(connection);
    reportRefresh('refresh_persisted', undefined, persisted);
    // Keep the rotated refresh token even if storage latency used up the access token's lifetime.
    if (connection.source === 'oauth' && connection.expiresAt !== undefined && Date.now() >= connection.expiresAt) return null;
    return { connection, renewed: true, diagnostic: persisted };
  } catch (err) {
    if (phase === 'storage-read') {
      // Let the repository route report a storage outage, not a reconnect signal.
      if (rejectedGrant && !(err instanceof CredentialRecordUnreadableError)) throw err;
      if (!report) logger.warn('GitHub token refresh failed; failing closed', { outcome: 'refresh_storage_read_error' });
      reportRefresh('refresh_storage_read_error');
      return null;
    }
    const outcome: GithubGrantOutcome = err instanceof GithubTokenEndpointError ? `refresh_${err.outcome}`
      : phase === 'storage' ? 'refresh_storage_error' : phase === 'configuration' ? 'refresh_configuration_error' : 'refresh_failed';
    const upstreamStatus = err instanceof GithubTokenEndpointError ? err.upstreamStatus : undefined;
    if (report) reportRefresh(outcome, upstreamStatus, diagnostic);
    else logger.warn('GitHub token refresh failed; failing closed', { outcome, ...(upstreamStatus !== undefined && { upstreamStatus }) });
    return err instanceof GithubTokenEndpointUnavailable ? GITHUB_REFRESH_UNAVAILABLE : null;
  }
}

/** Exchange an OAuth/App authorization code and persist the connection. */
export async function connectGithub(
  env: Env,
  bucketName: string,
  code: string,
  redirectUri: string,
): Promise<GithubConnection> {
  const provider = await getGithubProvider(env);
  if (!provider) throw new Error('GitHub integration not configured');
  const conn = await provider.exchangeCode(code, redirectUri);
  await storeGithubConnection(env, bucketName, conn);
  return conn;
}

async function revokeGithubConnection(env: Env, token: string): Promise<void> {
  const provider = await getGithubProvider(env);
  if (!provider) throw new Error('GitHub provider unavailable');
  await provider.revoke(token);
}

async function readGithubGrantForOffboarding(env: Env, kvKey: string, key: CryptoKey | null) {
  try {
    const record = await readCredentialValue<GithubDeployKeys>(env.KV, kvKey, key, true);
    if ((record?.githubTokenSource === 'app' || record?.githubTokenSource === 'oauth') && !readConnection(record)?.accessToken.trim()) {
      throw new CredentialRecordUnreadableError();
    }
    return record;
  } catch {
    throw new AppError('user_cleanup_incomplete', 503, 'Stored GitHub credentials could not be read');
  }
}

async function revokeRetiredGrant(env: Env, token: string, source: 'app' | 'oauth'): Promise<void> {
  const setup = await getProviderFromKv(env, source);
  const deployment = getProviderFromEnv(env, source);
  const provider = setup ?? deployment;
  if (!provider) throw new AppError('user_cleanup_incomplete', 503, 'Matching GitHub revocation provider unavailable');
  try {
    await provider.revoke(token);
  } catch (error) {
    // 404 means the addressed client/token pair was not found. Never retry an
    // uncertain transport or server failure under a different application.
    if (!(error instanceof GithubRevocationError) || error.status !== 404
      || !deployment || deployment.clientId === provider.clientId) throw error;
    await deployment.revoke(token);
  }
}

/** Only strict offboarding may read the retired GitHub fields, and only to revoke them. */
async function revokeLegacyGithubConnection(env: Env, bucketName: string, alreadyRevoked?: string): Promise<void> {
  const key = await getOrImportKey(env);
  const legacy = await readGithubGrantForOffboarding(env, getDeployKeysKey(bucketName), key);
  const conn = readConnection(legacy);
  if (!conn || conn.source === 'pat') return;
  if (conn.accessToken !== alreadyRevoked) await revokeRetiredGrant(env, conn.accessToken, conn.source);
  // Don't repeat a confirmed revoke if later offboarding fails.
  await clearRevokedLegacyGithubGrant(env, bucketName, key, conn.accessToken);
}

/** Ordinary disconnect clears locally on provider failure; strict offboarding retains retry authority. */
export async function disconnectGithub(env: Env, bucketName: string, options: { strictOffboarding?: boolean } = {}): Promise<void> {
  const conn = readConnection(options.strictOffboarding
    ? await readGithubGrantForOffboarding(env, getGithubDeployKeysKey(bucketName), await getOrImportKey(env))
    : await readDeployKeys(env, bucketName));
  if (conn && conn.source !== 'pat') {
    try {
      await revokeGithubConnection(env, conn.accessToken);
    } catch (err) {
      if (options.strictOffboarding) throw err;
      logger.warn('GitHub token revocation failed; clearing local credentials', { err: String(err) });
    }
  }
  await clearGithubConnection(env, bucketName);
  if (options.strictOffboarding) {
    await revokeLegacyGithubConnection(env, bucketName, conn?.source === 'pat' ? undefined : conn?.accessToken);
  }
}
