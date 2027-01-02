import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { storeGithubConnection } from '../../lib/github-token';
import { Hono } from 'hono';
import type { Env } from '../../types';
import { AppError } from '../../lib/error-types';
import routes from '../../routes/operator-management';
import { createMockKV } from '../helpers/mock-kv';

const state = vi.hoisted(() => ({ email: 'invoker@example.test', current: true, owned: true, routing: [] as string[],
  regime: 'ready', revokeOnRead: false, auth: null as Record<string, unknown> | null, settings: {} as Record<string, unknown> | null,
  reads: [] as Array<{ url: string; method: string }>,
  routes: { piDefaultSource: 'pi-native', allowPersonalPiProviders: true, routeCatalog: ['installed-route', 'account-default'],
    defaultRoute: 'account-default', defaultReasoning: 'high', routeContextWindows: {},
    routeReasoningLevels: { 'installed-route': ['off', 'low', 'high'], 'account-default': ['high'] }, modelDisplayNames: {} },
}));
vi.mock('../../middleware/auth', () => ({ authMiddleware: async (c: any, next: () => Promise<void>) => {
  c.set('user', { email: state.email, role: 'admin' }); c.set('bucketName', 'invoker-bucket'); await next();
} }));
vi.mock('../../lib/access', async original => ({
  ...await original<typeof import('../../lib/access')>(),
  authenticateRequest: async () => ({ user: { email: state.email, role: 'admin' }, bucketName: 'invoker-bucket' }),
  requireOperatorHumanContext: async () => {
    if (!state.current) throw new AppError('FORBIDDEN', 403, 'Expired');
    return { human: { subject: state.email, email: state.email, issuer: 'https://access.example.test', audiences: ['aud'],
      groups: [], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 }, accessJwt: 'PRIVATE_JWT', routingGroups: state.routing };
  },
  loadEnterpriseRouteConfig: async (_env: Env, groups: string[]) => ({ ...structuredClone(state.routes),
    ...(state.routing.length && groups[0] !== 'Engineering' ? { defaultRoute: '' } : {}) }),
}));
vi.mock('../../lib/r2-regime-state', () => ({ getRegimeState: async () => ({ status: state.regime, regime: 'plain', generation: 1 }) }));
vi.mock('../../lib/r2-client', async original => ({
  ...await original<typeof import('../../lib/r2-client')>(),
  createR2Client: () => ({ fetch: async (request: Request) => {
    state.reads.push({ url: request.url, method: request.method });
    if (state.revokeOnRead) state.current = false;
    const file = request.url.endsWith('/auth.json') ? state.auth : state.settings;
    return file === null ? new Response(null, { status: 404 }) : Response.json(file);
  } }),
}));

afterEach(() => vi.restoreAllMocks());

function fixture(cookie?: string) {
  const inference = { allowedSources: ['managed', 'pi-native'], routeIds: ['installed-route', 'account-default'], defaultRouteId: 'installed-route' as string | null,
    reasoningLevels: ['off', 'low', 'high'], defaultReasoningLevel: 'low' as string | null, inheritUserDefaults: false };
  const policy = { capabilities: ['inference'], resourceProfileId: null, inference };
  const operator = { id: 'operator-1', profile: 'dispatcher', revision: 3,
    managers: { users: ['creator@example.test'], groups: [] }, invokers: { users: [state.email], groups: [] }, policy };
  const installation = { id: 'installation-1', operatorId: operator.id, revision: 7, enabled: true,
    policy: structuredClone(policy), piReasoningOverride: 'high', configurationJson: '{}' };
  const controls = { revision: 1, managers: { users: [], groups: [] }, ceiling: { capabilities: ['inference'], resourceProfileIds: [] } };
  const bytes = new TextEncoder().encode(JSON.stringify({ schemaVersion: 3 }));
  const release = { id: 'release-1', requestedCapabilities: ['inference'], bundleDigest: 'a'.repeat(64) };
  const registry = {
    getManagementBundle: async () => bytes,
    setManagementInstallationEnabled: async (_id: string, enabled: boolean) => {
      installation.enabled = enabled; return { ok: true, value: installation };
    },
    getManagementControls: async () => controls,
    getManagementInstallation: async (id: string) => id === installation.id ? { ok: true, value: installation } : { ok: false, reason: 'not-found' },
    getManagementOperator: async () => ({ ok: true, value: operator }),
    resolveManagementConfiguration: async () => ({ ok: true, value: { operator, installation, controlsRevision: 1,
      release } }),
  };
  const env = { ENTERPRISE_MODE: 'active', KV: createMockKV(), R2_ENDPOINT: 'https://r2.example.test',
    OPERATOR_REGISTRY: { getByName: () => registry }, CONTAINER: { idFromName: (name: string) => name,
      get: () => ({ claimBucketOwner: async (email: string, allowInitialClaim: boolean) =>
        state.owned && email === state.email && !allowInitialClaim ? 'owned' : 'conflict' }) },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => error instanceof AppError ? c.json(error.toJSON(), error.statusCode as never) : c.json({ error: 'Internal error' }, 500));
  app.route('/api/operator-management', routes);
  const headers: Record<string, string> = cookie ? { cookie } : {};
  const request = (query = '?installationId=installation-1') => app.request(`https://enterprise.example.test/api/operator-management/options${query}`, { headers }, env);
  const enable = async () => {
    release.bundleDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      .map(value => value.toString(16).padStart(2, '0')).join('');
    return app.request(`https://enterprise.example.test/api/operator-management/installations/${installation.id}/enable`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ enabled: true, revision: installation.revision }),
    }, env);
  };
  return { request, installation, operator, env, app, registry, release, enable };
}
async function readOptions(response: Response) {
  const value: unknown = await response.json();
  if (value === null || typeof value !== 'object' || !('inference' in value)) {
    throw new Error('Expected the inference options response contract');
  }
  return value;
}

beforeEach(() => {
  state.email = 'invoker@example.test'; state.current = true; state.owned = true; state.regime = 'ready'; state.revokeOnRead = false;
  state.routes.piDefaultSource = 'pi-native'; state.routes.allowPersonalPiProviders = true;
  state.settings = { defaultProvider: 'owner-provider', defaultModel: 'owner-model', defaultThinkingLevel: 'high',
    modelThinkingLevels: { 'owner-provider/owner-model': 'off' }, unrelated: 'PRIVATE_SETTINGS' };
  state.routes.defaultRoute = 'account-default'; state.routes.defaultReasoning = 'high';
  state.auth = null; state.reads = []; state.routing = [];
});

describe('management release metadata over the RPC boundary', () => {
  it('preserves declared application schema in the HTTP response without exposing internal JSON fields', async () => {
    const f = fixture();
    const application = { controlVersion: 1, configurationSchema: { type: 'object', properties: {
      project: { type: 'string', maxLength: 1, default: '😀' },
    } }, schedule: { enabledPath: '/enabled', intervalSecondsPath: '/period' } };
    const release = { id: 'release-1', operatorId: f.operator.id, applicationJson: JSON.stringify(application) };
    Object.assign(f.registry, {
      getManagementReleases: async () => [release], getManagementInstallations: async () => [], getCatalogPublications: async () => [],
    });
    const response = await f.app.request(`https://enterprise.example.test/api/operator-management/operators/${f.operator.id}`, {}, f.env);
    expect(response.status).toBe(200);
    const body = await response.json() as { releases: Array<Record<string, unknown>> };
    expect(body.releases).toEqual([{ id: 'release-1', operatorId: f.operator.id, application }]);
    expect(body.releases[0]).not.toHaveProperty('applicationJson');
    expect(release.applicationJson).toBe(JSON.stringify(application));
  });
});

describe('REQ-OPERATOR-096 AC1/2/3/6: current caller next-manual-run inference options', () => {
  it('projects caller R2 selection, not creator or legacy override, through a GET-only settings allowlist', async () => {
    const f = fixture(); const response = await f.request();
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    const value = await readOptions(response);
    expect(value.inference).toEqual({ source: 'pi-native', status: 'selected', provider: 'owner-provider', model: 'owner-model', reasoningLevel: 'off' });
    // Intentional security contract: the only permitted storage I/O is the caller's settings GET.
    expect([...new Set(state.reads.map(read => `${read.method} ${new URL(read.url).pathname}`))])
      .toEqual(['GET /invoker-bucket/.pi/agent/settings.json']);
    for (const secret of ['PRIVATE_SETTINGS', 'PRIVATE_JWT', 'creator@example.test', 'auth.json']) expect(JSON.stringify(value)).not.toContain(secret);
  });
  it.each([
    { settings: { defaultThinkingLevel: 'low' }, reasoningLevel: 'low' },
    { settings: {}, reasoningLevel: null },
  ])('retains saved global or provider-default reasoning without the legacy installation override: $reasoningLevel', async item => {
    state.settings = { defaultProvider: 'owner-provider', defaultModel: 'owner-model', ...item.settings };
    expect((await readOptions(await fixture().request())).inference).toMatchObject({ status: 'selected', reasoningLevel: item.reasoningLevel });
  });
  it('returns access choices without a routing or inference preview', async () => {
    const { request } = fixture();
    state.revokeOnRead = true;
    state.routes.routeCatalog.push('invalid route label '.repeat(20));
    try {
      const response = await request('?scope=permissions');
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const choices = await response.json();
      expect(choices).toMatchObject({ allowGroups: true, ceiling: { capabilities: ['inference'] } });
      expect(choices).not.toHaveProperty('managedRoutes');
      expect(choices).not.toHaveProperty('inference');
      expect(state.reads).toEqual([]);
      for (const suffix of ['&installationId=installation-1', '&scope=permissions', '&other=1']) {
        expect((await request(`?scope=permissions${suffix}`)).status).toBe(400);
      }
      state.current = false;
      expect((await request('?scope=permissions')).status).toBe(403);
    } finally { state.routes.routeCatalog.pop(); }
  });
  it('returns caller-owned profile metadata without claiming installation eligibility when context is absent', async () => {
    expect((await readOptions(await fixture().request(''))).inference).toMatchObject({ status: 'profile', source: 'pi-native', model: 'owner-model' });
  });
  it('previews the owner default with personal Pi permitted, without reading R2 or using installation defaults', async () => {
    state.routes.piDefaultSource = 'managed'; const f = fixture();
    expect((await readOptions(await f.request())).inference).toEqual({ source: 'managed', status: 'selected',
      provider: 'codeflare-gateway', model: 'account-default', routeId: 'account-default', reasoningLevel: 'high' });
    state.routes.defaultRoute = '';
    expect((await readOptions(await f.request())).inference).toEqual({ source: 'managed', status: 'unconfigured' });
    expect(state.reads).toEqual([]);
  });
  it('uses a verified routing label for preview and enablement without offering a label-only ACL grant', async () => {
    const f = fixture(); state.routes.piDefaultSource = 'managed'; state.routing = ['Engineering'];
    expect(await readOptions(await f.request())).toMatchObject({ groups: [],
      inference: { source: 'managed', status: 'selected', routeId: 'account-default' } });
    f.installation.enabled = false;
    expect((await f.enable()).status).toBe(200);
    expect(state.reads).toEqual([]);
  });
  it.each([null, 'off'])('keeps managed provider-default and Off distinct: %s', async reasoningLevel => {
    state.routes.piDefaultSource = 'managed'; const f = fixture();
    state.routes.defaultRoute = 'installed-route'; state.routes.defaultReasoning = reasoningLevel ?? '';
    expect((await readOptions(await f.request())).inference).toMatchObject({ status: 'selected', source: 'managed', reasoningLevel });
  });
  it('does not substitute a permitted installation route when the owner default is blocked', async () => {
    state.routes.piDefaultSource = 'managed'; const f = fixture();
    f.installation.policy.inference.routeIds = ['installed-route'];
    expect((await readOptions(await f.request())).inference).toEqual({ source: 'managed', status: 'blocked', reason: 'policy-denied' });
    expect(state.reads).toEqual([]);
  });
  it('does not turn admin management access into invocation authority or read another owner profile', async () => {
    const f = fixture(); f.operator.invokers.users = [];
    expect((await readOptions(await f.request())).inference).toEqual({ source: 'pi-native', status: 'blocked', reason: 'invocation-denied' });
    expect(state.reads).toEqual([]);
    expect((await f.request('?installationId=foreign')).status).toBe(404);
  });
  it.each(['medium', 'high', null])('REQ-OPERATOR-007/096: Native inherits R2 reasoning %s independently of Gateway configuration', async level => {
    state.settings = { defaultProvider: 'owner-provider', defaultModel: 'owner-model',
      ...(level === null ? {} : { defaultThinkingLevel: level }) };
    const f = fixture();
    f.operator.policy.inference.reasoningLevels = ['low'];
    f.installation.policy.inference.reasoningLevels = ['low'];
    const before = structuredClone({ operator: f.operator, installation: f.installation, settings: state.settings });
    expect((await readOptions(await f.request())).inference).toMatchObject({ source: 'pi-native', status: 'selected',
      provider: 'owner-provider', model: 'owner-model', reasoningLevel: level });
    expect({ operator: f.operator, installation: f.installation, settings: state.settings }).toEqual(before);
  });
  it.each(['disabled', 'operator-source', 'installation-source', 'operator-capability', 'installation-capability'] as const)(
    'truthfully reports %s without fallback', async condition => {
      const f = fixture();
      if (condition === 'disabled') f.installation.enabled = false;
      if (condition === 'operator-source') f.operator.policy.inference.allowedSources = ['managed'];
      if (condition === 'installation-source') f.installation.policy.inference.allowedSources = ['managed'];
      if (condition === 'operator-capability') f.operator.policy.capabilities = [];
      if (condition === 'installation-capability') f.installation.policy.capabilities = [];
      expect((await readOptions(await f.request())).inference).toMatchObject({ source: 'pi-native', status: 'blocked',
        reason: condition === 'disabled' ? 'installation-disabled' : 'policy-denied' });
    });
  it.each(['missing-settings', 'missing-model'] as const)('reports %s as unconfigured, not a storage or authentication failure', async failure => {
    state.settings = failure === 'missing-settings' ? null : { defaultProvider: 'owner-provider' };
    expect((await readOptions(await fixture().request())).inference).toEqual({ source: 'pi-native', status: 'unconfigured' });
  });
  it.each(['malformed-settings', 'owner-conflict', 'migration', 'revoked-during-read'] as const)('fails closed for %s without substituting managed or legacy settings', async failure => {
    const f = fixture();
    if (failure === 'malformed-settings') state.settings = { defaultProvider: 'owner-provider', defaultModel: 'owner-model', defaultThinkingLevel: 'unsupported' };
    if (failure === 'owner-conflict') state.owned = false;
    if (failure === 'migration') state.regime = 'migrating';
    if (failure === 'revoked-during-read') state.revokeOnRead = true;
    expect((await readOptions(await f.request())).inference).toEqual({ source: 'pi-native', status: 'unavailable' });
  });
  it.each(['?installationId=bad/id', '?installationId=installation-1&installationId=foreign', '?owner=creator'])('rejects invalid context %s', async query => {
    expect((await fixture().request(query)).status).toBe(400);
    expect(state.reads).toEqual([]);
  });
  it('keeps expired authority and non-Enterprise access denied', async () => {
    const f = fixture(); state.current = false; expect((await f.request()).status).toBe(403);
    state.current = true; f.env.ENTERPRISE_MODE = undefined; expect((await f.request()).status).toBe(404);
  });
});


describe('REQ-OPERATOR-075: enablement checks the invoking owner without inference or a live session', () => {
  const saved = { defaultProvider: 'openai', defaultModel: 'gpt-5.4', defaultThinkingLevel: 'low' };
  const login = { type: 'oauth', access: 'PRIVATE_ACCESS', refresh: 'PRIVATE_REFRESH', expires: Date.now() + 120000 };
  async function onboarding() {
    const token = await signSessionJWT({ email: state.email, sub: '527', ghLogin: 'owner', aud: SESSION_JWT_AUD }, 'fixture-only');
    const f = fixture(`codeflare_session=${token}`);
    Object.assign(f.env, { ENTERPRISE_MODE: undefined, ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'fixture-only' });
    await f.env.KV.put(`user:${state.email}`, JSON.stringify({ role: 'admin', subscriptionTier: 'advanced' }));
    const denied = { mode: 'nobody', users: [], groups: [] };
    Object.assign(await f.registry.getManagementControls(), { permissions: {
      use: { ...denied, mode: 'everyone' }, schedule: denied, createPrivate: denied, manageShared: denied } });
    f.installation.enabled = false;
    state.routes.piDefaultSource = 'managed';
    state.settings = saved;
    return f;
  }
  it('REQ-OPERATOR-075: onboarding inherits the owner Pi profile without Gateway routes or model calls', async () => {
    const f = await onboarding();
    state.auth = { openai: login };
    const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected transport'));
    expect((await f.enable()).status).toBe(200);
    expect(await readOptions(await f.request())).toMatchObject({ managedRoutes: [], inference: {
      status: 'selected', source: 'pi-native', provider: 'openai', model: 'gpt-5.4', reasoningLevel: 'low' } });
    expect(external).not.toHaveBeenCalled();
  });
  it.each(['missing', 'expired without refresh', 'wrong owner', 'managed only'])(
    'REQ-OPERATOR-075: onboarding denies %s instead of switching to the Gateway', async kind => {
      const f = await onboarding();
      if (kind === 'expired without refresh') state.auth = { openai: { ...login, expires: 1, refresh: '' } };
      if (kind === 'wrong owner') state.owned = false;
      if (kind === 'managed only') f.installation.policy.inference.allowedSources = ['managed'];
      const response = await f.enable();
      expect(response.status).toBe(kind === 'wrong owner' ? 503 : 409);
      expect(f.installation.enabled).toBe(false);
      expect(await response.text()).not.toMatch(/PRIVATE_|auth.json|settings.json/);
    });
  it.each(['login only', 'other owner', 'read only', 'wrong scope', 'renamed', 'revoked', 'write'])(
    'REQ-OPERATOR-075: onboarding separately verifies the configured repository grant: %s', async kind => {
      const f = await onboarding();
      f.release.requestedCapabilities = ['fetch'];
      Object.assign(f.release, { applicationJson: JSON.stringify({ controlVersion: 1, githubWriteRepositoriesPath: '/targets' }) });
      f.installation.configurationJson = JSON.stringify({ targets: ['Owner/Project'] });
      for (const scope of [f.operator, f.installation]) scope.policy.capabilities = ['fetch'];
      (await f.registry.getManagementControls()).ceiling.capabilities = ['fetch'];
      if (kind !== 'login only') await storeGithubConnection(f.env, kind === 'other owner' ? 'other-bucket' : 'invoker-bucket',
        { accessToken: 'PRIVATE_GRANT', source: 'pat' });
      const receipts: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        const request = input as Request;
        receipts.push(`${request.method} ${request.url}`);
        expect(request.redirect).toBe('manual');
        expect(request.headers.get('authorization')).toBe('Bearer PRIVATE_GRANT');
        expect(request.headers.has('cookie')).toBe(false);
        if (kind === 'revoked') await f.env.KV.delete(`user:${state.email}`);
        return Response.json({ full_name: kind === 'renamed' ? 'other/project' : 'Owner/Project', permissions: { push: kind !== 'read only' } },
          { headers: { 'x-oauth-scopes': kind === 'wrong scope' ? 'read:user' : 'read:user, repo' } });
      });
      const response = await f.enable();
      expect(response.ok).toBe(kind === 'write');
      expect(f.installation.enabled).toBe(kind === 'write');
      expect(receipts).toEqual(['login only', 'other owner'].includes(kind) ? [] : ['GET https://api.github.com/repos/owner/project']);
      expect(state.reads).toEqual([]);
      expect(await response.text()).not.toMatch(/PRIVATE_|codeflare_session/);
    });
  it.each(['account-default', 'cf-native-17c8d70b-9429-4ad3-aaab-7e8382951b45'])(
    'enables the configured Gateway default %s even with Pi allowed and no saved login', async route => {
      const f = fixture(); f.installation.enabled = false;
      state.routes.piDefaultSource = 'managed'; state.routes.defaultRoute = route;
      state.routes.routeCatalog.push(route);
      try {
        for (const scope of [f.operator, f.installation]) scope.policy.inference.routeIds.push(route);
        expect((await f.enable()).status).toBe(200);
        expect(f.installation.enabled).toBe(true);
        expect(state.reads).toEqual([]);
      } finally { state.routes.routeCatalog.pop(); }
    });
  it.each([false, true])('checks only the selected Pi login and settings by GET with the session closed (refresh due=%s)', async due => {
    const f = fixture(); f.installation.enabled = false;
    state.settings = saved; state.auth = { openai: { ...login, expires: due ? 1 : login.expires } };
    const response = await f.enable();
    expect(response.status).toBe(200);
    expect(f.installation.enabled).toBe(true);
    expect(await response.text()).not.toMatch(/PRIVATE_|auth.json|settings.json/);
    expect(new Set(state.reads.map(read => `${read.method} ${new URL(read.url).pathname}`))).toEqual(new Set([
      'GET /invoker-bucket/.pi/agent/settings.json', 'GET /invoker-bucket/.pi/agent/auth.json']));
  });
  it.each([
    { kind: 'model', code: 'PI_MODEL_REQUIRED' }, { kind: 'unsupported model', code: 'PI_MODEL_REQUIRED' },
    { kind: 'login', code: 'PI_LOGIN_REQUIRED' },
    { kind: 'wrong provider', code: 'PI_LOGIN_REQUIRED' }, { kind: 'invalid login', code: 'PI_LOGIN_REQUIRED' },
    { kind: 'missing permission', code: 'DISPATCHER_INFERENCE_DENIED' },
    { kind: 'missing route', code: 'DISPATCHER_DEFAULT_REQUIRED' },
    { kind: 'revocation', code: 'DISPATCHER_SETUP_UNAVAILABLE' },
  ])('does not enable or fall back on $kind', async ({ kind, code }) => {
    const f = fixture(); f.installation.enabled = false;
    state.settings = kind === 'model' ? { defaultProvider: 'openai' } : saved;
    if (kind === 'unsupported model') state.settings = { ...saved, defaultModel: 'absent-built-in' };
    if (kind === 'wrong provider') state.auth = { other: login };
    if (kind === 'invalid login') state.auth = { openai: { ...login, refresh: '' } };
    if (kind === 'missing permission') state.routes.allowPersonalPiProviders = false;
    if (kind === 'missing route') { state.routes.piDefaultSource = 'managed'; state.routes.defaultRoute = ''; }
    if (kind === 'revocation') state.revokeOnRead = true;
    const response = await f.enable();
    expect(response.status).toBe(kind === 'revocation' ? 503 : 409);
    const result = await response.json() as { code: string; error: string };
    expect(result.code).toBe(code);
    if (code.startsWith('PI_')) expect(result.error).toMatch(/session/i);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|auth.json|settings.json/);
    expect(f.installation.enabled).toBe(false);
    if (kind === 'missing permission' || kind === 'missing route') expect(state.reads).toEqual([]);
    if (code === 'PI_MODEL_REQUIRED') expect(state.reads.every(read => read.url.endsWith('/settings.json'))).toBe(true);
  });
  it('does not demand inference setup for a package that declares no inference', async () => {
    const f = fixture(); f.installation.enabled = false; f.release.requestedCapabilities = [];
    expect((await f.enable()).status).toBe(200);
    expect(state.reads).toEqual([]);
  });
});
