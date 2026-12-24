// REQ-SESSION-016 AC3: buildEnvVars must propagate the per-session
// USER_TIMEZONE into the container env-var pipeline so REQ-MEM-010 AC4
// (capture pipeline consumes $USER_TIMEZONE) gets a non-empty value.
// Without this, every vault capture filename gets a +0000 suffix
// regardless of where the user actually is.

import { describe, it, expect, vi } from 'vitest';
import { buildEnvVars, applyBucketName, applyPrefsOnRestart, type ContainerEnvState } from '../../container/container-env';
import type { Env } from '../../types';
import { CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER, ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER,
  ENTERPRISE_GH_TOKEN_PLACEHOLDER, ENTERPRISE_R2_KEY_PLACEHOLDER } from '../../lib/constants';
import { setBucketName, type ContainerHost } from '../../container/container-config';
import { withDeployCredentialOwner } from '../helpers/deploy-credential-owner';
import { createMockKV } from '../helpers/mock-kv';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { readDeployCredentials } from '../../lib/deploy-credentials';
import { applyEnterpriseBrowserToken } from '../../lib/browser-render-token';
import { applyCloudflareOAuthToken, storeCloudflareConnection } from '../../lib/cloudflare-token';
import { createLogger } from '../../lib/logger';

function baseState(): ContainerEnvState {
  return {
    _bucketName: 'codeflare-test',
    _r2AccountId: 'acc',
    _r2Endpoint: 'https://r2.test',
    _r2AccessKeyId: 'AK',
    _r2SecretAccessKey: 'SK',
    _workspaceSyncEnabled: false,
    _fastStartEnabled: false,
    _tabConfig: null,
    _openaiApiKey: null,
    _geminiApiKey: null,
    _githubToken: null,
    _cloudflareApiToken: null,
    _cloudflareAccountId: null,
    _cloudflareOauthAccountId: null,
    _encryptionKey: null,
    _sessionMode: 'default',
    _sessionWorkspace: 'terminal',
    _terminalMode: 'classic',
    _containerAuthToken: 'tok',
    _sessionId: 'sid-abcdef12',
    _userEmail: 'user@example.com',
    // Field gated by REQ-SESSION-016 AC3 (added in this PR).
    _userTimezone: null,
    // Enterprise route catalog defaults to [] in production (container/index.ts);
    // the enterprise branch of buildEnvVars reads `.length`, so the fixture must
    // carry the same empty-array default rather than leaving it undefined.
    _routeCatalog: [],
    // REQ-ENTERPRISE-012: the enterprise branch of buildEnvVars reads
    // Object.keys(_routeContextWindows), so the fixture must carry the {} default.
    _routeContextWindows: {},
    _routeReasoningLevels: {},
  } as unknown as ContainerEnvState;
}

const baseEnv: Env = {} as Env;

it('REQ-STOR-268 AC1: passes the deployment profile to initial restore', () => {
  for (const tier of ['low', 'default', 'saas', 'high']) {
    expect(buildEnvVars(baseState(), { ...baseEnv, RESSOURCE_TIER: tier }).RESSOURCE_TIER).toBe(tier);
  }
});

it.each([false, true])('REQ-SEC-002 AC1/AC2: no deployment credential enters the container environment (strict=%s)', strict => {
  const deployment = { CLOUDFLARE_API_TOKEN: 'master-token-canary', R2_ACCESS_KEY_ID: 'deploy-access-canary', R2_SECRET_ACCESS_KEY: 'deploy-secret-canary' };
  const vars = buildEnvVars({ ...baseState(), _strictEgress: strict,
    _r2AccessKeyId: 'scoped-access', _r2SecretAccessKey: 'scoped-secret' }, { ...baseEnv, ...deployment });

  expect(vars).toMatchObject({
    R2_ACCESS_KEY_ID: strict ? ENTERPRISE_R2_KEY_PLACEHOLDER : 'scoped-access',
    R2_SECRET_ACCESS_KEY: strict ? ENTERPRISE_R2_KEY_PLACEHOLDER : 'scoped-secret',
  });
  for (const credential of Object.values(deployment)) expect(JSON.stringify(vars)).not.toContain(credential);
});

it.each([
  [null, null], ['scoped-access', null], [null, 'scoped-secret'],
])('REQ-SESSION-003 AC2: an incomplete scoped R2 pair never uses deployment credentials (%s, %s)', (access, secret) => {
  const vars = buildEnvVars({ ...baseState(), _r2AccessKeyId: access, _r2SecretAccessKey: secret }, {
    R2_ACCESS_KEY_ID: 'deployment-access', R2_SECRET_ACCESS_KEY: 'deployment-secret',
  } as Env);
  expect(vars.R2_ACCESS_KEY_ID).toBe('');
  expect(vars.R2_SECRET_ACCESS_KEY).toBe('');
});

// REQ-AGENT-012: Fast CLI Start (Configurable)
// REQ-AGENT-018: Push & Deploy credential management UI
// REQ-ENTERPRISE-023: Strict Gateway Egress Controller Transport
// REQ-GITHUB-007: Broaden the panel gate beyond enterprise

describe('buildEnvVars (REQ-SESSION-016 AC3) / REQ-MEM-010 AC4 (USER_TIMEZONE feeds capture pipeline) / REQ-AGENT-031 (LLM API keys + agent-specific keys propagated to container env)', () => {
  it('emits USER_TIMEZONE when _userTimezone is set', () => {
    const state = baseState();
    (state as unknown as { _userTimezone: string | null })._userTimezone = 'Europe/Zurich';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.USER_TIMEZONE).toBe('Europe/Zurich');
  });

  it('omits USER_TIMEZONE when _userTimezone is null', () => {
    const state = baseState();
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.USER_TIMEZONE).toBeUndefined();
  });

  it('omits USER_TIMEZONE when _userTimezone is empty string', () => {
    const state = baseState();
    (state as unknown as { _userTimezone: string | null })._userTimezone = '';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.USER_TIMEZONE).toBeUndefined();
  });

  it.each(['default', 'advanced'] as const)('REQ-AGENT-228 AC1: %s startup receives only non-secret portal registration', (mode) => {
    const state = baseState();
    state._sessionMode = mode;
    state._mcpPortals = [
      { name: 'codeflare_enterprise', url: 'https://mcp.example.com/mcp?codemode=search_and_execute' },
      { name: 'second', url: 'https://second.example.com/mcp' },
    ];
    const vars = buildEnvVars(state, baseEnv);
    expect(JSON.parse(vars.CODEFLARE_MCP_PORTALS_JSON)).toEqual(state._mcpPortals);
    expect(vars.CODEFLARE_MCP_CALLBACK_ORIGIN).toBeUndefined();
    expect(vars.CODEFLARE_MCP_LIFECYCLE_GENERATION).toBeUndefined();
    expect(vars.R2_BUCKET_NAME).toBe('codeflare-test');
    expect(vars.CONTAINER_AUTH_TOKEN).toBe('tok');
  });

  it('REQ-AGENT-228 AC1: empty portal lists do not introduce MCP environment configuration', () => {
    expect(buildEnvVars(baseState(), baseEnv).CODEFLARE_MCP_PORTALS_JSON).toBeUndefined();
  });

  it('REQ-AGENT-228 AC3: startup rereads changed instance portal configuration and clears removals', async () => {
    const kv = createMockKV();
    const host = {
      ...baseState(),
      _sessionMode: 'advanced',
      env: { KV: kv },
      ctx: { storage: { put: async () => undefined } },
      logger: createLogger('mcp-startup-test'),
      envVars: {},
      idleTimeoutPref: '12h',
      _vaultKey: null,
    } as unknown as ContainerHost;
    const first = [{ name: 'enterprise', url: 'https://mcp.example.com/mcp' }];
    await kv.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify(first));
    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'codeflare.example.com');
    await setBucketName(host, 'codeflare-test');
    expect(JSON.parse(host.envVars.CODEFLARE_MCP_PORTALS_JSON)).toEqual(first);
    expect(host.envVars.CODEFLARE_MCP_CALLBACK_ORIGIN).toBeUndefined();

    const next = [{ name: 'second', url: 'https://second.example.com/mcp' }];
    await kv.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify(next));
    await setBucketName(host, 'codeflare-test');
    expect(JSON.parse(host.envVars.CODEFLARE_MCP_PORTALS_JSON)).toEqual(next);

    await kv.put(SETUP_KEYS.CUSTOM_DOMAIN, 'invalid.example/path');
    await setBucketName(host, 'codeflare-test');
    expect(host.envVars.CODEFLARE_MCP_CALLBACK_ORIGIN).toBeUndefined();

    await kv.put(SETUP_KEYS.MCP_PORTALS, '[]');
    await setBucketName(host, 'codeflare-test');
    expect(host.envVars.CODEFLARE_MCP_PORTALS_JSON).toBeUndefined();
  });

  it('emits the immutable terminal mode', () => {
    const classic = buildEnvVars(baseState(), baseEnv);
    const herdrState = baseState();
    herdrState._terminalMode = 'herdr';
    expect(classic.CODEFLARE_TERMINAL_MODE).toBe('classic');
    expect(buildEnvVars(herdrState, baseEnv).CODEFLARE_TERMINAL_MODE).toBe('herdr');
  });

  it('REQ-IDE-048 AC3: emits the immutable session workspace', () => {
    const terminalVars = buildEnvVars(baseState(), baseEnv);
    const vscodeState = baseState();
    vscodeState._sessionWorkspace = 'vscode';

    expect(terminalVars.CODEFLARE_SESSION_WORKSPACE).toBe('terminal');
    expect(buildEnvVars(vscodeState, baseEnv).CODEFLARE_SESSION_WORKSPACE).toBe('vscode');
  });

  it('does not affect other env vars (regression guard)', () => {
    const state = baseState();
    (state as unknown as { _userTimezone: string | null })._userTimezone = 'Europe/Zurich';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.R2_BUCKET_NAME).toBe('codeflare-test');
    expect(vars.CONTAINER_AUTH_TOKEN).toBe('tok');
    expect(vars.SESSION_ID).toBe('sid-abcdef12');
  });

  // REQ-AGENT-031 AC1: provider keys reach the container ONLY under the
  // CODEFLARE_ namespace, so coding agents (Pi, opencode, antigravity) cannot
  // auto-detect them as their own credentials and silently bill the user's API
  // account. entrypoint.sh maps them back to the bare names solely inside the
  // consult-llm MCP server's scoped env block.
  it('REQ-AGENT-031 AC1: emits CODEFLARE_OPENAI_API_KEY / CODEFLARE_GEMINI_API_KEY when keys are set', () => {
    const state = baseState();
    const s = state as unknown as { _openaiApiKey: string | null; _geminiApiKey: string | null };
    s._openaiApiKey = 'sk-openai';
    s._geminiApiKey = 'gm-gemini';
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.CODEFLARE_OPENAI_API_KEY).toBe('sk-openai');
    expect(vars.CODEFLARE_GEMINI_API_KEY).toBe('gm-gemini');
  });

  // The whole point of the namespace: the bare provider env names must NEVER
  // appear in the container's global env. That auto-detect was the drain that
  // exhausted the user's OpenAI quota when Pi grabbed OPENAI_API_KEY.
  it('REQ-AGENT-031 AC1 regression: never emits bare OPENAI_API_KEY / GEMINI_API_KEY into the global env', () => {
    const state = baseState();
    const s = state as unknown as { _openaiApiKey: string | null; _geminiApiKey: string | null };
    s._openaiApiKey = 'sk-openai';
    s._geminiApiKey = 'gm-gemini';
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.OPENAI_API_KEY).toBeUndefined();
    expect(vars.GEMINI_API_KEY).toBeUndefined();
  });

  it('REQ-AGENT-031 AC1: omits the LLM keys entirely when unset', () => {
    const state = baseState();
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
    expect(vars.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
  });

  // REQ-AGENT-118 AC1: enterprise mode routes models through the AI Gateway BYOK;
  // per-user LLM keys do not exist there, so NEITHER the namespaced nor the bare
  // names are injected even when keys somehow remain in DO state.
  it('REQ-AGENT-118 AC1: injects no LLM keys in enterprise mode', () => {
    const state = baseState();
    const s = state as unknown as { _openaiApiKey: string | null; _geminiApiKey: string | null };
    s._openaiApiKey = 'sk-openai';
    s._geminiApiKey = 'gm-gemini';
    const enterpriseEnv = { ENTERPRISE_MODE: 'active' } as unknown as Env;
    const vars = buildEnvVars(state, enterpriseEnv) as Record<string, string | undefined>;
    expect(vars.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
    expect(vars.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
    expect(vars.OPENAI_API_KEY).toBeUndefined();
    expect(vars.GEMINI_API_KEY).toBeUndefined();
    expect(vars.ENTERPRISE_MODE).toBe('active');
  });

  it('REQ-SETUP-014 AC7: never emits managed repository credentials into the container environment', () => {
    const state = baseState() as unknown as ContainerEnvState & { _managedRepositoryToken: string };
    state._managedRepositoryToken = 'github_pat_container_forbidden';
    const env = { MANAGED_REPOSITORY_TOKEN: 'github_pat_env_forbidden' } as unknown as Env;

    const vars = buildEnvVars(state, env);

    expect(JSON.stringify(vars)).not.toContain('github_pat_');
    expect(vars).not.toHaveProperty('MANAGED_REPOSITORY_TOKEN');
  });

  // REQ-SEC-005 AC3: ENCRYPTION_KEY is forwarded from Worker -> DO state ->
  // container env var so entrypoint create_rclone_config can append the
  // sse_customer_key_base64 / sse_customer_algorithm lines.
  it('REQ-SEC-005 AC3: emits ENCRYPTION_KEY when state._encryptionKey is set', () => {
    const state = baseState();
    (state as unknown as { _encryptionKey: string | null })._encryptionKey =
      'YXNkZmFzZGZhc2RmYXNkZmFzZGZhc2RmYXNkZg==';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.ENCRYPTION_KEY).toBe('YXNkZmFzZGZhc2RmYXNkZmFzZGZhc2RmYXNkZg==');
  });

  // REQ-SEC-005 AC7: when no ENCRYPTION_KEY is set, R2 operations proceed
  // without SSE-C headers (no code path changes). Verified at the env-var
  // boundary: omitted entirely rather than emitted empty.
  it('REQ-SEC-005 AC7: omits ENCRYPTION_KEY when state._encryptionKey is null', () => {
    const state = baseState();
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.ENCRYPTION_KEY).toBeUndefined();
  });

  // REQ-GITHUB-004: the session clone directive flows DO state -> container env.
  // entrypoint.sh clones GIT_CLONE_REPO (with optional GIT_CLONE_REF) at start.
  it('REQ-GITHUB-004: emits GIT_CLONE_REPO when state._gitCloneRepo is set', () => {
    const state = baseState();
    (state as unknown as { _gitCloneRepo: string | null })._gitCloneRepo = 'octo/repo';
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.GIT_CLONE_REPO).toBe('octo/repo');
  });

  it('REQ-GITHUB-004: emits GIT_CLONE_REF when state._gitCloneRef is set', () => {
    const state = baseState();
    const s = state as unknown as { _gitCloneRepo: string | null; _gitCloneRef: string | null };
    s._gitCloneRepo = 'octo/repo';
    s._gitCloneRef = 'develop';
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.GIT_CLONE_REPO).toBe('octo/repo');
    expect(vars.GIT_CLONE_REF).toBe('develop');
  });

  it('REQ-GITHUB-004: omits both GIT_CLONE vars when unset', () => {
    const state = baseState();
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.GIT_CLONE_REPO).toBeUndefined();
    expect(vars.GIT_CLONE_REF).toBeUndefined();
  });

  it('REQ-GITHUB-004: omits GIT_CLONE_REF when only the repo is set', () => {
    const state = baseState();
    (state as unknown as { _gitCloneRepo: string | null })._gitCloneRepo = 'octo/repo';
    const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
    expect(vars.GIT_CLONE_REPO).toBe('octo/repo');
    expect(vars.GIT_CLONE_REF).toBeUndefined();
  });

  // CF-063 / REQ-AGENT-029 AC2: deploy credentials (GitHub + Cloudflare) are
  // forwarded from DO state to the container env vars when set, and OMITTED
  // (not emitted empty) when cleared to null so a revoked credential is unset
  // in the container rather than left stale.
  // @test buildEnvVars emits GH_TOKEN when state._githubToken is set
  // @test buildEnvVars emits CLOUDFLARE_API_TOKEN when state._cloudflareApiToken is set
  // @test buildEnvVars emits CLOUDFLARE_ACCOUNT_ID when state._cloudflareAccountId is set
  it('CF-063: emits GH_TOKEN / CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID when deploy creds are set', () => {
    const state = baseState();
    const s = state as unknown as {
      _githubToken: string | null;
      _cloudflareApiToken: string | null;
      _cloudflareAccountId: string | null;
    };
    s._githubToken = 'ghp_token';
    s._cloudflareApiToken = 'cf_api_token';
    s._cloudflareAccountId = 'cf_account_id';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.GH_TOKEN).toBe('ghp_token');
    expect(vars.CLOUDFLARE_API_TOKEN).toBe('cf_api_token');
    expect(vars.CLOUDFLARE_ACCOUNT_ID).toBe('cf_account_id');
  });

  // @test buildEnvVars omits GH_TOKEN when state._githubToken is null
  // @test buildEnvVars omits CLOUDFLARE_API_TOKEN when state._cloudflareApiToken is null
  // @test buildEnvVars omits CLOUDFLARE_ACCOUNT_ID when state._cloudflareAccountId is null
  it('CF-063: omits GH_TOKEN / CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID when deploy creds are null', () => {
    const state = baseState();
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.GH_TOKEN).toBeUndefined();
    expect(vars.CLOUDFLARE_API_TOKEN).toBeUndefined();
    expect(vars.CLOUDFLARE_ACCOUNT_ID).toBeUndefined();
  });

  // REQ-GITHUB-003: the real GitHub token must never enter an enterprise container.
  // @test buildEnvVars emits a placeholder GH_TOKEN (not the real token) in enterprise mode
  it('REQ-GITHUB-003 / REQ-GITHUB-006: emits a NON-SECRET placeholder GH_TOKEN in enterprise mode (real token never enters the container)', () => {
    const state = baseState();
    (state as unknown as { _githubToken: string | null })._githubToken = 'gho_real_secret';
    const vars = buildEnvVars(state, { ENTERPRISE_MODE: 'active' } as Env);
    expect(vars.GH_TOKEN).toBe(ENTERPRISE_GH_TOKEN_PLACEHOLDER);
    expect(vars.GH_TOKEN).not.toBe('gho_real_secret');
  });

  // @test buildEnvVars emits the real GH_TOKEN verbatim in non-enterprise mode (byte-identical to today)
  it('REQ-GITHUB-003 / REQ-GITHUB-006: emits the real GH_TOKEN unchanged in non-enterprise mode', () => {
    const state = baseState();
    (state as unknown as { _githubToken: string | null })._githubToken = 'gho_real_secret';
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.GH_TOKEN).toBe('gho_real_secret');
  });

  // @test buildEnvVars omits GH_TOKEN entirely (no placeholder) in enterprise when not connected
  it('REQ-GITHUB-003: omits GH_TOKEN entirely in enterprise mode when not connected (no token to inject)', () => {
    const vars = buildEnvVars(baseState(), { ENTERPRISE_MODE: 'active' } as Env);
    expect('GH_TOKEN' in vars).toBe(false);
  });

  // REQ-ENTERPRISE-016: when strict Gateway egress is active the real R2 key must NEVER
  // enter the container — the R2_* names get a non-secret placeholder; the EgressController
  // strips it and re-signs with the Worker-held user-scoped key at the R2 boundary. (The AWS_*-named
  // duplicates are no longer emitted in any mode — they had no consumer; see the secret-
  // hygiene tests in container-env-llm.test.ts.)
  it('REQ-ENTERPRISE-016: emits a NON-SECRET placeholder R2 key when _strictEgress is true (real key never enters the container); no AWS_*', () => {
    const state = baseState();
    (state as unknown as { _strictEgress: boolean })._strictEgress = true;
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.R2_ACCESS_KEY_ID).toBe(ENTERPRISE_R2_KEY_PLACEHOLDER);
    expect(vars.R2_SECRET_ACCESS_KEY).toBe(ENTERPRISE_R2_KEY_PLACEHOLDER);
    // The real key from DO state is NOT emitted; the AWS_* names are gone entirely.
    expect(vars.R2_ACCESS_KEY_ID).not.toBe('AK');
    expect(vars.R2_SECRET_ACCESS_KEY).not.toBe('SK');
    expect('AWS_ACCESS_KEY_ID' in vars).toBe(false);
    expect('AWS_SECRET_ACCESS_KEY' in vars).toBe(false);
    // Non-secret endpoint/account stay real (rclone still targets the right bucket).
    expect(vars.R2_ACCOUNT_ID).toBe('acc');
    expect(vars.R2_ENDPOINT).toBe('https://r2.test');
  });

  // @test buildEnvVars emits the real R2 key verbatim when strict egress is off (byte-identical to today), no AWS_*
  it('REQ-ENTERPRISE-016: emits the real R2 key verbatim when _strictEgress is falsy (strict-off unchanged); no AWS_*', () => {
    const vars = buildEnvVars(baseState(), baseEnv);
    expect(vars.R2_ACCESS_KEY_ID).toBe('AK');
    expect(vars.R2_SECRET_ACCESS_KEY).toBe('SK');
    expect(vars.R2_ACCESS_KEY_ID).not.toBe(ENTERPRISE_R2_KEY_PLACEHOLDER);
    expect('AWS_ACCESS_KEY_ID' in vars).toBe(false);
    expect('AWS_SECRET_ACCESS_KEY' in vars).toBe(false);
  });
});

// Regression test for the entry-point destructure: handleSetBucketName at
// container/index.ts forwards r2Creds (including userTimezone) to
// applyBucketName, which must persist + write the state field. The
// original PR #390 wired everything except this destructure, so the field
// was silently dropped and USER_TIMEZONE always emitted empty in
// production. Both code paths (first-time setBucketName via applyBucketName,
// and subsequent wakes via applyPrefsOnRestart) are exercised here.
describe('applyBucketName / applyPrefsOnRestart propagate userTimezone (REQ-SESSION-016 AC3 wiring regression) / REQ-AGENT-029 (container env vars contract)', () => {
  function makeStorage() {
    const writes: Record<string, unknown> = {};
    return {
      writes,
      storage: {
        put: async (key: string, value: unknown) => {
          writes[key] = value;
        },
      },
    };
  }

  it('REQ-ENTERPRISE-089: bucket configuration persists native source and warm source-only changes regenerate startup hints', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();
    const env = { ENTERPRISE_MODE: 'active' } as Env;
    await applyBucketName(state, 'codeflare-test', env, storage, {
      routeCatalog: ['development'], defaultRoute: 'development', defaultReasoning: 'medium',
      allowPersonalPiProviders: true, piDefaultSource: 'pi-native',
    });
    expect(writes.piDefaultSource).toBe('pi-native');
    expect(buildEnvVars(state, env).ENTERPRISE_PI_DEFAULT_SOURCE).toBe('pi-native');
    expect(buildEnvVars(state, {} as Env)).not.toHaveProperty('ENTERPRISE_PI_DEFAULT_SOURCE');
    expect(await applyPrefsOnRestart(state, storage, { piDefaultSource: 'managed' })).toBe(true);
    expect(writes.piDefaultSource).toBe('managed');
    expect(buildEnvVars(state, env)).not.toHaveProperty('ENTERPRISE_PI_DEFAULT_SOURCE');
    expect(buildEnvVars(state, env).ENTERPRISE_PI_PERSONAL_PROVIDERS).toBe('true');
    expect(buildEnvVars(state, env).ENTERPRISE_DEFAULT_ROUTE).toBe('development');
    expect(buildEnvVars(state, env).ENTERPRISE_DEFAULT_REASONING).toBe('medium');
    expect(await applyPrefsOnRestart(state, storage, { piDefaultSource: 'pi-native' })).toBe(true);
    expect(await applyPrefsOnRestart(state, storage, { allowPersonalPiProviders: false })).toBe(true);
    expect(writes.piDefaultSource).toBe('pi-native');
    expect(buildEnvVars(state, env).ENTERPRISE_PI_DEFAULT_SOURCE).toBe('pi-native');
    expect(buildEnvVars(state, env)).not.toHaveProperty('ENTERPRISE_PI_PERSONAL_PROVIDERS');
    // A legacy authoritative catalog snapshot resets source to managed, not stale native.
    await applyBucketName(state, 'codeflare-test', env, storage, { routeCatalog: ['development'] });
    expect(writes.piDefaultSource).toBe('managed');
    expect(buildEnvVars(state, env)).not.toHaveProperty('ENTERPRISE_PI_DEFAULT_SOURCE');
  });

  it('REQ-ENTERPRISE-083: publishes and revokes opaque native cache capabilities on restart', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();
    const handles = ['cf-native-11111111-1111-4111-8111-111111111111'];
    expect(await applyPrefsOnRestart(state, storage, { promptCacheTargets: handles })).toBe(true);
    expect(writes.promptCacheTargets).toEqual(handles);
    expect(buildEnvVars(state, { ENTERPRISE_MODE: 'active' } as Env).ENTERPRISE_PROMPT_CACHE_TARGETS).toBe(JSON.stringify(handles));
    expect(buildEnvVars(state, {} as Env)).not.toHaveProperty('ENTERPRISE_PROMPT_CACHE_TARGETS');
    expect(await applyPrefsOnRestart(state, storage, { promptCacheTargets: [...handles] })).toBe(false);
    expect(await applyPrefsOnRestart(state, storage, { promptCacheTargets: [] })).toBe(true);
    expect(writes.promptCacheTargets).toEqual([]);
    expect(buildEnvVars(state, { ENTERPRISE_MODE: 'active' } as Env).ENTERPRISE_PROMPT_CACHE_TARGETS).toBe('[]');
  });

  it('applyBucketName binds a validated session identity before container configuration', async () => {
    const state = baseState();
    state._sessionId = null;
    const { writes, storage } = makeStorage();

    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { sessionId: 'gate1a1b2c3d4e5f6a7b8' });

    expect(state._sessionId).toBe('gate1a1b2c3d4e5f6a7b8');
    expect(writes._sessionId).toBe('gate1a1b2c3d4e5f6a7b8');
  });

  it('applyBucketName persists trusted operator identity and routes for environment serialization', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();
    const routes = {
      userEmail: 'owner@example.test', userGroups: ['engineering'],
      routeCatalog: ['Development'], defaultRoute: 'Development', defaultReasoning: 'high',
      routeContextWindows: { Development: 256_000 }, routeReasoningLevels: { Development: ['off', 'high'] },
      modelDisplayNames: { Development: 'Development' }, promptCacheTargets: [],
    };

    await applyBucketName(state, 'codeflare-test', baseEnv, storage, routes);

    expect(writes).toMatchObject(routes);
    expect(buildEnvVars(state, { ENTERPRISE_MODE: 'active' } as Env)).toMatchObject({
      ENTERPRISE_ROUTE_CATALOG: '["Development"]', ENTERPRISE_DEFAULT_ROUTE: 'Development',
      ENTERPRISE_DEFAULT_REASONING: 'high', ENTERPRISE_ROUTE_CONTEXT_WINDOWS: '{"Development":256000}',
      ENTERPRISE_ROUTE_REASONING_LEVELS: '{"Development":["off","high"]}',
      ENTERPRISE_MODEL_DISPLAY_NAMES: '{"Development":"Development"}', ENTERPRISE_PROMPT_CACHE_TARGETS: '[]',
    });
  });

  it.each(['Uppercase1', 'abcd-1234', 'abcdefg', 'a'.repeat(25)])(
    'applyBucketName rejects non-canonical session identity %s before mutating container state', async sessionId => {
      const state = baseState();
      state._sessionId = null;
      const { writes, storage } = makeStorage();

      await expect(applyBucketName(state, 'codeflare-test', baseEnv, storage, { sessionId }))
        .rejects.toThrow('Invalid session identity');

      expect(state._sessionId).toBeNull();
      expect(writes).toEqual({});
    },
  );

  it('applyBucketName persists userTimezone into both state and storage', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, {
      userTimezone: 'Europe/Zurich',
    });
    expect((state as unknown as { _userTimezone: string | null })._userTimezone).toBe('Europe/Zurich');
    expect(writes.userTimezone).toBe('Europe/Zurich');
  });

  it('applyBucketName leaves userTimezone untouched when omitted', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, {});
    expect((state as unknown as { _userTimezone: string | null })._userTimezone).toBeNull();
    expect(writes.userTimezone).toBeUndefined();
  });

  it('applyPrefsOnRestart updates userTimezone on wake when value changes', async () => {
    const state = baseState();
    (state as unknown as { _userTimezone: string | null })._userTimezone = 'UTC';
    const { writes, storage } = makeStorage();
    const changed = await applyPrefsOnRestart(state, storage, {
      userTimezone: 'America/New_York',
    });
    expect(changed).toBe(true);
    expect((state as unknown as { _userTimezone: string | null })._userTimezone).toBe('America/New_York');
    expect(writes.userTimezone).toBe('America/New_York');
  });

  it('applyPrefsOnRestart is a no-op when userTimezone unchanged', async () => {
    const state = baseState();
    (state as unknown as { _userTimezone: string | null })._userTimezone = 'Europe/Zurich';
    const { writes, storage } = makeStorage();
    const changed = await applyPrefsOnRestart(state, storage, {
      userTimezone: 'Europe/Zurich',
    });
    expect(changed).toBe(false);
    expect(writes.userTimezone).toBeUndefined();
  });

  it('REQ-IDE-048 AC3: persists workspace on first configuration', async () => {
    const state = baseState();
    const { writes, storage } = makeStorage();

    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { sessionWorkspace: 'vscode' });

    expect(state._sessionWorkspace).toBe('vscode');
    expect(writes.sessionWorkspace).toBe('vscode');
  });

  it('REQ-IDE-048 AC3: replaces stale workspace state on restart', async () => {
    const state = baseState();
    state._sessionWorkspace = 'vscode';
    const { writes, storage } = makeStorage();

    const changed = await applyPrefsOnRestart(state, storage, { sessionWorkspace: 'terminal' });

    expect(changed).toBe(true);
    expect(state._sessionWorkspace).toBe('terminal');
    expect(writes.sessionWorkspace).toBe('terminal');
  });

  // REQ-ENTERPRISE-004 (revised): userGroups restart compare uses JSON.stringify
  // value equality. A reference !== compare on arrays is ALWAYS true, so it would
  // re-write storage every restart even when the membership is unchanged.
  it('does NOT re-write userGroups storage on restart when the list is value-equal (different array reference)', async () => {
    const state = baseState();
    (state as unknown as { _userGroups: string[] })._userGroups = ['a', 'b'];
    const { writes, storage } = makeStorage();
    await applyPrefsOnRestart(state, storage, { userGroups: ['a', 'b'] }); // fresh array, same value
    expect(writes.userGroups).toBeUndefined();
  });

  it('re-writes userGroups storage on restart when the list value changed', async () => {
    const state = baseState();
    (state as unknown as { _userGroups: string[] })._userGroups = ['a'];
    const { writes, storage } = makeStorage();
    await applyPrefsOnRestart(state, storage, { userGroups: ['a', 'b'] });
    expect(writes.userGroups).toEqual(['a', 'b']);
    expect((state as unknown as { _userGroups: string[] })._userGroups).toEqual(['a', 'b']);
  });

  // REQ-ENTERPRISE-018 (Governed Mode): the container learns the bucket's R2 SSE-C
  // regime via R2_SSE_DISABLED, emitted iff _r2SseDisabled is set. entrypoint.sh
  // keys off it to drop SSE-C from rclone.conf and re-enable checksums.
  describe('remote curation release transport', () => {
    it('emits the active flag and exact release and manifest digests together and clears them when inactive', () => {
      const releaseDigest = 'd'.repeat(64);
      const manifestDigest = 'e'.repeat(64);
      const active = {
        ...baseState(),
        _remoteCurationActive: true,
        _remoteCurationReleaseDigest: releaseDigest,
        _remoteCurationManifestDigest: manifestDigest,
      };
      const inactive = {
        ...baseState(),
        _remoteCurationActive: false,
        _remoteCurationReleaseDigest: null,
        _remoteCurationManifestDigest: null,
      };

      expect(buildEnvVars(active, baseEnv)).toEqual(expect.objectContaining({
        REMOTE_CURATION_ACTIVE: 'true',
        REMOTE_CURATION_RELEASE_DIGEST: releaseDigest,
        REMOTE_CURATION_MANIFEST_DIGEST: manifestDigest,
      }));
      expect('REMOTE_CURATION_ACTIVE' in buildEnvVars(inactive, baseEnv)).toBe(false);
      expect('REMOTE_CURATION_RELEASE_DIGEST' in buildEnvVars(inactive, baseEnv)).toBe(false);
      expect('REMOTE_CURATION_MANIFEST_DIGEST' in buildEnvVars(inactive, baseEnv)).toBe(false);
    });

    it('assigns exact release and manifest digests on first bucket configuration', async () => {
      const state = baseState();
      const { storage } = makeStorage();
      const releaseDigest = 'd'.repeat(64);
      const manifestDigest = 'e'.repeat(64);

      await applyBucketName(state, 'codeflare-test', baseEnv, storage, {
        remoteCurationActive: true,
        remoteCurationReleaseDigest: releaseDigest,
        remoteCurationManifestDigest: manifestDigest,
      });

      expect(buildEnvVars(state, baseEnv)).toEqual(expect.objectContaining({
        REMOTE_CURATION_ACTIVE: 'true',
        REMOTE_CURATION_RELEASE_DIGEST: releaseDigest,
        REMOTE_CURATION_MANIFEST_DIGEST: manifestDigest,
      }));
    });

    it('updates exact digests on warm restart and clears them when curation becomes inactive', async () => {
      const state = {
        ...baseState(),
        _remoteCurationActive: true,
        _remoteCurationReleaseDigest: 'a'.repeat(64),
        _remoteCurationManifestDigest: 'b'.repeat(64),
      };
      const { storage } = makeStorage();
      const nextReleaseDigest = 'd'.repeat(64);
      const nextManifestDigest = 'e'.repeat(64);

      expect(await applyPrefsOnRestart(state, storage, {
        remoteCurationActive: true,
        remoteCurationReleaseDigest: nextReleaseDigest,
        remoteCurationManifestDigest: nextManifestDigest,
      })).toBe(true);
      expect(buildEnvVars(state, baseEnv)).toEqual(expect.objectContaining({
        REMOTE_CURATION_RELEASE_DIGEST: nextReleaseDigest,
        REMOTE_CURATION_MANIFEST_DIGEST: nextManifestDigest,
      }));

      expect(await applyPrefsOnRestart(state, storage, {
        remoteCurationActive: false,
        remoteCurationReleaseDigest: null,
        remoteCurationManifestDigest: null,
      })).toBe(true);
      expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('REMOTE_CURATION_ACTIVE');
      expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('REMOTE_CURATION_RELEASE_DIGEST');
      expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('REMOTE_CURATION_MANIFEST_DIGEST');
    });
  });

  describe('REQ-ENTERPRISE-027 managed-resource identity', () => {
    it('emits protected identity without exposing Worker-held scoped credentials', () => {
      const vars = buildEnvVars({
        ...baseState(),
        _strictEgress: true,
        _remoteCurationActive: true,
        _remoteCurationReleaseDigest: 'd'.repeat(64),
        _managedResourcePolicy: 'exclusive',
        _managedResourcePathsDigest: 'e'.repeat(64),
        _r2AccessKeyId: 'real-access',
        _r2SecretAccessKey: 'real-secret',
      }, { ...baseEnv, ENTERPRISE_MODE: 'active' } as Env);

      expect(vars).toMatchObject({
        MANAGED_RESOURCE_POLICY: 'exclusive',
        REMOTE_CURATION_RELEASE_DIGEST: 'd'.repeat(64),
        MANAGED_RESOURCE_PATHS_DIGEST: 'e'.repeat(64),
      });
      expect(vars.R2_ACCESS_KEY_ID).not.toBe('real-access');
      expect(vars.R2_SECRET_ACCESS_KEY).not.toBe('real-secret');
    });

    it('clears protected state and env on an explicit mutable warm reset', async () => {
      const state = {
        ...baseState(),
        _remoteCurationActive: true,
        _remoteCurationReleaseDigest: 'd'.repeat(64),
        _managedResourcePolicy: 'immutable' as const,
        _managedResourcePathsDigest: 'e'.repeat(64),
      };
      const { storage } = makeStorage();

      expect(await applyPrefsOnRestart(state, storage, {
        managedResourcePolicy: 'mutable',
        managedResourcePathsDigest: null,
      })).toBe(true);

      expect(state._remoteCurationReleaseDigest).toBe('d'.repeat(64));
      expect(state._managedResourcePolicy).toBe('mutable');
      expect(state._managedResourcePathsDigest).toBeNull();
      expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('MANAGED_RESOURCE_POLICY');
      expect(buildEnvVars(state, baseEnv)).toHaveProperty('REMOTE_CURATION_RELEASE_DIGEST', 'd'.repeat(64));
      expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('MANAGED_RESOURCE_PATHS_DIGEST');
    });
  });

  describe('R2_SSE_DISABLED (REQ-ENTERPRISE-018)', () => {
    it('emits R2_SSE_DISABLED=true when _r2SseDisabled is set', () => {
      const state = baseState();
      (state as unknown as { _r2SseDisabled: boolean })._r2SseDisabled = true;
      const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
      expect(vars.R2_SSE_DISABLED).toBe('true');
    });

    it('omits R2_SSE_DISABLED when _r2SseDisabled is false', () => {
      const state = baseState();
      (state as unknown as { _r2SseDisabled: boolean })._r2SseDisabled = false;
      const vars = buildEnvVars(state, baseEnv) as Record<string, string | undefined>;
      expect(vars.R2_SSE_DISABLED).toBeUndefined();
    });

    it('omits R2_SSE_DISABLED when _r2SseDisabled is unset (default container env)', () => {
      const vars = buildEnvVars(baseState(), baseEnv) as Record<string, string | undefined>;
      expect(vars.R2_SSE_DISABLED).toBeUndefined();
    });

    it('applyBucketName sets _r2SseDisabled from the body', async () => {
      const state = baseState();
      const { storage } = makeStorage();
      await applyBucketName(state, 'codeflare-test', baseEnv, storage, { r2SseDisabled: true });
      expect((state as unknown as { _r2SseDisabled: boolean })._r2SseDisabled).toBe(true);
    });

    it('applyBucketName defaults _r2SseDisabled to false when the body omits it', async () => {
      const state = baseState();
      const { storage } = makeStorage();
      await applyBucketName(state, 'codeflare-test', baseEnv, storage, {});
      expect((state as unknown as { _r2SseDisabled: boolean })._r2SseDisabled).toBe(false);
    });

    it('applyPrefsOnRestart flips _r2SseDisabled both directions and regenerates env', async () => {
      const state = baseState();
      const s = state as unknown as { _r2SseDisabled: boolean };
      const { storage } = makeStorage();

      const onChanged = await applyPrefsOnRestart(state, storage, { r2SseDisabled: true });
      expect(onChanged).toBe(true);
      expect(s._r2SseDisabled).toBe(true);

      // Turning Governed Mode OFF on a warm DO must reset the stale state.
      const offChanged = await applyPrefsOnRestart(state, storage, { r2SseDisabled: false });
      expect(offChanged).toBe(true);
      expect(s._r2SseDisabled).toBe(false);
    });

    it('applyPrefsOnRestart is a no-op for r2SseDisabled when unchanged', async () => {
      const state = baseState();
      (state as unknown as { _r2SseDisabled: boolean })._r2SseDisabled = true;
      const { storage } = makeStorage();
      const changed = await applyPrefsOnRestart(state, storage, { r2SseDisabled: true });
      expect(changed).toBe(false);
    });
  });
});

// An omitted partial update is not a fresh authoritative absence.
describe('REQ-AGENT-031 AC1: warm credential revocation', () => {
  it('clears freshly absent consult keys without persisting them or changing other authority', async () => {
    const state = baseState();
    state._openaiApiKey = 'old-openai'; state._geminiApiKey = 'old-gemini';
    state._githubToken = 'keep-github'; state._encryptionKey = 'immutable-key';
    const writes: Record<string, unknown> = {};
    const storage = { put: async (key: string, value: unknown) => { writes[key] = value; } };
    await applyPrefsOnRestart(state, storage, {});
    expect(buildEnvVars(state, baseEnv).CODEFLARE_OPENAI_API_KEY).toBe('old-openai');
    await applyPrefsOnRestart(state, storage, { openaiApiKey: null, geminiApiKey: null });
    const vars = buildEnvVars(state, baseEnv);
    expect(vars.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
    expect(vars.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
    expect(vars.OPENAI_API_KEY).toBeUndefined(); expect(vars.GEMINI_API_KEY).toBeUndefined();
    expect(state._githubToken).toBe('keep-github'); expect(state._encryptionKey).toBe('immutable-key');
    expect(writes).not.toHaveProperty('openaiApiKey'); expect(writes).not.toHaveProperty('geminiApiKey');
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { openaiApiKey: 'replacement' });
    expect(buildEnvVars(state, baseEnv).CODEFLARE_OPENAI_API_KEY).toBe('replacement');
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { openaiApiKey: null });
    expect(buildEnvVars(state, baseEnv).CODEFLARE_OPENAI_API_KEY).toBeUndefined();
  });
});

// Exercise the same Browser -> OAuth -> env projection used by session startup.
// An owner connection is a Worker-held integration, not the admin Browser marker.
describe('REQ-BROWSER-008/REQ-AGENT-078: Enterprise startup with a connected owner', () => {
  it.each([
    { configuredBrowser: true, expired: false },
    { configuredBrowser: true, expired: true },
    { configuredBrowser: false, expired: false },
    { configuredBrowser: false, expired: true },
  ])('keeps Browser env and owner grant separate: %j', async ({ configuredBrowser, expired }) => {
    const kv = createMockKV();
    const env = withDeployCredentialOwner(kv as unknown as Env['KV'], { ENTERPRISE_MODE: 'active' });
    if (configuredBrowser) {
      kv._set(SETUP_KEYS.BROWSER_RENDER_TOKEN, { token: 'admin-browser-secret' });
      kv._store.set(SETUP_KEYS.BROWSER_RENDER_ACCOUNT_ID, 'admin-browser-account');
    }
    // Configuring the OAuth client must not turn Browser startup into an owner
    // grant refresh; refresh happens only at that integration's API boundary.
    kv._store.set(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'configured-client');
    kv._set(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, { secret: 'configured-client-secret' });
    await storeCloudflareConnection(env, 'codeflare-test', {
      accessToken: 'worker-held-owner-token', source: 'oauth', refreshToken: 'worker-held-refresh-token',
      expiresAt: Date.now() + (expired ? -60_000 : 3_600_000), accountId: 'owner-account',
    });
    const ownerKeys = await readDeployCredentials(env, 'codeflare-test', null);
    expect(ownerKeys).toMatchObject({
      cloudflareApiToken: 'worker-held-owner-token', cloudflareAccountId: 'owner-account',
    });
    const outgoing: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      outgoing.push(input instanceof Request ? input.url : String(input));
      return Response.json({ access_token: 'refreshed-owner-secret', refresh_token: 'rotated-owner-refresh', expires_in: 3600 });
    });
    try {
      const browserKeys = await applyEnterpriseBrowserToken(env, ownerKeys, null);
      const effectiveKeys = await applyCloudflareOAuthToken(env, browserKeys, 'codeflare-test');
      const state = baseState();
      state._cloudflareApiToken = effectiveKeys?.cloudflareApiToken ?? null;
      state._cloudflareAccountId = effectiveKeys?.cloudflareAccountId ?? null;
      const vars = buildEnvVars(state, env);
      expect(vars.CLOUDFLARE_API_TOKEN).toBe(configuredBrowser ? 'codeflare-enterprise' : undefined);
      expect(vars.CLOUDFLARE_ACCOUNT_ID).toBe(configuredBrowser ? 'admin-browser-account' : undefined);
      expect(Object.values(vars)).not.toContain('worker-held-owner-token');
      expect(Object.values(vars)).not.toContain('worker-held-refresh-token');
      expect(Object.values(vars)).not.toContain('admin-browser-secret');
      expect(Object.values(vars)).not.toContain('refreshed-owner-secret');
      expect(outgoing).toEqual([]);
      expect(await readDeployCredentials(env, 'codeflare-test', null)).toEqual(ownerKeys);
    } finally { fetchSpy.mockRestore(); }
  });
});

// Assert the startup environment, not the receiver's private assignments.
describe('REQ-AGENT-029: independent selected OAuth account environment', () => {
  const browserAccountA = 'a'.repeat(32);
  const oauthAccountB = 'b'.repeat(32);
  const oauthAccountC = 'c'.repeat(32);
  const storage = { put: async (_key: string, _value: unknown) => undefined };
  // Keep the test batch type-compatible with the old receiver while exercising
  // the additive transport member, which old runtime code currently ignores.
  function selection(cloudflareOauthAccountId: string | null): Parameters<typeof applyPrefsOnRestart>[2]
    & { cloudflareOauthAccountId: string | null } {
    return { cloudflareOauthAccountId };
  }
  const browserCreds = {
    cloudflareAccountId: browserAccountA,
    cloudflareApiToken: ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER,
  };

  it.each([false, true])('initial assignment emits B independently of browser A (Enterprise=%s)', async enterprise => {
    const env = enterprise ? { ENTERPRISE_MODE: 'active' } as Env : baseEnv;
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', env, storage, {
      ...browserCreds, ...selection(oauthAccountB), githubToken: 'synthetic-github-token',
    });
    const vars = buildEnvVars(state, env);
    expect(vars).toMatchObject({
      CLOUDFLARE_OAUTH_ACCOUNT_ID: oauthAccountB,
      CLOUDFLARE_ACCOUNT_ID: browserAccountA,
      CLOUDFLARE_API_TOKEN: ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER,
      GH_TOKEN: enterprise ? ENTERPRISE_GH_TOKEN_PLACEHOLDER : 'synthetic-github-token',
      R2_BUCKET_NAME: 'codeflare-test', R2_ACCESS_KEY_ID: 'AK', R2_SECRET_ACCESS_KEY: 'SK',
    });
  });

  it.each([false, true])('restart assigns B, changes only the selection to C, and clears it with null (Enterprise=%s)', async enterprise => {
    const env = enterprise ? { ENTERPRISE_MODE: 'active' } as Env : baseEnv;
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', env, storage, browserCreds);
    expect(await applyPrefsOnRestart(state, storage, selection(oauthAccountB))).toBe(true);
    expect(buildEnvVars(state, env).CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountB);
    expect(await applyPrefsOnRestart(state, storage, selection(oauthAccountC))).toBe(true);
    expect(buildEnvVars(state, env).CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountC);
    expect(await applyPrefsOnRestart(state, storage, selection(null))).toBe(true);
    const vars = buildEnvVars(state, env);
    expect(vars).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    expect(vars).toMatchObject({
      CLOUDFLARE_ACCOUNT_ID: browserAccountA, CLOUDFLARE_API_TOKEN: ENTERPRISE_BROWSER_TOKEN_PLACEHOLDER,
    });
  });

  it('partial omitted restart metadata preserves the selected hint while another preference changes', async () => {
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { ...browserCreds, ...selection(oauthAccountB) });
    await applyPrefsOnRestart(state, storage, { userTimezone: 'Europe/Zurich' });
    expect(buildEnvVars(state, baseEnv)).toMatchObject({
      CLOUDFLARE_OAUTH_ACCOUNT_ID: oauthAccountB, USER_TIMEZONE: 'Europe/Zurich',
      CLOUDFLARE_ACCOUNT_ID: browserAccountA,
    });
  });

  it('initial-assignment seam preserves omission but clears an existing hint with explicit null', async () => {
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { ...browserCreds, ...selection(oauthAccountB) });
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, { userTimezone: 'UTC' });
    expect(buildEnvVars(state, baseEnv).CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountB);
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, selection(null));
    expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    expect(buildEnvVars(state, baseEnv).CLOUDFLARE_ACCOUNT_ID).toBe(browserAccountA);
  });

  it('fresh startup with an old sender never infers OAuth selection from browser account A', async () => {
    const state = baseState();
    expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, browserCreds);
    await applyPrefsOnRestart(state, storage, {});
    expect(buildEnvVars(state, baseEnv)).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    expect(buildEnvVars(state, baseEnv).CLOUDFLARE_ACCOUNT_ID).toBe(browserAccountA);
  });

  it('the hint is transient and a reconstructed startup without fresh selection does not recover the old account', async () => {
    const durableValues: Record<string, unknown> = {};
    const durableStorage = { put: async (key: string, value: unknown) => { durableValues[key] = value; } };
    const original = baseState();
    await applyBucketName(original, 'codeflare-test', baseEnv, durableStorage, { ...browserCreds, ...selection(oauthAccountB) });
    expect(buildEnvVars(original, baseEnv).CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountB);
    // A startup hint is not a new durable credential/account record, under any key.
    expect(JSON.stringify(durableValues)).not.toContain(oauthAccountB);
    const reconstructed = baseState();
    await applyBucketName(reconstructed, 'codeflare-test', baseEnv, durableStorage, browserCreds);
    expect(buildEnvVars(reconstructed, baseEnv)).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    expect(buildEnvVars(reconstructed, baseEnv).CLOUDFLARE_ACCOUNT_ID).toBe(browserAccountA);
  });

  it('OAuth B remains available without any Browser Run account or token', async () => {
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, selection(oauthAccountB));
    const vars = buildEnvVars(state, { ENTERPRISE_MODE: 'active' } as Env);
    expect(vars.CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountB);
    expect(vars).not.toHaveProperty('CLOUDFLARE_ACCOUNT_ID');
    expect(vars).not.toHaveProperty('CLOUDFLARE_API_TOKEN');
  });

  it('non-Enterprise OAuth can share the existing account value without changing its managed token', async () => {
    const state = baseState();
    await applyBucketName(state, 'codeflare-test', baseEnv, storage, {
      ...selection(oauthAccountB), cloudflareAccountId: oauthAccountB,
      cloudflareApiToken: CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER,
    });
    expect(buildEnvVars(state, baseEnv)).toMatchObject({
      CLOUDFLARE_OAUTH_ACCOUNT_ID: oauthAccountB, CLOUDFLARE_ACCOUNT_ID: oauthAccountB,
      CLOUDFLARE_API_TOKEN: CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER,
    });
  });

  it('the public bucket configuration path forwards the selected account into the actual startup environment', async () => {
    const host = {
      ...baseState(), env: { KV: createMockKV(), ENTERPRISE_MODE: 'active' },
      ctx: { storage }, logger: createLogger('oauth-account-startup-test'),
      envVars: {}, idleTimeoutPref: '12h', _vaultKey: null,
    } as unknown as ContainerHost;
    await setBucketName(host, 'codeflare-test', { ...browserCreds, ...selection(oauthAccountB) });
    expect(host.envVars).toMatchObject({
      CLOUDFLARE_OAUTH_ACCOUNT_ID: oauthAccountB, CLOUDFLARE_ACCOUNT_ID: browserAccountA,
    });
  });

  it.each([false, true])('restricted Operators omit the hint and retain credential containment (Enterprise=%s)', async enterprise => {
    const state = baseState();
    state._operatorContainerProfile = {
      schemaVersion: 1, activityId: 'activity-1', operatorId: 'operator-1', sessionId: 'session-1',
      ownerBucket: 'codeflare-test', policyDigest: 'b'.repeat(64), deadline: Date.now() + 500_000,
      outputPrefix: 'Operators/',
      human: { subject: 'human-1', email: 'owner@example.test', issuer: 'https://issuer.example.test/', audiences: ['aud-1'] },
      policy: { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
        storage: { readPrefixes: ['input/'], writePrefixes: ['output/'] },
        inference: { routeIds: ['route-1'], defaultRouteId: 'route-1', reasoningLevels: ['medium'],
          defaultReasoningLevel: 'medium', inheritUserDefaults: false } },
      jwtPolicy: { mode: 'off', destinations: [] },
      piProfile: { provider: 'anthropic', model: 'approved', thinkingLevel: 'medium',
        systemPrompt: 'Approved operator context', tools: ['read', 'bash'] },
    };
    const env = enterprise ? { ENTERPRISE_MODE: 'active' } as Env : baseEnv;
    await applyBucketName(state, 'codeflare-test', env, storage, {
      ...browserCreds, ...selection(oauthAccountB), githubToken: 'synthetic-github-secret',
    });
    const vars = buildEnvVars(state, env);
    expect(vars).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
    expect(vars).not.toHaveProperty('CLOUDFLARE_API_TOKEN');
    expect(vars.GH_TOKEN).toBe(ENTERPRISE_GH_TOKEN_PLACEHOLDER);
    expect(vars.R2_ACCESS_KEY_ID).toBe(ENTERPRISE_R2_KEY_PLACEHOLDER);
    expect(vars.R2_SECRET_ACCESS_KEY).toBe(ENTERPRISE_R2_KEY_PLACEHOLDER);
    expect(Object.values(vars)).not.toContain('synthetic-github-secret');
  });
});
