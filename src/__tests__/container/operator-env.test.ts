// REQ-OPERATOR-005: restricted container env is derived only from the durable parent profile.
import { describe, expect, it } from 'vitest';
import { buildEnvVars, type ContainerEnvState } from '../../container/container-env';
import type { Env } from '../../types';
import type { OperatorContainerProfile } from '../../container/operator-context';

const profile: OperatorContainerProfile = { schemaVersion: 1, activityId: 'activity-1', operatorId: 'operator-1', sessionId: 'session-1', ownerBucket: 'owner-bucket',
  policyDigest: 'b'.repeat(64), deadline: Date.now() + 500_000,
  outputPrefix: 'Operators/',
  human: { subject: 'human-1', email: 'owner@example.test', issuer: 'https://issuer.example.test/', audiences: ['aud-1'] },
  policy: { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
    storage: { readPrefixes: ['input/'], writePrefixes: ['output/'] }, inference: { routeIds: ['route-1'],
      defaultRouteId: 'route-1', reasoningLevels: ['medium'], defaultReasoningLevel: 'medium', inheritUserDefaults: false } },
  jwtPolicy: { mode: 'off', destinations: [] }, piProfile: { provider: 'anthropic', model: 'approved', thinkingLevel: 'medium',
    systemPrompt: 'Approved operator context', tools: ['read', 'bash'] } };

function state(overrides: Partial<ContainerEnvState> = {}): ContainerEnvState {
  return { _bucketName: 'owner-bucket', _r2AccountId: 'account', _r2Endpoint: 'https://r2.example.test',
    _r2AccessKeyId: 'real-r2-key', _r2SecretAccessKey: 'real-r2-secret', _strictEgress: false,
    _r2SseDisabled: false, _workspaceSyncEnabled: true, _fastStartEnabled: true, _tabConfig: null,
    _githubToken: 'real-github',
    _cloudflareApiToken: 'real-cloudflare', _cloudflareAccountId: 'cf-account', _cloudflareOauthAccountId: null,
    _encryptionKey: 'real-master-key',
    _sessionMode: 'default', _sessionWorkspace: 'terminal', _terminalMode: 'classic', _containerAuthToken: 'host-token',
    _sessionId: 'session-1', _userEmail: 'owner@example.test', _userGroups: [], _routeCatalog: ['route-1'],
    _defaultRoute: 'route-1', _defaultReasoning: 'medium', _routeContextWindows: {}, _routeReasoningLevels: {},
    _modelDisplayNames: {}, _promptCacheTargets: [], _userTimezone: null, _gitCloneRepo: 'octo/repo', _gitCloneRef: null,
    _remoteCurationActive: true, _remoteCurationReleaseDigest: 'a'.repeat(64), _remoteCurationManifestDigest: 'b'.repeat(64),
    _managedResourcePolicy: 'immutable', _managedResourcePathsDigest: 'c'.repeat(64), ...overrides };
}

describe('operator container environment', () => {
  it.each(['exclude', 'include'] as const)('sync policy %s never enables restricted operator whole-home persistence', mode => {
    const vars = buildEnvVars(state({ _operatorContainerProfile: profile, _syncPolicyMode: mode }), {} as Env);
    expect(vars.SYNC_MODE).toBe('none');
    expect(vars.WORKSPACE_SYNC_ENABLED).toBe('false');
  });

  it('REQ-SESSION-008 AC5: restricted operators do not inherit the owner’s task graph policy', () => {
    const vars = buildEnvVars(state({ _operatorContainerProfile: profile, _strictGraphValidation: true }), {} as Env);
    expect(vars).not.toHaveProperty('CODEFLARE_STRICT_GRAPH_VALIDATION');
  });

  it('REQ-AGENT-228 AC1: restricted operators do not inherit administrator MCP portal connections', () => {
    const vars = buildEnvVars(state({ _operatorContainerProfile: profile, _sessionMode: 'advanced',
      _mcpPortals: [{ name: 'enterprise', url: 'https://mcp.example.com/mcp' }] }),
    { ENTERPRISE_MODE: 'active' } as Env);
    expect(vars).not.toHaveProperty('CODEFLARE_MCP_PORTALS_JSON');
    expect(vars.CODEFLARE_OPERATOR_SESSION).toBe('true');
  });

  it('emits parent-bound Pi config and no broad credentials or whole-home restore', () => {
    const vars = buildEnvVars(state({ _operatorContainerProfile: profile,
      _allowPersonalPiProviders: true, _piDefaultSource: 'pi-native' }), { ENTERPRISE_MODE: 'active' } as Env);
    expect(vars.R2_ACCESS_KEY_ID).not.toBe('real-r2-key');
    expect(vars.R2_SECRET_ACCESS_KEY).not.toBe('real-r2-secret');
    expect(vars).not.toHaveProperty('ENCRYPTION_KEY');
    expect(vars).not.toHaveProperty('CODEFLARE_OPENAI_API_KEY');
    expect(vars).not.toHaveProperty('CODEFLARE_GEMINI_API_KEY');
    expect(vars).not.toHaveProperty('CLOUDFLARE_API_TOKEN');
    expect(vars.GH_TOKEN).not.toBe('real-github');
    expect(vars.WORKSPACE_SYNC_ENABLED).toBe('false');
    expect(vars.SYNC_MODE).toBe('none');
    expect(vars.CODEFLARE_OPERATOR_SESSION).toBe('true');
    expect(JSON.parse(vars.CODEFLARE_OPERATOR_PI_CONFIG)).toEqual({ schemaVersion: 1, activityId: 'activity-1', sessionId: 'session-1',
      root: '/home/user/.codeflare/operators/activity-1', profile: profile.piProfile });
    expect(vars.CODEFLARE_OPERATOR_PI_CONFIG).not.toContain('owner@example.test');
    expect(JSON.parse(vars.CODEFLARE_OPERATOR_SYNC_CONFIG)).toEqual({ schemaVersion: 1,
      activityId: 'activity-1', sessionId: 'session-1', policyDigest: 'b'.repeat(64),
      root: '/home/user/Operators', filePrefix: 'Operators/',
      manifestPrefix: '.codeflare/operators/activity-1/', deadline: profile.deadline });
    expect(vars.CODEFLARE_OPERATOR_SYNC_CONFIG).not.toContain('owner@example.test');
    expect(vars).not.toHaveProperty('GIT_CLONE_REPO');
    expect(vars).not.toHaveProperty('REMOTE_CURATION_ACTIVE');
    // REQ-ENTERPRISE-089: human source/permission hints never enter Operator startup.
    expect(vars).not.toHaveProperty('ENTERPRISE_PI_PERSONAL_PROVIDERS');
    expect(vars).not.toHaveProperty('ENTERPRISE_PI_DEFAULT_SOURCE');
  });

  it('separates finite initialization from the SDK profile without granting ambient tools', () => {
    const initialization = { schemaVersion: 1 as const, profileId: 'approved-profile', contextPath: 'review/input.json',
      context: '{}', inputs: [{ kind: 'resource' as const, reference: 'review/child.md',
        target: 'review/resources/child.md' }], tasks: [{ id: 'child', instruction: 'review/resources/child.md',
        reads: ['review/input.json', 'review/resources/child.md'], output: 'reports/child.json' }] };
    const configured = { ...profile, piProfile: { ...profile.piProfile, tools: ['read', 'write'], initialization } };
    const vars = buildEnvVars(state({ _operatorContainerProfile: configured }), { ENTERPRISE_MODE: 'active' } as Env);
    expect(JSON.parse(vars.CODEFLARE_OPERATOR_PI_CONFIG)).toEqual({ schemaVersion: 1,
      activityId: profile.activityId, sessionId: profile.sessionId,
      root: '/home/user/.codeflare/operators/activity-1',
      profile: { provider: 'anthropic', model: 'approved', thinkingLevel: 'medium',
        systemPrompt: 'Approved operator context', tools: ['read', 'write'] },
      mode: 'isolated', initialization, deadline: profile.deadline });
    expect(vars.CODEFLARE_OPERATOR_PI_CONFIG).not.toContain('real-github');
  });

  it.each([false, true])('REQ-OPERATOR-007/021/047: native API survives Host config serialization (isolated=%s)', isolated => {
    const initialization = { schemaVersion: 1 as const, profileId: 'approved-profile', contextPath: 'review/input.json',
      context: '{}', inputs: [{ kind: 'resource' as const, reference: 'review/child.md',
        target: 'review/resources/child.md' }], tasks: [{ id: 'child', instruction: 'review/resources/child.md',
        reads: ['review/input.json', 'review/resources/child.md'], output: 'reports/child.json' }] };
    const authBinding = { ownerKey: 'a'.repeat(64), activityId: profile.activityId, sessionId: profile.sessionId,
      generation: 1, selectionDigest: 'c'.repeat(64), profileDigest: 'd'.repeat(64), deadline: profile.deadline };
    const configured = { ...profile, piProfile: { ...profile.piProfile, source: 'pi-native' as const,
      provider: 'openai-codex', model: 'gpt-6.1-sol', api: 'openai-codex-responses', authBinding,
      tools: ['read', 'write'], ...(isolated ? { initialization } : {}) } };
    const vars = buildEnvVars(state({ _operatorContainerProfile: configured }), { ENTERPRISE_MODE: 'active' } as Env);
    const config = JSON.parse(vars.CODEFLARE_OPERATOR_PI_CONFIG);
    // Intentional trusted Host wire contract: API travels beside, not inside,
    // the unchanged private seven-field authentication descriptor.
    expect(config.profile).toEqual({ source: 'pi-native', provider: 'openai-codex', model: 'gpt-6.1-sol',
      api: 'openai-codex-responses', authBinding, thinkingLevel: 'medium',
      systemPrompt: profile.piProfile.systemPrompt, tools: ['read', 'write'] });
    expect(config.initialization).toEqual(isolated ? initialization : undefined);
    // Standard Host configuration is the existing five-field wire; its native
    // deadline remains bound inside the private nonsecret descriptor.
    expect(config.deadline).toBe(isolated ? profile.deadline : undefined);
    expect(config.profile.authBinding.deadline).toBe(profile.deadline);
    if (!isolated) expect(Object.keys(config).sort()).toEqual(['activityId', 'profile', 'root', 'schemaVersion', 'sessionId']);
  });

  it('preserves ordinary non-enterprise credential and full-sync behavior when no profile exists', () => {
    const vars = buildEnvVars(state({ _operatorContainerProfile: undefined }), {} as Env);
    expect(vars.R2_ACCESS_KEY_ID).toBe('real-r2-key');
    expect(vars.R2_SECRET_ACCESS_KEY).toBe('real-r2-secret');
    expect(vars.ENCRYPTION_KEY).toBe('real-master-key');
    expect(vars.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
    expect(vars.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
    expect(vars.GH_TOKEN).toBe('real-github');
    expect(vars.CLOUDFLARE_API_TOKEN).toBe('real-cloudflare');
    expect(vars.WORKSPACE_SYNC_ENABLED).toBe('true');
    expect(vars.SYNC_MODE).toBe('full');
    expect(vars).not.toHaveProperty('CODEFLARE_OPERATOR_SESSION');
    expect(vars).not.toHaveProperty('CODEFLARE_OPERATOR_PI_CONFIG');
    expect(vars).not.toHaveProperty('CODEFLARE_OPERATOR_SYNC_CONFIG');
    expect(vars.GIT_CLONE_REPO).toBe('octo/repo');
    expect(vars.REMOTE_CURATION_ACTIVE).toBe('true');
  });
});
