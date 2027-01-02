import { isDeepStrictEqual } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../../types';
import { AppError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';
import routes from '../../routes/operator-activities';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { parseOperatorManifest } from '../../operators/distribution';

const claims = {
  subject: 'owner-subject', email: 'owner@example.test', issuer: 'https://route-identity.cloudflareaccess.com',
  audiences: ['account-audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300,
};
const accessState = vi.hoisted(() => ({ active: true, realIdentity: false, adminGroups: [] as string[] }));
vi.mock('../../lib/access', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/access')>();
  return { ...actual,
    requireOperatorHumanContext: async () => {
      if (!accessState.active) throw new AppError('FORBIDDEN', 403, 'Human Access authentication required');
      return { human: claims, accessJwt: 'private.access.jwt' };
    },
    operatorAccessSessionCurrent: async () => accessState.active,
    observeOperatorAccessIdentity: async (...args: Parameters<typeof actual.observeOperatorAccessIdentity>) =>
      accessState.realIdentity ? actual.observeOperatorAccessIdentity(...args)
        : { status: 'current', groups: [], routingGroups: [] },
    resolveAdminAccessGroup: async () => accessState.adminGroups,
    resolveOperatorGroupIdentity: async (human: Parameters<typeof actual.resolveOperatorGroupIdentity>[0], accessJwt: string) =>
      accessState.realIdentity ? actual.resolveOperatorGroupIdentity(human, accessJwt) : human,
    authenticateRequest: async (_request: Request, bindings: Env) => {
      const record = JSON.parse((await bindings.KV.get(`user:${claims.email}`)) ?? '{}') as { role?: string };
      return { user: { email: claims.email, role: record.role }, bucketName: 'owner-bucket' };
    },
  };
});
const orchestration = vi.hoisted(() => {
  const prepared: unknown[] = [];
  return {
    prepared,
    prepare: vi.fn(async (input: unknown, _authority: unknown, _env: Env) => {
      prepared.push(input);
      return { activityId: 'prepared-activity', startCapability: 'p'.repeat(43), startExpiresAt: 1_900_000_000_000 };
    }),
    run: vi.fn(async (_activityId: string, _env: Env, _bindCapability: unknown) => {}),
  };
});
vi.mock('../../operators/orchestrator', async importOriginal => ({
  ...await importOriginal<typeof import('../../operators/orchestrator')>(),
  prepareOperatorActivity: orchestration.prepare,
  runOperatorActivity: orchestration.run,
}));

const summary = {
  activityId: 'activity-1', operatorId: 'reviewer', executionStatus: 'running', cleanupStatus: 'pending',
  collectionStatus: 'unavailable', attention: false, sessionId: 'session-1', source: 'Repository dispatch',
  updatedAt: 1_800_000_000_000,
};

const application = { controlVersion: 1, configurationSchema: { type: 'object', properties: {
  automation: { type: 'object', properties: {
    enabled: { type: 'boolean', default: false }, interval: { type: 'integer', default: 900 },
  } },
} }, schedule: { enabledPath: '/automation/enabled', intervalSecondsPath: '/automation/interval' } };
const repositoryUrl = 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher';
// Match acquisition's serialized normalized manifest, not the release asset's raw wire.
const manifest = (overrides: Record<string, unknown> = {}) => parseOperatorManifest(JSON.stringify({ schemaVersion: 1, interfaceVersion: 1,
  id: 'test-application', name: 'Test application', description: 'Package-owned workflow',
  coreVersion: '1', intentVersion: '1', profile: 'dispatcher', inputSchema: { type: 'object' },
  requiredCapabilities: ['fetch'], artifact: { path: '/bundle.json', sha256: 'a'.repeat(64) }, ...overrides }), 'https://github.com/');

function fixture() {
  const activity = {
    ownsPrepared: vi.fn(async () => true),
    getPreparedInstallationId: vi.fn(async () => null),
    start: vi.fn(async () => ({ ok: true, phase: 'queued' })),
    cancelDrive: vi.fn(async () => ({ ok: true, state: { status: 'cancel-requested' } })),
    getBrowserDetail: vi.fn(async (): Promise<typeof summary & { checkpoint: unknown; result: unknown }> =>
      ({ ...summary, checkpoint: { step: 1 }, result: null })),
    getDispatcherDiagnostics: vi.fn(async (ownerKey: string) => ownerKey === await operatorOwnerKey(claims)
      ? { version: 1, activityId: summary.activityId, consistency: 'stable-binding',
        parent: { executionStatus: 'running' }, sdk: { status: 'unavailable', reason: 'unbound' } } : null),
    getBrowserSummary: vi.fn(async (_ownerKey: string): Promise<(typeof summary & {
      operatorName?: string; context?: string }) | null> => null),
    collectBrowserResult: vi.fn(async () => ({ ok: true, detail: { ...summary, executionStatus: 'completed', result: { report: 'ready' } } })),
  };
  const registry = {
    getManagementControls: async () => ({ revision: 1, managers: { users: [], groups: [] } }),
    listOwnedActivities: vi.fn(async () => [summary]),
    listOwnedActivityPage: vi.fn(async (_owner: string, _cursor: string | null): Promise<{
      items: typeof summary[]; nextCursor: string | null; workingCount: number;
      unreadCount: number; latestSequence: number }> =>
      ({ items: [summary], nextCursor: null, workingCount: 1, unreadCount: 1, latestSequence: 1 })),
    acknowledgeOwnedActivities: vi.fn(async () => ({ unreadCount: 0 })),
    markRunNotificationsRead: async (owner: typeof claims, receipt: string) => owner.subject === claims.subject && receipt === 'a'.repeat(64),
    getOwnedActivity: vi.fn(async (_ownerId: string, activityId: string) => activityId === summary.activityId ? summary : null),
    resolveManagementExecution: vi.fn(async (_id: string): Promise<unknown> => ({ ok: false, reason: 'not-found' })),
  };
  const kv = createMockKV();
  kv._store.set('user:owner@example.test', JSON.stringify({ role: 'user', accessTier: 'advanced' }));
  const env = {
    ENTERPRISE_MODE: 'active', KV: kv,
    OPERATOR_REGISTRY: { getByName: () => registry },
    OPERATOR_ACTIVITY: { getByName: () => activity },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => error instanceof AppError
    ? c.json(error.toJSON(), error.statusCode as never)
    : c.json({ error: 'Internal error' }, 500));
  app.route('/api/operator-activities', routes);
  const waitUntil = vi.fn();
  const loopback = vi.fn(({ props }: { props: { activityId: string; generation: number } }) =>
    ({ fetch: vi.fn(), props }) as unknown as Fetcher);
  let githubTransport: (request: Request) => Promise<Response> = async () => Response.json({
    id: 424242, full_name: 'acme/updates', default_branch: 'trunk' });
  const setGithub = (handler: typeof githubTransport) => { githubTransport = handler; };
  const request = (path = '', method = 'GET', body?: unknown, csrf = true, bindings: Env = env,
    headers: Record<string, string> = {}) => app.request(
    `https://enterprise.example.test/api/operator-activities${path}`,
    { method, headers: {
      'content-type': 'application/json', 'cf-access-authenticated-user-email': claims.email,
      ...(csrf ? { 'x-requested-with': 'XMLHttpRequest' } : {}), ...headers,
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, bindings,
    { waitUntil, passThroughOnException: vi.fn(), props: {}, exports: { OperatorRuntimeCapability: loopback, GitHubInterceptor: () => ({ fetch: (request: Request) => githubTransport(request) }) } },
  );
  return { activity, registry, env, kv, app, request, waitUntil, loopback, setGithub };
}

beforeEach(() => {
  vi.clearAllMocks(); orchestration.prepared.length = 0;
  accessState.active = true; accessState.realIdentity = false; accessState.adminGroups = [];
});

describe('REQ-OPERATOR-027: authenticated owned activity browser surfaces', () => {
  it('REQ-OPERATOR-027: retired private failure inspection returns 404 for the approved owner', async () => {
    const f = fixture();
    const previousEmail = claims.email;
    try {
      claims.email = 'nikola.novoselec@gmail.com';
      f.env.CLOUDFLARE_WORKER_NAME = 'codeflare-enterprise-integration';
      f.registry.getOwnedActivity.mockResolvedValue({ ...summary, activityId: '9024a801-8bbd-426a-8330-59fdf5b8d688' });
      const response = await f.request('/9024a801-8bbd-426a-8330-59fdf5b8d688/failure-inspection');
      expect(response.status).toBe(404);
    } finally { claims.email = previousEmail; }
  });
  it.each([undefined, application])('previews authorized pinned schema and optional application metadata %j without interpreting business inputs', async metadata => {
    const f = fixture();
    const inputSchema = { type: 'object', properties: { request: { type: 'string' } } };
    const selected = { operator: { id: 'operator-1', profile: 'dispatcher', repositoryUrl,
      invokers: { users: [claims.email], groups: [] } },
      release: { tagName: 'v0.1.47' }, manifestJson: JSON.stringify(manifest({ inputSchema, application: metadata })),
      installation: { id: 'installation-1', revision: 5, configurationJson: JSON.stringify({ private: 'DO_NOT_PROJECT' }) } };
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: true, value: selected });
    const response = await f.request('/installations/installation-1/preview?repository=foreign/repo&guidedMode=repository');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'Test application', description: 'Package-owned workflow',
      version: 'v0.1.47', revision: 5, guidedAssessment: false, guidedMode: null, inputSchema, application: metadata ?? null });
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: false, reason: 'disabled' });
    expect((await f.request('/installations/installation-1/preview')).status).toBe(404);
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: true, value: { ...selected,
      operator: { ...selected.operator, invokers: { users: [], groups: [] } } } });
    expect((await f.request('/installations/installation-1/preview')).status).toBe(404);
    expect(orchestration.prepared).toEqual([]);
  });
  it.each([
    { operatorInference: true, installationInference: true },
    { operatorInference: true, installationInference: false },
    { operatorInference: false, installationInference: true },
    { operatorInference: false, installationInference: false },
  ])('REQ-OPERATOR-058: AC1 preview never requires a source Host even at the admitted inference intersection (operator=$operatorInference installation=$installationInference)', async policy => {
    const f = fixture();
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: true, value: {
      operator: { id: 'operator-1', profile: 'dispatcher', repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher',
        invokers: { users: [claims.email], groups: [] }, policy: { capabilities: policy.operatorInference ? ['fetch', 'inference'] : ['fetch'] } },
      installation: { id: 'installation-1', revision: 5, releaseId: 'release-1', configurationJson: '{}',
        policy: { capabilities: policy.installationInference ? ['fetch', 'inference'] : ['fetch'], resourceProfileId: null } },
      release: { tagName: 'v0.1.2' }, manifestJson: JSON.stringify(manifest({ name: 'Renovate Dispatcher', inputSchema: {
        type: 'object', additionalProperties: false, required: ['repository', 'pullRequest'],
        properties: { repository: { type: 'string' }, pullRequest: { type: 'integer', minimum: 1 } } } })),
    } });
    const response = await f.request('/installations/installation-1/preview?requiresSourceHost=false&sourceSession=caller-source');
    expect(response.status).toBe(200);
    // Public preview contract: inference eligibility does not require a Host picker,
    // and URL-supplied source hints never choose the execution principal.
    const preview = await response.json();
    expect(preview).toMatchObject({ name: 'Renovate Dispatcher', version: 'v0.1.2', revision: 5,
      guidedAssessment: false, guidedMode: null, application: null });
    expect(preview).not.toHaveProperty('requiresSourceHost');
  });

  it('returns a side-effect-free safe summary collection for the exact human account', async () => {
    const { request, registry, activity } = fixture();
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [summary] });
    expect(registry.listOwnedActivities).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(activity.getBrowserDetail).not.toHaveBeenCalled();
    expect(activity.start).not.toHaveBeenCalled();
    expect(activity.cancelDrive).not.toHaveBeenCalled();
    expect(activity.collectBrowserResult).not.toHaveBeenCalled();
    expect(JSON.stringify(await registry.listOwnedActivities.mock.results[0]?.value)).not.toContain('private.access.jwt');
  });

  it('REQ-OPERATOR-059: opening acknowledges only the authenticated owner through the observed sequence and requires CSRF', async () => {
    const { request, registry } = fixture();
    const page = await request('?limit=5');
    expect(await page.json()).toMatchObject({ unreadCount: 1, latestSequence: 1 });
    expect((await request('/read', 'POST', { through: 1 }, false)).status).toBe(403);
    expect((await request('/read', 'POST', { through: -1 })).status).toBe(400);
    const acknowledged = await request('/read', 'POST', { through: 1 });
    expect(acknowledged.status).toBe(200);
    expect(await acknowledged.json()).toEqual({ unreadCount: 0 });
    expect(registry.acknowledgeOwnedActivities).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/), 1);
  });

  it('requires CSRF and a current owner receipt to mark run notifications read', async () => {
    const { request } = fixture();
    const path = '/notifications/read';
    const body = { receipt: 'a'.repeat(64) };
    expect((await request(path, 'POST', body, false)).status).toBe(403);
    expect((await request(path, 'POST', { ...body, ownerKey: 'b'.repeat(64) })).status).toBe(400);
    expect((await request(path, 'POST', { receipt: 'b'.repeat(64) })).status).toBe(409);
    const response = await request(path, 'POST', body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ marked: true });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps the retired explicit activation route closed even for a current administrator', async () => {
    const f = fixture();
    f.kv._store.set(`user:${claims.email}`, JSON.stringify({ role: 'admin' }));
    const effects: string[] = [];
    Object.assign(f.registry, { activateProspectiveRenovate: async () => { effects.push('legacy activation'); throw Error('Retired activation called'); } });
    f.setGithub(async () => { effects.push('GitHub'); return Response.json({}); });
    for (const command of [
      { installationId: 'installation', revision: 1 },
      { installationId: 'installation', sessionId: 'session0001', sessionGeneration: 3 },
      { installationId: 'installation', activatedAt: '2000-01-01T00:00:00Z', repository: 'foreign/repo' },
    ]) expect((await f.request('/renovate/activation', 'POST', command)).status).toBe(404);
    expect((await f.request('/renovate/activation', 'POST', {}, false)).status).toBe(403);
    accessState.active = false;
    expect((await f.request('/renovate/activation', 'POST', {})).status).toBe(403);
    expect(effects).toEqual([]);
  });

  it('REQ-OPERATOR-041: reads detail and result only after the durable index proves exact ownership without mutation', async () => {
    const { request, registry, activity, waitUntil } = fixture();
    const detail = await request('/activity-1');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ activityId: 'activity-1', checkpoint: { step: 1 }, result: null });
    const result = await request('/activity-1/result');
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ activityId: 'activity-1', checkpoint: { step: 1 }, result: null });
    const diagnostics = await request('/activity-1/diagnostics');
    expect(diagnostics.status).toBe(200);
    expect(diagnostics.headers.get('cache-control')).toBe('no-store');
    expect(await diagnostics.json()).toMatchObject({ version: 1, activityId: 'activity-1',
      consistency: 'stable-binding', sdk: { status: 'unavailable', reason: 'unbound' } });
    expect((await request('/activity-1/diagnostics?sql=SELECT+1')).status).toBe(400);

    registry.getOwnedActivity.mockResolvedValueOnce(null);
    expect((await request('/another-owner/result')).status).toBe(404);
    expect(activity.start).not.toHaveBeenCalled();
    expect(activity.cancelDrive).not.toHaveBeenCalled();
    expect(activity.collectBrowserResult).not.toHaveBeenCalled();
    expect(orchestration.prepare).not.toHaveBeenCalled();
    expect(orchestration.run).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('REQ-OPERATOR-057: another owner cannot read private run detail, results or diagnostic exports by ID', async () => {
    const { request, registry } = fixture();
    registry.getOwnedActivity.mockResolvedValue(null);
    for (const suffix of ['', '/result', '/diagnostics/v2', '/diagnostics/v2/history', '/diagnostics/v2/export']) {
      const denied = await request(`/activity-1${suffix}`);
      expect(denied.status).toBe(404);
      expect(denied.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('REQ-OPERATOR-041: browser result stays owner-scoped even when another account knows the ID', async () => {
    const { request, registry, activity } = fixture();
    registry.getOwnedActivity.mockResolvedValue(null);
    const denied = await request('/activity-1/result');
    expect(denied.status).toBe(404);
    expect((await request('/activity-1/diagnostics')).status).toBe(404);
    expect(activity.getBrowserDetail).not.toHaveBeenCalled();
    expect(activity.collectBrowserResult).not.toHaveBeenCalled();
  });

  it('REQ-OPERATOR-027: recovers missing historical display metadata on the owner page without exposing result bytes', async () => {
    const { request, activity } = fixture();
    const ownerKey = await operatorOwnerKey(claims);
    activity.getBrowserSummary.mockImplementation(async key => key === ownerKey
      ? { ...summary, operatorName: 'Renovate Dispatcher', context: 'owner/repo · PR #42',
          executionStatus: 'completed', updatedAt: summary.updatedAt + 1000 } : null);
    const response = await request('?limit=5');
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({ items: [{ activityId: 'activity-1',
      operatorName: 'Renovate Dispatcher', context: 'owner/repo · PR #42', executionStatus: 'running',
      updatedAt: summary.updatedAt }], nextCursor: null, workingCount: 1, unreadCount: 1, latestSequence: 1 });
    expect(JSON.stringify(payload)).not.toContain('checkpoint');
    expect(JSON.stringify(payload)).not.toContain('result');
    expect(await (await request()).json()).toEqual({ items: [summary] });
  });

  it('REQ-OPERATOR-027: preserves indexed status and existing metadata; ignores unavailable or mismatched Activity projections', async () => {
    const { request, registry, activity } = fixture();
    const indexed = { ...summary, operatorName: 'Pinned name', context: 'existing/repo · PR #7' };
    registry.listOwnedActivityPage.mockResolvedValue({ items: [indexed], nextCursor: 'activity-1',
      workingCount: 3, unreadCount: 2, latestSequence: 5 });
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorName: 'Different name',
      context: 'other/repo · PR #8', executionStatus: 'completed' });
    expect(await (await request('?limit=5')).json()).toMatchObject({ items: [{ operatorName: 'Pinned name',
      context: 'existing/repo · PR #7', executionStatus: 'running' }], nextCursor: 'activity-1',
      workingCount: 3, unreadCount: 2, latestSequence: 5 });
    const firstItem = async () => {
      const page = await (await request('?limit=5')).json() as { items: Array<Record<string, unknown>> };
      return page.items[0];
    };
    registry.listOwnedActivityPage.mockResolvedValue({ items: [summary], nextCursor: null,
      workingCount: 3, unreadCount: 2, latestSequence: 5 });
    activity.getBrowserSummary.mockResolvedValue({ ...summary, activityId: 'another-activity', operatorName: 'Foreign name' });
    expect(await firstItem()).not.toHaveProperty('operatorName');
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorId: 'foreign-operator', operatorName: 'Foreign name' });
    expect(await firstItem()).not.toHaveProperty('operatorName');
    activity.getBrowserSummary.mockResolvedValue(null);
    expect(await firstItem()).toEqual(summary);
    activity.getBrowserSummary.mockRejectedValueOnce(new Error('Read unavailable'));
    expect(await firstItem()).toEqual(summary);
    const nameOnly = { ...summary, operatorName: 'Pinned name' };
    registry.listOwnedActivityPage.mockResolvedValue({ items: [nameOnly], nextCursor: null,
      workingCount: 3, unreadCount: 2, latestSequence: 5 });
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorName: 'Other name',
      context: 'owner/repo · PR #42' });
    expect(await firstItem()).toEqual(nameOnly);
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorName: 'Pinned name',
      context: 'owner/repo · PR #42' });
    expect(await firstItem()).toMatchObject({ operatorName: 'Pinned name', context: 'owner/repo · PR #42' });
    const contextOnly = { ...summary, context: 'pinned/repo · PR #7' };
    registry.listOwnedActivityPage.mockResolvedValue({ items: [contextOnly], nextCursor: null,
      workingCount: 3, unreadCount: 2, latestSequence: 5 });
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorName: 'Other name',
      context: 'owner/repo · PR #42' });
    expect(await firstItem()).toEqual(contextOnly);
    activity.getBrowserSummary.mockResolvedValue({ ...summary, operatorName: 'Other name',
      context: 'pinned/repo · PR #7' });
    expect(await firstItem()).toMatchObject({ operatorName: 'Other name', context: 'pinned/repo · PR #7' });
  });

  it('REQ-OPERATOR-027: exposes five owner-scoped entries and all-working count using a validated stable cursor', async () => {
    const { request, registry } = fixture();
    registry.listOwnedActivityPage.mockImplementation(async (_owner: string, cursor: string | null) => ({
      items: cursor ? [{ ...summary, activityId: 'activity-6' }] : Array.from({ length: 5 }, (_, i) =>
        ({ ...summary, activityId: `activity-${i + 1}` })), nextCursor: cursor ? null : 'activity-5', workingCount: 92,
      unreadCount: 3, latestSequence: 5 }));
    const first = await request('?limit=5');
    expect(first.status).toBe(200);
    const firstPage = await first.json() as { nextCursor: string | null; workingCount: number;
      items: Array<{ activityId: string }> };
    expect(firstPage).toMatchObject({ nextCursor: 'activity-5', workingCount: 92 });
    expect(firstPage.items.map(item => item.activityId))
      .toEqual(['activity-1', 'activity-2', 'activity-3', 'activity-4', 'activity-5']);
    const next = await request('?limit=5&after=activity-5');
    expect(await next.json()).toMatchObject({ items: [{ activityId: 'activity-6' }], workingCount: 92 });
    expect(registry.listOwnedActivityPage).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/), 'activity-5');
    expect((await request('?limit=5&after=invalid%20cursor')).status).toBe(400);
    registry.listOwnedActivityPage.mockRejectedValueOnce(new Error('Activity history changed'));
    const stale = await request('?limit=5&after=activity-5');
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'HISTORY_CHANGED' });
    expect((await request('?limit=6')).status).toBe(400);
  });

  it('REQ-OPERATOR-041: browser GET preserves original Review reports and settled Dispatcher assessment without collection', async () => {
    const { request, activity } = fixture();
    const review = { schemaVersion: 1, activityId: 'activity-1', activityGeneration: 1, generation: 1,
      repositoryId: 138, pullRequest: 34, status: 'incomplete', cleanup: 'stopped',
      originalReports: [{ lane: 'code-reviewer', findings: [{ id: 'unresolved', message: 'Still open' }] }],
      history: { clear: false }, presentation: { check: { conclusion: 'failure', summary: 'Review findings' } } };
    activity.getBrowserDetail.mockResolvedValueOnce({ ...summary, executionStatus: 'completed',
      checkpoint: null, result: review });
    const first = await request('/activity-1/result');
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ result: { originalReports: review.originalReports,
      presentation: { check: { conclusion: 'failure' } } } });
    const assessment = { repository: 'owner/repo', pullRequest: 17, readOnly: true,
      evidence: { complete: false, stale: false, truncated: false, bot: 'renovate[bot]' } };
    activity.getBrowserDetail.mockResolvedValueOnce({ ...summary, executionStatus: 'completed',
      checkpoint: null, result: assessment });
    const second = await request('/activity-1/result');
    expect(await second.json()).toMatchObject({ result: assessment });
    expect(activity.collectBrowserResult).not.toHaveBeenCalled();
  });

  it('does not expose the retired failed-submission diagnostic', async () => {
    const { request } = fixture();
    expect((await request('/activity-1/diagnostic')).status).toBe(404);
  });

  it('returns detail and collects a result only after the durable index proves exact ownership', async () => {
    const { request, registry, activity } = fixture();
    const detail = await request('/activity-1');
    expect(detail.status).toBe(200);
    const detailBody = await detail.json();
    expect(detailBody).toMatchObject({ activityId: 'activity-1', checkpoint: { step: 1 }, result: null });
    expect(JSON.stringify(detailBody)).not.toContain('private.access.jwt');
    const result = await request('/activity-1/result', 'POST', {});
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ activityId: 'activity-1', executionStatus: 'completed', result: { report: 'ready' } });

    registry.getOwnedActivity.mockResolvedValueOnce(null);
    expect((await request('/another-owner')).status).toBe(404);
    expect(activity.getBrowserDetail).toHaveBeenCalledTimes(1);
    expect(activity.collectBrowserResult).toHaveBeenCalledTimes(1);
  });

  it('prepares a bounded activity through the verified human request boundary', async () => {
    const { request } = fixture();
    const response = await request('', 'POST', { operatorId: 'reviewer', invocation: { repository: 'owner/repo' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ activityId: 'prepared-activity', startCapability: 'p'.repeat(43) });
    expect(orchestration.prepare).toHaveBeenCalledWith({ operatorId: 'reviewer', invocation: { repository: 'owner/repo' } },
      { human: claims, accessJwt: 'private.access.jwt' }, expect.anything());
  });

  it('starts a just-prepared activity only through its exact durable owner binding', async () => {
    const { request, activity, waitUntil } = fixture();
    const prepared = await request('', 'POST', { operatorId: 'reviewer', invocation: { repository: 'owner/repo' } });
    expect(prepared.status).toBe(201);
    const body = await prepared.json() as { activityId: string; startCapability: string };

    const started = await request(`/${body.activityId}/start`, 'POST', { capability: body.startCapability });
    expect(started.status).toBe(200);
    expect(activity.ownsPrepared).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]{64}$/));
    expect(activity.start).toHaveBeenCalledWith(body.startCapability);
    expect(orchestration.run).toHaveBeenCalledWith(body.activityId, expect.anything(), expect.any(Function));
    const bindLoopback = orchestration.run.mock.calls[0]?.[2] as (activityId: string, generation: number) => Fetcher;
    const capability = bindLoopback(body.activityId, 3);
    expect(capability).toMatchObject({ props: { activityId: body.activityId, generation: 3 } });
    expect(waitUntil).toHaveBeenCalledOnce();
  });

  it.each(['foreign', 'absent-prepared-proof'] as const)('refuses %s start and foreign cancellation without changing execution', async boundary => {
    const { request, activity } = fixture();
    const execution = { status: 'prepared', starts: [] as string[], cancellations: 0 };
    activity.start.mockImplementation(async () => {
      execution.status = 'queued'; execution.starts.push('s'.repeat(43));
      return { ok: true, phase: 'queued' };
    });
    activity.cancelDrive.mockImplementation(async () => {
      execution.status = 'cancel-requested'; execution.cancellations++;
      return { ok: true, state: { status: 'cancel-requested' } };
    });
    activity.ownsPrepared.mockResolvedValue(false);
    const before = structuredClone(execution);
    const id = boundary === 'foreign' ? 'foreign-activity' : 'prepared-activity';
    expect((await request(`/${id}/start`, 'POST', { capability: 's'.repeat(43) })).status).toBe(404);
    expect((await request(`/${id}/cancel`, 'POST', {})).status).toBe(404);
    expect(execution).toEqual(before);
  });

  it('continues only durable waiting work through an explicit owner-authenticated POST', async () => {
    const { request, activity, waitUntil } = fixture();
    activity.getBrowserDetail.mockResolvedValueOnce({ ...summary, executionStatus: 'waiting',
      checkpoint: { step: 2 }, result: null });

    const continued = await request('/activity-1/continue', 'POST', {});

    expect(continued.status).toBe(202);
    expect(await continued.json()).toEqual({ ok: true, phase: 'queued' });
    expect(orchestration.run).toHaveBeenCalledWith('activity-1', expect.anything(), expect.any(Function));
    expect(waitUntil).toHaveBeenCalledOnce();

    activity.getBrowserDetail.mockResolvedValueOnce({ ...summary, checkpoint: { step: 1 }, result: null });
    expect((await request('/activity-1/continue', 'POST', {})).status).toBe(409);
    expect((await request('/activity-1/continue', 'POST', {}, false)).status).toBe(403);
    expect(orchestration.run).toHaveBeenCalledTimes(1);
  });

  it('uses CSRF-protected POST start and cancellation while composing the existing activity methods', async () => {
    const { request, activity, waitUntil } = fixture();
    expect((await request('/activity-1/start', 'POST', { capability: 's'.repeat(43) }, false)).status).toBe(403);
    expect((await request('/activity-1/start', 'GET')).status).toBe(404);

    const started = await request('/activity-1/start', 'POST', { capability: 's'.repeat(43) });
    expect(started.status).toBe(200);
    expect(activity.start).toHaveBeenCalledWith('s'.repeat(43));
    expect(orchestration.run).toHaveBeenCalledWith('activity-1', expect.anything(), expect.any(Function));
    expect(waitUntil).toHaveBeenCalledOnce();
    activity.getBrowserSummary.mockResolvedValue({ ...summary, executionStatus: 'cancel-requested' });
    const cancelled = await request('/activity-1/cancel', 'POST', {});
    expect(cancelled.status).toBe(200);
    expect(activity.cancelDrive).toHaveBeenCalledOnce();
  });

  it('REQ-OPERATOR-016/104: cancellation acknowledgement satisfies the strict summary wire contract after configuration revocation', async () => {
    const f = fixture();
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: false, reason: 'disabled' });
    f.activity.getBrowserSummary.mockResolvedValue({ ...summary, executionStatus: 'cancel-requested' });
    const response = await f.request('/activity-1/cancel', 'POST', {});
    expect(response.status).toBe(200);
    // Intentional wire contract: detail-only fields must not break the strict browser summary decoder.
    expect(await response.json()).toEqual({ ...summary, executionStatus: 'cancel-requested',
      updatedAt: new Date(summary.updatedAt).toISOString() });
    expect((await f.request('/activity-1/cancel', 'POST', {}, false)).status).toBe(403);
    expect((await f.request('/foreign/cancel', 'POST', {})).status).toBe(404);
  });

  it('REQ-OPERATOR-104: unavailable cancel projection never returns incompatible success JSON', async () => {
    const f = fixture();
    f.activity.getBrowserSummary.mockResolvedValue(null);
    const response = await f.request('/activity-1/cancel', 'POST', {});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'CANCELLATION_NOT_CONFIRMED' });
  });

  it('is unavailable outside enterprise without reading the activity index', async () => {
    const { request, registry, env } = fixture();
    expect((await request('', 'GET', undefined, true, { ...env, ENTERPRISE_MODE: 'inactive' })).status).toBe(404);
    expect(registry.listOwnedActivities).not.toHaveBeenCalled();
  });
});

describe('REQ-OPERATOR-060: retired publication route', () => {
  it('has no publisher even for the authenticated owner with a prior session command', async () => {
    const f = fixture();
    const command = { sessionId: 'session-1', sessionGeneration: 3 };
    f.kv._store.set('user:owner@example.test', JSON.stringify({ role: 'admin', accessTier: 'advanced' }));
    expect((await f.request('/activity-1/publish', 'POST', command, false)).status).toBe(403);
    for (const body of [command, { ...command, repository: 'foreign/repo' }]) {
      expect((await f.request('/activity-1/publish', 'POST', body)).status).toBe(404);
    }
    expect((await f.request('/activity-1/result')).status).toBe(200);
  });
});

describe('REQ-OPERATOR-061: generic application controls', () => {
  function activationFixture() {
    const f = fixture();
    const selected = { installation: { id: 'application-install', revision: 2, enabled: true,
      policy: { capabilities: ['fetch'], resourceProfileId: null },
      configurationJson: JSON.stringify({ automation: { enabled: true, interval: 900 } }) },
      operator: { operatorId: 'application', revision: 1, profile: 'dispatcher', repositoryUrl,
        invokers: { users: [claims.email], groups: [] } },
      release: { id: 'release', bundleDigest: 'a'.repeat(64) }, controlsRevision: 1,
      manifestJson: JSON.stringify(manifest({ application })) };
    f.registry.resolveManagementExecution.mockResolvedValue({ ok: true, value: selected });
    const admitted: unknown[] = [], effects: string[] = [];
    const forbidden = (name: string): never => { effects.push(name); throw Error(`Unexpected ${name}`); };
    const activation = { outcome: 'accepted' as 'accepted' | 'refused' | 'lost' };
    Object.assign(f.registry, { activateApplicationSchedule: async (input: unknown) => {
      admitted.push(input);
      if (activation.outcome === 'lost') throw Error('Activation acknowledgement lost');
      return activation.outcome === 'refused' ? { ok: false, reason: 'changed' }
        : { ok: true, activatedAt: '2026-09-28T00:00:00.000Z' };
    } });
    Object.assign(f.env, { USAGE_DB: { prepare: () => forbidden('session lookup') },
      CONTAINER: { idFromName: () => forbidden('container'), getByName: () => forbidden('container') } });
    f.kv._store.set(`user:${claims.email}`, JSON.stringify({ role: 'admin' }));
    f.setGithub(async () => forbidden('GitHub discovery'));
    return { ...f, selected, activation, admitted, effects,
      command: { installationId: 'application-install', revision: 2 } };
  }

  it('REQ-OPERATOR-216: personal consent requires the owner, current Schedule and automation rights, not administrator access', async () => {
    const f = activationFixture();
    const key = await operatorOwnerKey(claims);
    const everyone = { mode: 'everyone', users: [], groups: [] };
    const permissions = { use: everyone, schedule: everyone, createPrivate: everyone, manageShared: everyone };
    const limits = { automatic: true };
    const installation = { ...f.selected.installation, personalOwnerKey: key };
    f.kv._store.set(`user:${claims.email}`, JSON.stringify({ role: 'user', subscriptionTier: 'standard' }));
    Object.assign(f.selected, { installation, sourceLimits: limits });
    Object.assign(f.registry, { getManagementControls: async () => ({ revision: 1, managers: everyone, permissions }),
      deactivatePersonalSchedule: async () => ({ ok: true, value: { revision: 3 } }) });
    const activate = () => f.request('/automatic/activation', 'POST', f.command);
    expect((await activate()).status).toBe(202);
    expect(f.admitted).toHaveLength(1);
    const stop = '/automatic/deactivation';
    expect((await f.request(stop, 'POST', f.command, false)).status).toBe(403);
    expect((await f.request(stop, 'POST', { ...f.command, ownerKey: key })).status).toBe(400);
    expect(await (await f.request(stop, 'POST', f.command)).json()).toEqual({ revision: 3 });
    installation.personalOwnerKey = 'b'.repeat(64);
    expect((await activate()).ok).toBe(false);
    expect((await f.request(stop, 'POST', f.command)).ok).toBe(false);
    installation.personalOwnerKey = key; limits.automatic = false;
    expect((await activate()).ok).toBe(false);
    limits.automatic = true; permissions.schedule = { ...everyone, mode: 'nobody' };
    expect((await activate()).status).toBe(403);
    expect(f.admitted).toHaveLength(1);
    expect(f.effects).toEqual([]);
  });

  it('REQ-OPERATOR-247: only an eligible manager can opt in on a personal Catalog schedule', async () => {
    const f = activationFixture();
    const everyone = { mode: 'everyone', users: [], groups: [] };
    const managers = { users: [claims.email], groups: [] };
    const reviewManagers = { ...managers, mode: 'selected' };
    const permissions = { use: everyone, schedule: everyone, createPrivate: everyone, manageShared: reviewManagers };
    f.kv._set(`user:${claims.email}`, { role: 'user', subscriptionTier: 'standard' });
    const policy = { capabilities: ['catalog-review', 'inference'], resourceProfileId: null };
    Object.assign(f.registry, { getManagementControls: async () => ({ revision: 1, managers, permissions }) });
    Object.assign(f.selected, { sourceLimits: { automatic: true }, reviewManagers,
      manifestJson: JSON.stringify(manifest({ application, requiredCapabilities: policy.capabilities })) });
    Object.assign(f.selected.installation, { personalOwnerKey: await operatorOwnerKey(claims), catalog: true, policy });
    Object.assign(f.selected.operator, { policy, managers, useAudience: everyone, scheduleAudience: everyone, catalogAudience: everyone });
    Object.assign(f.selected.release, { requestedCapabilities: policy.capabilities });
    const activate = (command: object) => f.request('/automatic/activation', 'POST', command);
    const consent = { ...f.command, catalogReview: true };
    expect((await activate(f.command)).status).toBe(403);
    expect((await activate(consent)).status).toBe(202);
    expect(f.admitted).toMatchObject([{ authority: { delegation: { catalogReview: true } } }]);
    managers.users = [];
    expect((await activate(consent)).status).toBe(403);
    managers.users = [claims.email];
    reviewManagers.mode = 'nobody';
    expect((await activate(consent)).status).toBe(403);
    reviewManagers.mode = 'selected';
    Object.assign(f.selected.installation, { catalog: false });
    expect((await activate(consent)).status).toBe(403);
  });

  it('activates only the declared schedule with revision and verified delegation, without a workspace or GitHub discovery', async () => {
    const f = activationFixture();
    const response = await f.request('/automatic/activation', 'POST', f.command);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ activatedAt: '2026-09-28T00:00:00.000Z' });
    expect(f.admitted).toEqual([{ ...f.command, authority: { human: { ...claims, groups: [] },
      accessJwt: 'private.access.jwt', delegation: { version: 1, routingGroups: [] } } }]);
    expect(f.effects).toEqual([]);
  });

  it.each(['foreign-url', 'different-path', 'extra-artifact-field', 'missing-url'])(
    'REQ-OPERATOR-010/035: refuses automatic activation for %s stored artifact without registering work', async fault => {
      const f = activationFixture();
      const stored = JSON.parse(f.selected.manifestJson);
      if (fault === 'foreign-url') stored.artifact.url = 'https://foreign.example.test/bundle.json';
      if (fault === 'different-path') stored.artifact.url = 'https://github.com/other-bundle.json';
      if (fault === 'extra-artifact-field') stored.artifact.authority = 'PRIVATE_ARTIFACT_AUTHORITY';
      if (fault === 'missing-url') delete stored.artifact.url;
      f.selected.manifestJson = JSON.stringify(stored);
      const response = await f.request('/automatic/activation', 'POST', f.command);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain('PRIVATE_ARTIFACT_AUTHORITY');
      expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
    });

  it.each(['stale', 'unavailable', 'no-invocation-grant', 'nonadmin', 'unverified-human', 'csrf'])('rejects %s activation without registering or discovering work', async fault => {
    const f = activationFixture();
    if (fault === 'unavailable') f.registry.resolveManagementExecution.mockResolvedValue({ ok: false, reason: 'disabled' });
    if (fault === 'no-invocation-grant') f.selected.operator.invokers.users = [];
    if (fault === 'nonadmin') f.kv._store.set(`user:${claims.email}`, JSON.stringify({ role: 'user' }));
    if (fault === 'unverified-human') accessState.active = false;
    const response = await f.request('/automatic/activation', 'POST',
      { ...f.command, revision: fault === 'stale' ? 1 : 2 }, fault !== 'csrf');
    expect(response.status).toBe(['stale', 'unavailable', 'no-invocation-grant'].includes(fault) ? 409 : 403);
    expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
  });

  it.each([
    { installationId: 'application-install', sessionId: 'session0001', sessionGeneration: 3 },
    { installationId: 'application-install', revision: 2, sessionId: 'session0001' },
    { installationId: 'application-install', revision: 2, activatedAt: '2000-01-01T00:00:00Z' },
    { installationId: 'application-install', revision: 0 },
    { installationId: '../foreign', revision: 2 },
  ])('rejects legacy or forged automatic command %j', async command => {
    const f = activationFixture();
    expect((await f.request('/automatic/activation', 'POST', command)).status).toBe(400);
    expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
  });

  it.each(['missing-application', 'missing-schedule', 'off', 'invalid-interval', 'invalid-enabled'])('does not register %s scheduling', async fault => {
    const f = activationFixture();
    if (fault === 'missing-application') f.selected.manifestJson = JSON.stringify(manifest());
    if (fault === 'missing-schedule') f.selected.manifestJson = JSON.stringify(manifest({ application: { controlVersion: 1 } }));
    if (fault === 'off') f.selected.installation.configurationJson = '{}';
    if (fault === 'invalid-interval') f.selected.installation.configurationJson = JSON.stringify({ automation: { enabled: true, interval: 0 } });
    if (fault === 'invalid-enabled') f.selected.installation.configurationJson = JSON.stringify({ automation: { enabled: 'true', interval: 900 } });
    expect((await f.request('/automatic/activation', 'POST', f.command)).status).toBe(403);
    expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
  });

  it.each(['revoked', 'forbidden', 'unavailable', 'malformed', 'transport-error', 'changed-session', 'foreign-subject', 'foreign-email'] as const)(
    'REQ-OPERATOR-047: %s live identity cannot register; verified no-group recovery can', async fault => {
      const f = activationFixture(); accessState.realIdentity = true;
      let invalid = true;
      const identity = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = new Request(input, init);
        expect(request.url).toBe(`${claims.issuer}/cdn-cgi/access/get-identity`);
        expect(request.headers.get('cookie')).toBe('CF_Authorization=private.access.jwt');
        if (invalid && fault === 'transport-error') throw Error('Identity transport unavailable');
        if (invalid && ['revoked', 'forbidden', 'unavailable'].includes(fault)) {
          return new Response(null, { status: fault === 'revoked' ? 401 : fault === 'forbidden' ? 403 : 503 });
        }
        if (invalid && fault === 'changed-session') accessState.active = false;
        return Response.json({ user_uuid: invalid && fault === 'foreign-subject' ? 'foreign' : claims.subject,
          email: invalid && fault === 'foreign-email' ? 'foreign@example.test' : claims.email,
          ...(invalid && fault === 'malformed' ? { groups: null } : {}) });
      });
      try {
        expect((await f.request('/automatic/activation', 'POST', f.command)).status).toBe(403);
        expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
        invalid = false; accessState.active = true;
        const response = await f.request('/automatic/activation', 'POST', f.command);
        expect(response.status).toBe(202);
        expect(await response.json()).toEqual({ activatedAt: '2026-09-28T00:00:00.000Z' });
        expect(f.admitted).toEqual([{ ...f.command, authority: { human: { ...claims, groups: [] },
          accessJwt: 'private.access.jwt', delegation: { version: 1, routingGroups: [] } } }]);
        expect(f.effects).toEqual([]);
      } finally { identity.mockRestore(); }
    });

  it.each(['lost', 'refused'] as const)('does not manufacture activation success or retry a %s acknowledgement', async outcome => {
    const f = activationFixture(); f.activation.outcome = outcome;
    const response = await f.request('/automatic/activation', 'POST', f.command);
    expect(response.status).toBe(outcome === 'lost' ? 500 : 409);
    expect(f.admitted).toEqual([{ ...f.command, authority: { human: { ...claims, groups: [] },
      accessJwt: 'private.access.jwt', delegation: { version: 1, routingGroups: [] } } }]);
    expect(f.effects).toEqual([]);
  });

  it.each([{}, { request: 'owner input', repository: 'foreign/repo', automatic: false }])(
    'passes generic manual input unchanged, including %j, without host-generated business input', async invocation => {
      const f = activationFixture();
      // Scheduling OFF is not a manual invocation veto.
      f.selected.installation.configurationJson = '{}';
      const body = { installationId: f.command.installationId, invocation };
      const response = await f.request('', 'POST', body);
      expect(response.status).toBe(201);
      expect(orchestration.prepared).toEqual([body]);
      expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
    });

  it('refuses a source session even after authentication and CSRF checks', async () => {
    const f = activationFixture();
    const body = { installationId: f.command.installationId, invocation: {},
      sourceSession: { sessionId: 'session0001', sessionGeneration: 3 } };
    expect((await f.request('', 'POST', body, false)).status).toBe(403);
    accessState.active = false;
    expect((await f.request('', 'POST', body)).status).toBe(403);
    accessState.active = true;
    expect((await f.request('', 'POST', body)).status).toBe(400);
    expect((await f.request('', 'POST', { ...body, sourceSession: { sessionId: '../foreign', sessionGeneration: 0 } })).status).toBe(400);
    expect(orchestration.prepared).toEqual([]);
    expect(f.admitted).toEqual([]); expect(f.effects).toEqual([]);
  });
});

// REQ-OPERATOR-083 AC2 boundary-only controls. Retention/readback is deliberately
// exercised by dispatcher-production.test.ts through real Hono + Activity SQLite,
// not by installing nonexistent v2 methods on this route-unit stub.
describe('REQ-OPERATOR-081: v2 owner HTTP boundary', () => {
  const paths = ['/diagnostics/v2', '/diagnostics/v2/history',
    '/diagnostics/v2/records/e-1', '/diagnostics/v2/export'];
  const assertError = async (response: Response, status: number) => {
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).not.toMatch(/private\.access\.jwt|owner-subject|owner@example/);
  };
  it.each(paths)('REQ-OPERATOR-081: AC5 verified human Access is mandatory and no-store at %s', async path => {
    const f = fixture(); accessState.active = false;
    await assertError(await f.request(`/activity-1${path}`), 403);
  });
  it.each(paths)('REQ-OPERATOR-081: AC5 missing authenticated account is denied no-store at %s', async path => {
    const f = fixture(); const email = claims.email;
    try { claims.email = ''; await assertError(await f.request(`/activity-1${path}`), 401); }
    finally { claims.email = email; }
  });
  it.each(paths)('REQ-OPERATOR-081: AC5 owner-index denial precedes invalid selectors at %s', async path => {
    const f = fixture(); f.registry.getOwnedActivity.mockResolvedValue(null);
    await assertError(await f.request(`/activity-1${path}?sql=SELECT+private`), 404);
    await assertError(await f.request(`/absent${path}?cursor=invalid&cursor=duplicate`), 404);
  });
  it.each(paths)('REQ-OPERATOR-081: AC5 exact owner rejects arbitrary selectors no-store at %s', async path => {
    const f = fixture();
    for (const query of ['limit=1', 'sql=SELECT+1', 'table=private', 'body=true', 'generation=2', 'receiptAfter=0'])
      await assertError(await f.request(`/activity-1${path}?${query}`), 400);
  });
  it.each(['/diagnostics/v2', '/diagnostics/v2/records/e-1'])(
    'REQ-OPERATOR-081: AC5 summary/detail refuse even one cursor at %s', async path => {
      await assertError(await fixture().request(`/activity-1${path}?cursor=valid-looking`), 400);
    });
  it.each(['/diagnostics/v2/history', '/diagnostics/v2/export'])(
    'REQ-OPERATOR-081: AC5 history/export reject empty duplicate and overlong cursors at %s', async path => {
      const f = fixture();
      for (const query of ['cursor=', 'cursor=A&cursor=A', `cursor=${'A'.repeat(4097)}`, 'cursor=not%2Bbase64url'])
        await assertError(await f.request(`/activity-1${path}?${query}`), 400);
    });
});


// REQ-OPERATOR-091 AC6/7: this suite owns the HTTP/RPC wire and streaming adapter,
// not archive verification. Storage and native DO suites prove persisted reconstruction.
describe('REQ-OPERATOR-091: private original-owner administrator raw read adapter', () => {
  const rawPath = '/diagnostics/v2/raw';
  const cursor = 'a'.repeat(64);
  const secret = 'PRIVATE_RAW_CANARY /private/archive/token';
  const observation = { kind: 'observation' as const, observationId: 'observation-1' };
  const activityScope = { kind: 'activity' as const, activityId: 'activity-1', generation: 3 };
  type RawReadRequest = {
    view: 'discover' | 'export'; scope: typeof observation | typeof activityScope;
    cursor?: string; captureId?: string;
  };
  type Credential = { email: string; accessJwt: string };
  type Reader = (credential: Credential, request: RawReadRequest) => Promise<Response>;
  const targets = [
    { backend: 'registry' as const, scope: observation, query: 'kind=observation&observationId=observation-1' },
    { backend: 'activity' as const, scope: activityScope, query: 'kind=activity&activityId=activity-1&generation=3' },
  ];
  const views = [
    { view: 'discover' as const, suffix: '', selector: '' },
    { view: 'export' as const, suffix: '/export', selector: '&captureId=capture-1' },
  ];
  const receipt = { status: 'complete', captureId: 'capture-1', records: 1, segments: 1, bytes: 123, termination: 'eof' };
  const record = { type: 'record', stage: 'owner-response', value: { body: secret } };
  const exportBody = `${JSON.stringify(record)}\n${JSON.stringify({ type: 'complete', receipt })}\n`;

  async function rawFixture() {
    const f = fixture();
    f.kv._set(`user:${claims.email}`, { addedBy: 'setup', addedAt: '2026-01-01T00:00:00Z',
      role: 'admin', accessTier: 'advanced' });
    f.kv._store.set(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP, 'existing-configured-admin-group');
    const ownerKey = await operatorOwnerKey(claims);
    const readers: Record<'registry' | 'activity', Reader> = {
      registry: async () => new Response(null, { status: 404 }),
      activity: async () => new Response(null, { status: 404 }),
    };
    Object.assign(f.registry, { readOwnerRawCaptures: (credential: Credential, request: RawReadRequest) => readers.registry(credential, request) });
    Object.assign(f.activity, { readOwnerRawCaptures: (credential: Credential, request: RawReadRequest) => readers.activity(credential, request) });
    Object.assign(f.env, {
      OPERATOR_REGISTRY: { getByName: (name: string) => name === 'registry' ? f.registry : undefined },
      OPERATOR_ACTIVITY: { getByName: (name: string) => name === activityScope.activityId ? f.activity : undefined },
    });
    const business = { executionStatus: 'running', result: null as unknown,
      publicationStatus: 'unpublished', unreadCount: 1 };
    f.activity.start.mockImplementation(async () => { business.executionStatus = 'queued'; return { ok: true, phase: 'queued' }; });
    f.activity.cancelDrive.mockImplementation(async () => {
      business.executionStatus = 'cancel-requested'; return { ok: true, state: { status: 'cancel-requested' } };
    });
    f.activity.collectBrowserResult.mockImplementation(async () => {
      business.result = { report: 'collected' };
      return { ok: true, detail: { ...summary, executionStatus: 'completed', result: { report: 'ready' } } };
    });
    f.registry.acknowledgeOwnedActivities.mockImplementation(async () => { business.unreadCount = 0; return { unreadCount: 0 }; });
    const before = { business: structuredClone(business), users: new Map(f.kv._store) };
    const unchanged = () => {
      expect(business).toEqual(before.business);
      expect(new Map(f.kv._store)).toEqual(before.users);
    };
    // The approved data-only RPC is an intentional wire contract. A mismatched
    // credential, extra owner authority, view or scope receives no private bytes.
    const allow = (backend: 'registry' | 'activity', expected: RawReadRequest, reply: () => Response) => {
      const credential = { email: claims.email, accessJwt: 'private.access.jwt' };
      readers[backend] = async (receivedCredential, receivedRequest) => {
        const { cursor: receivedCursor, captureId: receivedCaptureId, ...required } = receivedRequest;
        const request = { ...required, ...(receivedCursor === undefined ? {} : { cursor: receivedCursor }),
          ...(receivedCaptureId === undefined ? {} : { captureId: receivedCaptureId }) };
        return isDeepStrictEqual(receivedCredential, credential) && isDeepStrictEqual(request, expected)
          ? reply() : new Response(null, { status: 404 });
      };
    };
    const binding = (scope: RawReadRequest['scope']) => ({ ownerKey, scope,
      installationId: 'installation-1', releaseId: 'release-1', captureId: 'capture-1' });
    return { ...f, readers, allow, binding, unchanged };
  }

  async function denied(response: Response, status: number) {
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).not.toMatch(/PRIVATE_RAW_CANARY|private\.access\.jwt|owner-subject|owner@example|Error:|\n\s+at /);
  }

  it.each(targets)('AC6: $backend discovery dispatches the original-owner scope and returns only one page', async target => {
    const f = await rawFixture();
    // Pre-admission observations cannot depend on an Activity ownership index.
    if (target.backend === 'registry') f.registry.getOwnedActivity.mockRejectedValue(new Error('No admitted Activity exists'));
    const page = { status: 'complete', bindings: [f.binding(target.scope)], cursor };
    f.allow(target.backend, { view: 'discover', scope: target.scope }, () => Response.json(page));
    const response = await f.request(`${rawPath}?${target.query}`, 'GET', undefined, false);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    // 'complete' describes only this locator page, not an archive certificate.
    expect(await response.json()).toEqual(page);
    f.unchanged();
  });

  it.each(targets)('AC6/7: $backend discovery and export pass the same native locator cursor without collecting another page', async target => {
    const f = await rawFixture();
    const page = { status: 'complete', bindings: [f.binding(target.scope)], cursor: null };
    f.allow(target.backend, { view: 'discover', scope: target.scope, cursor }, () => Response.json(page));
    const discovery = await f.request(`${rawPath}?${target.query}&cursor=${cursor}`);
    expect(discovery.status).toBe(200);
    expect(discovery.headers.get('cache-control')).toBe('no-store');
    expect(await discovery.json()).toEqual(page);
    f.allow(target.backend, { view: 'export', scope: target.scope, captureId: 'capture-1', cursor },
      () => new Response(exportBody, { headers: { 'content-type': 'application/x-ndjson' } }));
    const exported = await f.request(`${rawPath}/export?${target.query}&captureId=capture-1&cursor=${cursor}`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('cache-control')).toBe('no-store');
    expect(exported.headers.get('content-type')).toBe('application/x-ndjson');
    expect(await exported.text()).toBe(exportBody);
    // A target outside the selected page is not recovered by an unbounded scan.
    f.allow(target.backend, { view: 'export', scope: target.scope, captureId: 'capture-1', cursor },
      () => new Response(null, { status: 404 }));
    await denied(await f.request(`${rawPath}/export?${target.query}&captureId=capture-1&cursor=${cursor}`), 404);
    f.unchanged();
  });

  it.each([1, Number.MAX_SAFE_INTEGER])('AC6: accepts positive safe generation %s and maximum-length valid selectors', async generation => {
    const f = await rawFixture();
    const scope = { ...activityScope, generation };
    const page = { status: 'complete', bindings: [f.binding(scope)], cursor: null };
    f.allow('activity', { view: 'discover', scope }, () => Response.json(page));
    const response = await f.request(`${rawPath}?kind=activity&activityId=activity-1&generation=${generation}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(page);
    const longScope = { kind: 'observation' as const, observationId: 'a'.repeat(128) };
    const captureId = 'c'.repeat(128);
    const longExport = `${JSON.stringify(record)}\n${JSON.stringify({ type: 'complete', receipt: { ...receipt, captureId } })}\n`;
    f.allow('registry', { view: 'export', scope: longScope, captureId },
      () => new Response(longExport, { headers: { 'content-type': 'application/x-ndjson' } }));
    const exported = await f.request(`${rawPath}/export?kind=observation&observationId=${longScope.observationId}&captureId=${captureId}`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('cache-control')).toBe('no-store');
    expect(await exported.text()).toBe(longExport);
    f.unchanged();
  });

  it.each(targets)('AC6/7: $backend valid empty discovery is a page, but missing export is never empty complete success', async target => {
    const f = await rawFixture();
    const empty = { status: 'complete', bindings: [], cursor: null };
    f.allow(target.backend, { view: 'discover', scope: target.scope }, () => Response.json(empty));
    const response = await f.request(`${rawPath}?${target.query}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(empty);
    f.allow(target.backend, { view: 'export', scope: target.scope, captureId: 'capture-1' },
      () => Response.json({ code: 'RAW_CAPTURE_UNAVAILABLE' }, { status: 404 }));
    await denied(await f.request(`${rawPath}/export?${target.query}&captureId=capture-1`), 404);
    f.unchanged();
  });

  it.each(views)('AC6: $view denies missing human, inactive Access, nonenterprise and current nonadmin without effects', async view => {
    const f = await rawFixture();
    f.allow('registry', { view: view.view, scope: observation, ...(view.view === 'export' ? { captureId: 'capture-1' } : {}) },
      () => new Response(secret));
    const path = `${rawPath}${view.suffix}?${targets[0].query}${view.selector}`;
    await denied(await f.request(path, 'GET', undefined, true, f.env, { 'cf-access-authenticated-user-email': '' }), 401);
    accessState.active = false;
    await denied(await f.request(path), 403);
    accessState.active = true;
    await denied(await f.request(path, 'GET', undefined, true, { ...f.env, ENTERPRISE_MODE: 'inactive' }), 404);
    f.unchanged();
    const admin = f.kv._store.get(`user:${claims.email}`)!;
    try {
      for (const record of [{ role: 'user' }, { role: 'Admin' }, { role: 1 }, null]) {
        f.kv._set(`user:${claims.email}`, record);
        await denied(await f.request(path), 403);
        expect(f.kv._store.get(`user:${claims.email}`)).toBe(JSON.stringify(record));
      }
      f.kv._store.delete(`user:${claims.email}`);
      await denied(await f.request(path), 403);
      expect(f.kv._store.has(`user:${claims.email}`)).toBe(false);
    } finally { f.kv._store.set(`user:${claims.email}`, admin); }
    f.unchanged();
  });

  it('AC6: the existing current admin Access-group grant permits reads and its revocation denies the next request', async () => {
    const f = await rawFixture();
    const admin = f.kv._store.get(`user:${claims.email}`)!;
    try {
      f.kv._set(`user:${claims.email}`, { addedBy: 'setup', addedAt: '', role: 'user' });
      const before = [...f.kv._store];
      const page = { status: 'complete', bindings: [], cursor: null };
      f.allow('registry', { view: 'discover', scope: observation }, () => Response.json(page));
      accessState.adminGroups = ['existing-configured-admin-group'];
      const response = await f.request(`${rawPath}?${targets[0].query}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual(page);
      accessState.adminGroups = [];
      await denied(await f.request(`${rawPath}?${targets[0].query}`), 403);
      expect([...f.kv._store]).toEqual(before);
    } finally { f.kv._store.set(`user:${claims.email}`, admin); accessState.adminGroups = []; }
    f.unchanged();
  });

  it.each(views)('AC6: $view rejects closed-query violations, duplicates and incompatible selectors', async view => {
    const f = await rawFixture();
    const valid = `${targets[0].query}${view.selector}`;
    const invalid = [
      '', 'kind=observation', 'kind=activity&activityId=activity-1',
      'kind=other&observationId=observation-1', 'kind=observation&observationId=',
      'kind=observation&observationId=bad%2Fid', `kind=observation&observationId=${'a'.repeat(129)}`,
      'kind=activity&activityId=bad%20id&generation=3',
      'kind=observation&observationId=observation-1&activityId=activity-1',
      'kind=observation&observationId=observation-1&generation=3',
      'kind=activity&activityId=activity-1&generation=3&observationId=observation-1',
      ...['', '0', '-1', '1.5', 'NaN', 'Infinity', '9007199254740992', '1e3', '+3'].map(generation =>
        `kind=activity&activityId=activity-1&generation=${encodeURIComponent(generation)}`),
    ].map(query => `${query}${view.selector}`);
    invalid.push(...['owner=foreign', 'ownerKey=foreign', 'ownerId=foreign', 'human=foreign', 'role=admin',
      'installationId=installation-1', 'releaseId=release-1', 'email=foreign@example.test', 'accessJwt=forged',
      'body=true', 'limit=100', 'sql=SELECT+1', 'unknown=1',
      'kind=observation', 'observationId=observation-1',
      'cursor=', 'cursor=not-a-native-locator', `cursor=${'a'.repeat(63)}`, `cursor=${'a'.repeat(65)}`,
      `cursor=${'A'.repeat(64)}`, `cursor=${cursor}&cursor=${cursor}`].map(extra => `${valid}&${extra}`));
    invalid.push(`kind=activity&activityId=activity-1&activityId=activity-1&generation=3${view.selector}`,
      `kind=activity&activityId=activity-1&generation=3&generation=3${view.selector}`);
    if (view.view === 'discover') invalid.push(`${valid}&captureId=capture-1`);
    else invalid.push(targets[0].query, `${targets[0].query}&captureId=`,
      `${targets[0].query}&captureId=bad%2Fid`, `${targets[0].query}&captureId=${'c'.repeat(129)}`,
      `${valid}&captureId=capture-1`);
    for (const query of invalid) await denied(await f.request(`${rawPath}${view.suffix}?${query}`), 400);
    f.unchanged();
  });

  it.each(views)('AC6: $view rejects forged authority headers and any GET body', async view => {
    const f = await rawFixture();
    const path = `${rawPath}${view.suffix}?${targets[0].query}${view.selector}`;
    for (const header of ['x-operator-owner-key', 'x-operator-owner', 'x-operator-human',
      'x-operator-role', 'x-operator-installation-id', 'x-operator-release-id']) {
      await denied(await f.request(path, 'GET', undefined, true, f.env, { [header]: secret }), 400);
    }
    // Fetch constructors prohibit GET bodies; the Worker can still receive one.
    // Preserve a real native body stream while presenting its incoming GET method.
    for (const body of ['{}', JSON.stringify({ ownerKey: 'foreign', role: 'admin' }), 'not-json']) {
      const request = new Request(`https://enterprise.example.test/api/operator-activities${path}`,
        { method: 'POST', headers: { 'cf-access-authenticated-user-email': claims.email }, body });
      Object.defineProperty(request, 'method', { value: 'GET' });
      await denied(await f.app.fetch(request, f.env), 400);
    }
    f.unchanged();
  });

  it.each(targets)('AC6: $backend wrong owner/run or scope denial is not promoted to private success', async target => {
    const f = await rawFixture();
    f.allow(target.backend, { view: 'discover', scope: target.scope },
      () => Response.json({ status: 'complete', bindings: [f.binding(target.scope)], cursor: null }));
    const wrongScope = target.backend === 'registry' ? 'kind=observation&observationId=foreign-observation'
      : 'kind=activity&activityId=activity-1&generation=4';
    await denied(await f.request(`${rawPath}?${wrongScope}`), 404);
    const email = claims.email;
    try {
      claims.email = 'other-owner@example.test';
      f.kv._set(`user:${claims.email}`, { addedBy: 'setup', addedAt: '', role: 'admin' });
      await denied(await f.request(`${rawPath}?${target.query}`), 404);
    } finally { f.kv._store.delete(`user:${claims.email}`); claims.email = email; }
    f.unchanged();
  });

  it.each([400, 403, 404, 503])('AC6/7: forwards native rejection %s without changing its body or headers, except no-store', async status => {
    const f = await rawFixture();
    const body = JSON.stringify({ code: 'RAW_CAPTURE_UNAVAILABLE' });
    f.allow('registry', { view: 'export', scope: observation, captureId: 'capture-1' },
      () => new Response(body, { status, headers: { 'content-type': 'application/json',
        'cache-control': 'public, max-age=3600', 'x-archive-wire': 'native-rejection' } }));
    const response = await f.request(`${rawPath}/export?${targets[0].query}&captureId=capture-1`);
    expect(response.status).toBe(status);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('x-archive-wire')).toBe('native-rejection');
    expect(await response.text()).toBe(body);
    f.unchanged();
  });

  it.each(views)('AC6/7: $view preserves fail-closed corrupt/archive rejection and sanitizes thrown private errors', async view => {
    const f = await rawFixture();
    const lines: string[] = [];
    const capture = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    const spies = [vi.spyOn(console, 'log').mockImplementation(capture), vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture), vi.spyOn(console, 'debug').mockImplementation(capture)];
    try {
      const expected = { view: view.view, scope: observation, ...(view.view === 'export' ? { captureId: 'capture-1' } : {}) };
      const path = `${rawPath}${view.suffix}?${targets[0].query}${view.selector}`;
      f.allow('registry', expected, () => Response.json({ code: 'RAW_CAPTURE_UNAVAILABLE' }, { status: 503 }));
      await denied(await f.request(path), 503);
      for (const error of [new Error(`${secret} private.access.jwt`),
        new AppError('RAW_CAPTURE_UNAVAILABLE', 503, `${secret} private.access.jwt`)]) {
        f.readers.registry = async () => { throw error; };
        await denied(await f.request(path), 503);
      }
      expect(lines.join('\n')).not.toContain(secret);
      expect(lines.join('\n')).not.toContain('private.access.jwt');
      f.unchanged();
    } finally { for (const spy of spies) spy.mockRestore(); }
  });

  it.each(targets)('AC7: $backend export streams records before EOF and forwards completion only when supplied after verification', async target => {
    const f = await rawFixture();
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { producer = controller; } });
    f.allow(target.backend, { view: 'export', scope: target.scope, captureId: 'capture-1' },
      () => new Response(stream, { headers: { 'content-type': 'application/x-ndjson', 'x-archive-wire': 'unchanged' } }));
    const response = await f.request(`${rawPath}/export?${target.query}&captureId=capture-1`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/x-ndjson');
    expect(response.headers.get('x-archive-wire')).toBe('unchanged');
    const reader = response.body!.getReader();
    const first = `${JSON.stringify(record)}\n`;
    producer.enqueue(new TextEncoder().encode(first));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(first);
    const final = `${JSON.stringify({ type: 'complete', receipt })}\n`;
    producer.enqueue(new TextEncoder().encode(final));
    producer.close();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(final);
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    f.unchanged();
  });

  it('AC7: failure after export headers rejects the read, emits no false completion and never logs private bytes', async () => {
    const f = await rawFixture();
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    const lines: string[] = [];
    const capture = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    const spies = [vi.spyOn(console, 'log').mockImplementation(capture), vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture)];
    try {
      f.allow('registry', { view: 'export', scope: observation, captureId: 'capture-1' }, () => new Response(
        new ReadableStream<Uint8Array>({ start(controller) { producer = controller; } }),
        { headers: { 'content-type': 'application/x-ndjson' } }));
      const response = await f.request(`${rawPath}/export?${targets[0].query}&captureId=capture-1`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const reader = response.body!.getReader();
      producer.enqueue(new TextEncoder().encode(`${JSON.stringify(record)}\n`));
      const delivered = new TextDecoder().decode((await reader.read()).value);
      expect(JSON.parse(delivered)).toEqual(record);
      producer.error(new Error(secret));
      await expect(reader.read()).rejects.toThrow();
      expect(delivered).not.toContain('"type":"complete"');
      expect(lines.join('\n')).not.toContain(secret);
      f.unchanged();
    } finally { for (const spy of spies) spy.mockRestore(); }
  });

  it('AC6: raw static routes do not displace the existing owned Activity detail and bounded diagnostics wire', async () => {
    const f = await rawFixture();
    const detail = await f.request('/activity-1');
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ activityId: 'activity-1', checkpoint: { step: 1 }, result: null });
    const snapshot = { activityId: 'activity-1', version: 2, status: 'unavailable' };
    Object.assign(f.activity, { getDispatcherDiagnosticsV2: async () => ({ status: 200, value: snapshot }) });
    const bounded = await f.request('/activity-1/diagnostics/v2');
    expect(bounded.status).toBe(200);
    expect(bounded.headers.get('cache-control')).toBe('no-store');
    expect(await bounded.json()).toEqual(snapshot);
    await denied(await f.request('/activity-1/diagnostics/v2?kind=observation&observationId=observation-1'), 400);
    f.unchanged();
  });
});
