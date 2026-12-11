/**
 * Deploy credential management routes
 * Handles GET/PUT/DELETE for user-scoped GitHub and Cloudflare deploy tokens
 */
import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, DeployKeys } from '../types';
import { authMiddleware, AuthVariables } from '../middleware/auth';
import { AppError, ForbiddenError, ValidationError } from '../lib/error-types';
import { isEnterpriseMode } from '../lib/subscription';
import { getOrImportKey } from '../lib/kv-crypto';
import { CloudflareCredentialWriteRefused, readCloudflareCredential, readDeployCredentials, readGithubDeployKeys, writeCloudflareDeployKeys } from '../lib/deploy-credentials';
import { readCloudflareOAuthAccountAllowlist } from '../lib/cloudflare-oauth-account-policy';
import { clearGithubConnection, storeGithubConnection } from '../lib/github-token';
import { maskSecret, parseJsonBody } from '../lib/request-helpers';
import { createRateLimiter } from '../middleware/rate-limit';

const UpdateDeployKeysBody = z.object({
  githubToken: z.string().max(256).nullable().optional(),
  cloudflareApiToken: z.string().max(256).nullable().optional(),
  cloudflareAccountId: z.string().max(128).nullable().optional(),
}).strict();

/**
 * Validate a GitHub fine-grained PAT by calling the GitHub API.
 * Throws ValidationError if the token is invalid.
 */
async function validateGithubToken(token: string): Promise<void> {
  const res = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Codeflare',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new ValidationError('Invalid GitHub token - could not authenticate with GitHub API');
  }
}

interface CloudflareAccount {
  id: string;
  name: string;
}

/**
 * Validate a Cloudflare API token and fetch associated accounts.
 * Returns the list of accounts. Throws ValidationError if the token is invalid.
 */
async function validateCloudflareToken(token: string): Promise<CloudflareAccount[]> {
  const res = await fetch('https://api.cloudflare.com/client/v4/accounts', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new ValidationError('Invalid Cloudflare token - could not authenticate with Cloudflare API');
  }
  const body = await res.json() as { success: boolean; result?: CloudflareAccount[] };
  if (!body.success || !Array.isArray(body.result)) {
    throw new ValidationError('Invalid Cloudflare token - API returned an error');
  }
  return body.result;
}

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

app.use('*', authMiddleware);

// REQ-ENTERPRISE-306 AC1: deny direct credential management for every Enterprise
// role before parsing, credential I/O or provider validation.
app.use('*', async (c, next) => {
  if (isEnterpriseMode(c.env)) {
    throw new ForbiddenError('Deploy credential management is disabled in enterprise mode.');
  }
  return next();
});

// These routes are mounted without a shared mutation wrapper. Charge both
// mutation methods to one authenticated-user budget before any credential I/O.
const mutationRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyPrefix: 'deploy-keys-mutation',
  // Preserve the existing general mutation policy and its in-memory fallback.
  failClosed: false,
});

async function confirmGithubWrite(write: () => Promise<void>, cloudflareSaved: boolean): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (!cloudflareSaved) throw error;
    throw new AppError('DEPLOY_CREDENTIALS_PARTIAL_UPDATE', 503,
      'Cloudflare credential change saved; GitHub credential change could not be confirmed.');
  }
}

/**
 * GET /api/deploy-keys
 * Returns masked tokens (never full tokens) + plain account ID
 */
app.get('/', async (c) => {
  const bucketName = c.get('bucketName');
  const cryptoKey = await getOrImportKey(c.env);
  const stored = await readDeployCredentials(c.env, bucketName, cryptoKey);

  return c.json({
    githubToken: maskSecret(stored?.githubToken),
    cloudflareApiToken: maskSecret(stored?.cloudflareApiToken),
    cloudflareAccountId: stored?.cloudflareAccountId ?? null,
  });
});

/**
 * PUT /api/deploy-keys
 * Set or clear individual keys.
 * - string value: set the key (validated against provider API)
 * - null: delete the key
 * - undefined/omitted: no change
 * Returns masked keys after update, plus cloudflare accounts if multi-account.
 */
app.put('/', mutationRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');
  const body = await parseJsonBody(c, UpdateDeployKeysBody);

  const cryptoKey = await getOrImportKey(c.env);
  // An account-only edit must not save a credential read before a concurrent Disconnect.
  const accountOnly = body.cloudflareApiToken === undefined && body.cloudflareAccountId !== undefined;
  const [github, cloudflare] = await Promise.all([
    accountOnly ? readGithubDeployKeys(c.env, bucketName, cryptoKey) : readDeployCredentials(c.env, bucketName, cryptoKey),
    accountOnly ? readCloudflareCredential(c.env, bucketName, cryptoKey) : null,
  ]);
  if (cloudflare?.awaitingVisibility) throw new CloudflareCredentialWriteRefused();
  const updated: DeployKeys = { ...github, ...cloudflare?.keys };
  let validatedCloudflareAccounts: CloudflareAccount[] | undefined;

  if (typeof body.githubToken === 'string') await validateGithubToken(body.githubToken);

  // Cloudflare token: null = delete, undefined = no change, string = validate + set
  if (body.cloudflareApiToken !== undefined) {
    delete updated.cloudflareTokenSource;
    delete updated.cloudflareRefreshToken;
    delete updated.cloudflareTokenExpiresAt;
  }
  if (body.cloudflareApiToken === null) {
    delete updated.cloudflareApiToken;
    delete updated.cloudflareAccountId;
  } else if (typeof body.cloudflareApiToken === 'string') {
    validatedCloudflareAccounts = await validateCloudflareToken(body.cloudflareApiToken);
    updated.cloudflareApiToken = body.cloudflareApiToken;
    if (validatedCloudflareAccounts.length === 1) {
      updated.cloudflareAccountId = validatedCloudflareAccounts[0].id;
    }
  }

  // Cloudflare account ID: explicit selection (only valid when token is set).
  // Re-validate the supplied ID against the token's account list so an
  // arbitrary value can't be stored without proving the token can access it
  // (avoids SSRF-like probing - REQ-AGENT-010 AC6 / REQ-AGENT-020 AC2).
  if (body.cloudflareAccountId === null) {
    delete updated.cloudflareAccountId;
  } else if (typeof body.cloudflareAccountId === 'string') {
    if (!updated.cloudflareApiToken) {
      throw new ValidationError('Cannot set a Cloudflare account ID without a Cloudflare token');
    }
    // Reuse the validation already performed above when the token was
    // co-submitted this request; otherwise validate the stored token now.
    const accounts = validatedCloudflareAccounts ?? await validateCloudflareToken(updated.cloudflareApiToken);
    if (!accounts.some((account) => account.id === body.cloudflareAccountId)) {
      throw new ValidationError('Cloudflare account ID is not accessible with the stored token');
    }
    if (accountOnly && updated.cloudflareTokenSource === 'oauth') {
      const policy = await readCloudflareOAuthAccountAllowlist(c.env.USAGE_DB);
      if (policy && !policy.has(body.cloudflareAccountId)) throw new ValidationError('Cloudflare account ID is not permitted by this installation');
    }
    updated.cloudflareAccountId = body.cloudflareAccountId;
  }

  // Validate the full request before writing either provider. A Cloudflare-only
  // update must never put a snapshot of the GitHub grant back into KV.
  const updateCloudflare = body.cloudflareApiToken !== undefined || body.cloudflareAccountId !== undefined;
  if (updateCloudflare) await writeCloudflareDeployKeys(c.env, bucketName, updated, undefined, cloudflare?.revision);
  const githubToken = body.githubToken;
  if (githubToken !== undefined) {
    await confirmGithubWrite(() => githubToken === null
      ? clearGithubConnection(c.env, bucketName)
      : storeGithubConnection(c.env, bucketName, { accessToken: githubToken, source: 'pat' }), updateCloudflare);
    updated.githubToken = githubToken;
  }

  return c.json({
    githubToken: maskSecret(updated.githubToken),
    cloudflareApiToken: maskSecret(updated.cloudflareApiToken),
    // Emit explicit null on clear so the absence of a value is unambiguous to
    // the client rather than dropped by JSON serialization (REQ-AGENT-029 AC2).
    cloudflareAccountId: updated.cloudflareAccountId ?? null,
    ...(validatedCloudflareAccounts && validatedCloudflareAccounts.length > 1
      && { cloudflareAccounts: validatedCloudflareAccounts }),
  });
});

/**
 * DELETE /api/deploy-keys
 * Remove all deploy keys from KV
 */
app.delete('/', mutationRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');
  await writeCloudflareDeployKeys(c.env, bucketName, {});
  await confirmGithubWrite(() => clearGithubConnection(c.env, bucketName), true);

  return c.json({ success: true });
});

export default app;
