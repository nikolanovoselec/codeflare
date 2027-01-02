import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../../types';
import { AppError } from '../../lib/error-types';
import routes from '../../routes/operator-activities';
import { parseOperatorManifest } from '../../operators/distribution';
import { operatorOwnerKey } from '../../operators/browser-activity';

const identity = vi.hoisted(() => ({ role: 'user', current: true,
  email: 'invoker@example.test', groups: [] as string[] }));
vi.mock('../../lib/access', async original => ({
  ...await original<typeof import('../../lib/access')>(),
  requireOperatorHumanContext: async () => {
    if (!identity.current) throw new AppError('FORBIDDEN', 403, 'Expired');
    return { human: { subject: 'human', email: identity.email, issuer: 'https://access.example.test',
      audiences: ['aud'], groups: identity.groups, issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 300 },
    accessJwt: 'PRIVATE_ACCESS_JWT' };
  },
  authenticateRequest: async () => ({ user: { role: identity.role, email: identity.email }, bucketName: 'bucket' }),
}));
const grant = (users: string[] = []) => ({ users, groups: [] as Array<{ issuer: string; id: string }> });
const schema = { type: 'object', additionalProperties: false, required: ['repository'], properties: {
  repository: { type: 'string', maxLength: 201, pattern: '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' } } };
const application = { controlVersion: 1, configurationSchema: { type: 'object', properties: {
  renovate: { type: 'object', properties: {
    repository: { type: 'string' }, automaticRuns: { type: 'boolean', default: false },
    repetitionIntervalSeconds: { type: 'integer', default: 3600 },
  } },
} }, schedule: { enabledPath: '/renovate/automaticRuns', intervalSecondsPath: '/renovate/repetitionIntervalSeconds' } };
// Acquisition persists the parsed manifest, including the parent-derived artifact URL.
const manifest = parseOperatorManifest(JSON.stringify({ schemaVersion: 1, interfaceVersion: 1, id: 'renovate-dispatcher', profile: 'dispatcher',
  name: 'Renovate Dispatcher', description: 'Package-owned application', coreVersion: '1', intentVersion: '4',
  inputSchema: schema, requiredCapabilities: ['fetch'], artifact: { path: '/bundle.json', sha256: 'a'.repeat(64) }, application }), 'https://github.com/');
function fixture() {
  const operator = { id: 'visible-operator', profile: 'dispatcher', realm: 'internal', enabled: true, revision: 1,
    repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher', repositoryId: 1380652724,
    name: 'Renovate Dispatcher', managers: grant(), invokers: grant([identity.email]) };
  const hidden = { ...operator, id: 'hidden-operator', name: 'PRIVATE_OPERATOR', invokers: grant(), managers: grant() };
  const installed = { id: 'visible-install', operatorId: operator.id, name: 'Updates', revision: 7, enabled: true,
    releaseId: 'release-1', policy: { capabilities: ['fetch'], resourceProfileId: null as string | null }, approvedSourceRevision: 1,
    configurationJson: JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3600 }, private: 'PRIVATE_CONFIGURATION' }) };
  const release = { id: 'release-1', operatorId: operator.id, githubReleaseId: 100, tagName: 'v0.1.27',
    approved: true, sourceRevision: 1, name: 'Renovate Dispatcher', version: '0.1.27',
    bundleDigest: 'a'.repeat(64), requestedCapabilities: ['fetch'] };
  const controls = { revision: 1, managers: grant(), ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
  const catalog = { items: [operator, hidden], cursor: null as string | null };
  const manifests = { value: JSON.stringify(manifest) };
  const resolved = { operator, installation: installed, release, controlsRevision: 1 };
  const effects: string[] = [];
  const forbiddenEffect = (name: string) => { effects.push(name); throw new Error(`Installed read attempted ${name}`); };
  let dismissedBy = '';
  const registry = {
    dismissSharedInstallation: async (id: string, actor: { human: { email: string }; platformAdmin: boolean },
      command: { revision: number; expectedName: string; confirmed: boolean }) => {
      if (id !== installed.id || actor.platformAdmin || !command.confirmed || command.expectedName !== installed.name) {
        return { ok: false, reason: 'not-found' };
      }
      if (command.revision !== installed.revision) return { ok: false, reason: 'revision-conflict' };
      dismissedBy = actor.human.email;
      return { ok: true };
    },
    applicationScheduleStatus: async () => 'inactive',
    activateApplicationSchedule: async () => forbiddenEffect('activation'),
    listManagementOperators: async ({ limit }: { limit: number }) => ({ ...catalog, items: catalog.items.slice(0, limit) }),
    listManagementInstallationPage: async () => ({ items: [{ ...installed },
      { ...installed, operatorId: hidden.id, id: 'PRIVATE_INSTALL' }], cursor: catalog.cursor }),
    getManagementInstallation: async (id: string) => id === installed.id ? { ok: true, value: { ...installed } }
      : id === 'PRIVATE_INSTALL' ? { ok: true, value: { ...installed, operatorId: hidden.id, id } }
        : { ok: false, reason: 'not-found' },
    getManagementControls: async () => controls,
    getManagementOperator: async (id: string) => id === operator.id ? { ok: true, value: operator }
      : id === hidden.id ? { ok: true, value: hidden } : { ok: false, reason: 'not-found' },
    getManagementInstallations: async (id: string) => [{ ...installed, operatorId: id, id: id === operator.id ? installed.id : 'PRIVATE_INSTALL' }],
    getManagementReleases: async (id: string) => [{ ...release, operatorId: id }],
    resolveManagementExecution: async (id: string) => id === installed.id && operator.enabled && installed.enabled && release.approved
      ? { ok: true, value: { ...resolved, manifestJson: manifests.value } }
      : { ok: false, reason: 'disabled' },
    resolveManagementConfiguration: async (id: string) => id === installed.id && release.approved
      ? { ok: true, value: { ...resolved, operator: { ...resolved.operator }, manifestJson: manifests.value } }
      : { ok: false, reason: 'artifact-unapproved' },
  };
  const env = { ENTERPRISE_MODE: 'active', OPERATOR_REGISTRY: { getByName: () => registry },
    OPERATOR_ACTIVITY: { getByName: () => forbiddenEffect('activity') },
    USAGE_DB: { prepare: () => forbiddenEffect('session lookup') },
    CONTAINER: { getByName: () => forbiddenEffect('container'), idFromName: () => forbiddenEffect('container') },
  } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => error instanceof AppError ? c.json(error.toJSON(), error.statusCode as never)
    : c.json({ error: 'Internal error' }, 500));
  app.route('/api/operator-activities', routes);
  const request = (query = '', bindings = env, authenticated = true) => app.request(
    `https://enterprise.example.test/api/operator-activities/installations${query}`, {
      headers: authenticated ? { 'cf-access-authenticated-user-email': identity.email } : {},
    }, bindings);
  const dismiss = (input: unknown, csrf = true) => app.request(
    `https://enterprise.example.test/api/operator-activities/installations/${installed.id}/dismiss`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'cf-access-authenticated-user-email': identity.email,
        ...(csrf && { 'X-Requested-With': 'XMLHttpRequest' }) }, body: JSON.stringify(input) }, env);
  return { request, env, operator, hidden, installed, release, controls, catalog, manifests, resolved, effects, dismiss, dismissedBy: () => dismissedBy };
}
beforeEach(() => { identity.role = 'user'; identity.current = true; identity.email = 'invoker@example.test'; identity.groups = []; });

describe('REQ-OPERATOR-086 AC5/6: current-human installed operator projection', () => {
  it('removing shared rows requires CSRF and explicit confirmation even for a manager without Use', async () => {
    const f = fixture();
    const nobody = { mode: 'nobody', ...grant() };
    Object.assign(f.controls, { permissions: { use: nobody, createPrivate: nobody, schedule: nobody,
      manageShared: { mode: 'everyone', ...grant() } } });
    f.operator.managers = grant([identity.email]);
    const command = { expectedName: f.installed.name, revision: 7, confirmed: true };
    expect((await f.dismiss(command, false)).status).toBe(403);
    expect((await f.dismiss({ ...command, confirmed: false })).status).toBe(400);
    expect((await f.dismiss({ ...command, platformAdmin: true })).status).toBe(400);
    expect((await f.dismiss({ ...command, revision: 6 })).status).toBe(409);
    expect(f.dismissedBy()).toBe('');
    expect(await (await f.dismiss(command)).json()).toEqual({ id: f.installed.id, removed: true });
    expect(f.dismissedBy()).toBe(identity.email);
    expect(f.effects).toEqual([]);
  });

  it('REQ-OPERATOR-086: private installation visibility depends on the owner, never the administrator role', async () => {
    const f = fixture();
    const personalOwnerKey = await operatorOwnerKey({ email: identity.email, issuer: 'https://access.example.test',
      audiences: ['aud'], subject: 'human' });
    const nobody = { mode: 'nobody', ...grant() };
    Object.assign(f.controls, { permissions: { use: { mode: 'everyone', ...grant() }, createPrivate: nobody,
      schedule: nobody, manageShared: nobody } });
    Object.assign(f.installed, { personalOwnerKey, testActivityId: 'owner-test' });
    const list = await (await f.request()).json();
    expect(list).toMatchObject({ items: [{ origin: 'private', canManage: false, canInvoke: true, requestedCapabilities: ['fetch'], testActivityId: 'owner-test' }] });
    expect(JSON.stringify(list)).not.toContain(personalOwnerKey);
    expect(await (await f.request(`/${f.installed.id}/preview`)).json()).toMatchObject({ revision: f.installed.revision });
    identity.role = 'admin'; identity.email = 'other@example.test';
    expect(await (await f.request()).json()).toEqual({ items: [], cursor: null });
    expect((await f.request(`?cursor=${f.installed.id}`)).status).toBe(404);
    expect((await f.request(`/${f.installed.id}/preview`)).status).toBe(404);
    expect(f.effects).toEqual([]);
  });

  it('REQ-OPERATOR-045: a global issuer-bound grant is required before preview, counts or scheduling', async () => {
    const f = fixture();
    const nobody = { mode: 'nobody', ...grant() };
    const use = { mode: 'selected', users: [], groups: [{ issuer: 'https://access.example.test', id: 'engineering' }] };
    Object.assign(f.controls, { permissions: { use, schedule: nobody, manageShared: nobody, createPrivate: nobody } });
    expect((await f.request('/visible-install/preview')).status).toBe(404);
    expect(await (await f.request()).json()).toEqual({ items: [], cursor: null });
    identity.groups = ['engineering'];
    expect((await f.request('/visible-install/preview')).status).toBe(200);
    identity.role = 'admin';
    expect(await (await f.request()).json()).toMatchObject({ items: [expect.objectContaining({ id: 'visible-install',
      canInvoke: true, canActivateAutomaticRuns: false }), expect.anything()] });
    identity.role = 'user';
    use.groups[0].issuer = 'https://other.example.test';
    expect((await f.request('/visible-install/preview')).status).toBe(404);
    use.groups[0].issuer = 'https://access.example.test';
    identity.groups = [];
    expect((await f.request('/visible-install/preview')).status).toBe(404);
  });
  it('lists invocation-only installations without requiring global management or exposing unrelated secrets', async () => {
    const f = fixture();
    const response = await f.request();
    expect(response.status).toBe(200);
    const value = await response.json() as { items: Array<Record<string, unknown>>; cursor: string | null };
    expect(value).toMatchObject({ items: [{ id: 'visible-install', operatorId: 'visible-operator',
      name: 'Renovate Dispatcher', installationName: 'Updates', version: 'v0.1.27', enabled: true, approved: true,
      canInvoke: true, canManage: false, profile: 'dispatcher', canActivateAutomaticRuns: false,
      guidedMode: null, repository: null, automaticRuns: false }], cursor: null });
    const bytes = JSON.stringify(value);
    for (const secret of ['PRIVATE_CONFIGURATION', 'PRIVATE_ACCESS_JWT', 'PRIVATE_OPERATOR', 'PRIVATE_INSTALL']) expect(bytes).not.toContain(secret);
    expect(value).not.toHaveProperty('grants');
  });

  it('REQ-OPERATOR-209/058: acquisition-normalized release exposes authenticated preview and saved scheduling without starting work', async () => {
    const f = fixture();
    f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates',
      automaticRuns: false, repetitionIntervalSeconds: 300 } });
    const before = structuredClone(f.installed);
    const preview = await f.request(`/${f.installed.id}/preview`);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ name: manifest.name, description: manifest.description,
      version: f.release.tagName, revision: f.installed.revision, guidedAssessment: false, guidedMode: null,
      inputSchema: schema, application });
    const listed = await f.request();
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ items: [{ id: f.installed.id, revision: f.installed.revision,
      application, automaticRuns: false, repetitionIntervalSeconds: 300, automaticRunStatus: 'inactive',
      canInvoke: true, canActivateAutomaticRuns: false }] });
    expect(f.installed).toEqual(before);
    expect(f.effects).toEqual([]);
    expect((await f.request(`/${f.installed.id}/preview`, f.env, false)).status).toBe(401);
  });

  it.each(['foreign-url', 'different-path', 'extra-artifact-field', 'missing-url'])(
    'REQ-OPERATOR-010/035: %s stored artifact cannot expose an approved preview or schedule', async fault => {
      const f = fixture(); identity.role = 'admin';
      f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true,
        repetitionIntervalSeconds: 300 } });
      const stored = JSON.parse(f.manifests.value);
      if (fault === 'foreign-url') stored.artifact.url = 'https://foreign.example.test/bundle.json';
      if (fault === 'different-path') stored.artifact.url = 'https://github.com/other-bundle.json';
      if (fault === 'extra-artifact-field') stored.artifact.authority = 'PRIVATE_ARTIFACT_AUTHORITY';
      if (fault === 'missing-url') delete stored.artifact.url;
      f.manifests.value = JSON.stringify(stored);
      const preview = await f.request(`/${f.installed.id}/preview`);
      expect(preview.status).toBe(400);
      expect(await preview.text()).not.toContain('PRIVATE_ARTIFACT_AUTHORITY');
      const listed = await f.request();
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
        id: f.installed.id, application: null, automaticRuns: null, repetitionIntervalSeconds: null,
        canActivateAutomaticRuns: false, automaticRunStatus: 'inactive',
      })]) });
      expect(f.effects).toEqual([]);
    });

  it('keeps eligible management visibility separate from invocation permission', async () => {
    const f = fixture(); f.operator.invokers = grant(); f.operator.managers = grant([identity.email]);
    f.controls.managers = grant([identity.email]);
    expect(await (await f.request()).json()).toMatchObject({ items: [{ id: 'visible-install', canManage: true, canInvoke: false }] });
  });

  it('does not expose installations to globally ineligible managers', async () => {
    const f = fixture(); f.operator.invokers = grant(); f.operator.managers = grant([identity.email]);
    expect(await (await f.request()).json()).toEqual({ items: [], cursor: null });
  });

  it('does not turn platform-admin management visibility into an invocation grant', async () => {
    const f = fixture(); identity.role = 'admin'; f.operator.invokers = grant();
    const response = await f.request(); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [
      expect.objectContaining({ id: 'visible-install', canManage: true, canInvoke: false }),
      expect.objectContaining({ id: 'PRIVATE_INSTALL', canManage: true, canInvoke: false }),
    ], cursor: null });
  });

  it('requires a current issuer-bound group claim, not a foreign group or stale identity', async () => {
    const f = fixture(); f.operator.invokers = { users: [], groups: [{ issuer: 'https://access.example.test', id: 'invokers' }] };
    expect(await (await f.request()).json()).toEqual({ items: [], cursor: null });
    identity.groups = ['invokers'];
    expect(await (await f.request()).json()).toMatchObject({ items: [{ id: 'visible-install', canInvoke: true }] });
    f.operator.invokers.groups[0].issuer = 'https://foreign.example.test';
    expect(await (await f.request()).json()).toEqual({ items: [], cursor: null });
    identity.current = false; expect((await f.request()).status).toBe(403);
  });

  it('does not claim disabled or unapproved installations are invocable, and never borrows another release pin', async () => {
    const f = fixture(); f.installed.enabled = false;
    expect(await (await f.request()).json()).toMatchObject({ items: [{ enabled: false, guidedMode: null,
      repository: null, automaticRuns: false, repetitionIntervalSeconds: 3600 }] });
    expect((await f.request('/visible-install/preview')).status).toBe(404);
    f.installed.enabled = true; f.release.approved = false;
    expect(await (await f.request()).json()).toMatchObject({ items: [{ approved: false, guidedMode: null }] });
    f.installed.releaseId = 'missing-release';
    expect(await (await f.request()).json()).toMatchObject({ items: [{ approved: false, version: null }] });
  });

  it('preserves supported scheduling for a disabled manager-only installation without enabling invocation', async () => {
    const f = fixture(); f.installed.enabled = false;
    f.operator.invokers = grant(); f.operator.managers = grant([identity.email]); f.controls.managers = grant([identity.email]);
    const response = await f.request(); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ id: f.installed.id, revision: 7, enabled: false,
      canInvoke: false, canManage: true, guidedMode: null, automaticRuns: false, repetitionIntervalSeconds: 3600 }] });
    expect((await f.request('/visible-install/preview')).status).toBe(404);
  });

  it('rejects malformed, duplicate and foreign installation-list cursors without leaking hidden identities', async () => {
    const f = fixture();
    expect((await f.request('?cursor=invalid%2Fcursor')).status).toBe(400);
    expect((await f.request('?cursor=visible-operator&cursor=visible-operator')).status).toBe(400);
    const foreign = await f.request('?cursor=hidden-operator'); expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain('PRIVATE_OPERATOR');
    f.catalog.cursor = f.installed.id;
    expect(await (await f.request()).json()).toMatchObject({ cursor: 'visible-install' });
    expect((await f.request('?cursor=visible-install')).status).toBe(200);
    expect((await f.request('?cursor=PRIVATE_INSTALL')).status).toBe(404);
  });

  it('reports no scheduling when package metadata does not declare it', async () => {
    const f = fixture(); f.manifests.value = JSON.stringify({ ...manifest, application: undefined, name: 'Third-party package', inputSchema: { type: 'string' } });
    expect(await (await f.request()).json()).toMatchObject({ items: [{ guidedMode: null, automaticRuns: null }] });
  });

  it.each([
    { profile: 'conductor', operatorName: 'Renovate Dispatcher', manifestName: 'Renovate Dispatcher', manifestProfile: 'dispatcher' },
    { profile: 'dispatcher', operatorName: 'Conductor', manifestName: 'Conductor', manifestProfile: 'conductor' },
  ])('REQ-OPERATOR-209 AC5: projects authorized $profile despite spoofed operator and manifest names', async row => {
    const f = fixture(); f.operator.profile = row.profile; f.operator.name = row.operatorName;
    f.manifests.value = JSON.stringify({ ...JSON.parse(f.manifests.value), name: row.manifestName, profile: row.manifestProfile });
    const response = await f.request(); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ id: f.installed.id, profile: row.profile, canActivateAutomaticRuns: false }] });
  });

  it('REQ-OPERATOR-209 AC5/6: reports advisory eligibility without session authority, credentials or schedule effects', async () => {
    const f = fixture(); identity.role = 'admin';
    f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true,
      repetitionIntervalSeconds: 3719 }, private: 'PRIVATE_CONFIGURATION' });
    const before = structuredClone({ installation: f.installed, operator: f.operator, release: f.release });
    for (let read = 0; read < 2; read++) {
      const response = await f.request(); expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const value = await response.json() as { items: Array<Record<string, unknown>>; cursor: string | null };
      expect(value.items.find(item => item.id === f.installed.id)).toEqual({ id: f.installed.id, operatorId: f.operator.id, profile: 'dispatcher',
        name: 'Renovate Dispatcher', installationName: 'Updates', version: 'v0.1.27', revision: 7,
        origin: 'shared', requestedCapabilities: ['fetch'],
        enabled: true, approved: true, canInvoke: true, canManage: true, canActivateAutomaticRuns: true, automaticRunStatus: 'inactive',
        guidedMode: null, repository: null, application, automaticRuns: true, repetitionIntervalSeconds: 3719 });
      for (const secret of ['PRIVATE_CONFIGURATION', 'PRIVATE_ACCESS_JWT']) expect(JSON.stringify(value)).not.toContain(secret);
    }
    // These are externally significant forbidden effects, not invocation-count assertions.
    expect(f.effects).toEqual([]);
    expect({ installation: f.installed, operator: f.operator, release: f.release }).toEqual(before);
  });

  it('REQ-OPERATOR-209 AC5: supported prospective eligibility does not depend on operator or manifest display names', async () => {
    const f = fixture(); identity.role = 'admin';
    f.operator.name = 'Conductor';
    f.manifests.value = JSON.stringify({ ...JSON.parse(f.manifests.value), name: 'Conductor' });
    f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true } });
    const response = await f.request(); expect(response.status).toBe(200);
    const value = await response.json() as { items: Array<Record<string, unknown>> };
    expect(value.items.find(item => item.id === f.installed.id)).toMatchObject({ profile: 'dispatcher',
      canActivateAutomaticRuns: true, guidedMode: null, repository: null, automaticRuns: true, repetitionIntervalSeconds: 3600 });
    expect(f.effects).toEqual([]);
  });

  it.each(['nonadmin', 'manager-only', 'admin-without-invoke', 'unapproved',
    'unsupported', 'disabled-operator', 'automatic-off', 'missing-settings', 'invalid-settings', 'invalid-automatic',
    'missing-pin', 'resolved-release', 'resolved-revision', 'resolved-operator', 'resolved-installation',
    'resolved-operator-revision', 'resolved-controls', 'resolved-configuration', 'resolved-digest']) (
    'REQ-OPERATOR-209 AC5: automatic activation eligibility is false for %s', async fault => {
      const f = fixture(); identity.role = 'admin';
      f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true, repetitionIntervalSeconds: 3600 } });
      if (fault === 'nonadmin') identity.role = 'user';
      if (fault === 'manager-only') {
        identity.role = 'user'; f.operator.invokers = grant();
        f.operator.managers = grant([identity.email]); f.controls.managers = grant([identity.email]);
      }
      if (fault === 'admin-without-invoke') f.operator.invokers = grant();
      if (fault === 'unapproved') f.release.approved = false;
      if (fault === 'unsupported') f.manifests.value = JSON.stringify({ ...manifest, application: undefined });
      if (fault === 'disabled-operator') f.operator.enabled = false;
      if (fault === 'automatic-off') f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: false } });
      if (fault === 'missing-settings') f.installed.configurationJson = '{}';
      if (fault === 'invalid-settings') f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true, repetitionIntervalSeconds: 0 } });
      if (fault === 'invalid-automatic') f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: 'true' } });
      if (fault === 'missing-pin') f.installed.releaseId = 'missing-release';
      if (fault === 'resolved-release') f.resolved.release = { ...f.release, id: 'other-release' };
      if (fault === 'resolved-revision') f.resolved.installation = { ...f.installed, revision: 8 };
      if (fault === 'resolved-operator') f.resolved.operator = { ...f.operator, id: 'other-operator' };
      if (fault === 'resolved-installation') f.resolved.installation = { ...f.installed, id: 'other-installation' };
      if (fault === 'resolved-operator-revision') f.resolved.operator = { ...f.operator, revision: 2 };
      if (fault === 'resolved-controls') f.resolved.controlsRevision = 2;
      if (fault === 'resolved-configuration') f.resolved.installation = { ...f.installed, configurationJson: '{}' };
      if (fault === 'resolved-digest') f.resolved.release = { ...f.release, bundleDigest: 'b'.repeat(64) };
      const response = await f.request(); expect(response.status).toBe(200);
      const value = await response.json() as { items: Array<Record<string, unknown>>; cursor: string | null };
      expect(value.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: f.installed.id, canActivateAutomaticRuns: false })]));
      expect(f.effects).toEqual([]);
    });

  it('REQ-OPERATOR-061 AC1: a disabled approved installation retains advisory eligibility for explicit automatic activation, never implicit scheduling', async () => {
    const f = fixture(); identity.role = 'admin'; f.installed.enabled = false;
    f.installed.configurationJson = JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true } });
    const response = await f.request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ id: f.installed.id, enabled: false, canActivateAutomaticRuns: true,
        automaticRunStatus: 'inactive', repository: null, automaticRuns: true }),
    ]) });
    // Advisory eligibility does not authorize even the execution preview.
    expect((await f.request(`/${f.installed.id}/preview`)).status).toBe(404);
    expect(f.effects).toEqual([]);
  });
  it.each(['profile', 'repository', 'resource-profile'])('does not infer schedule eligibility from %s instead of declared metadata', async field => {
    // Advisory scheduling metadata is not runtime capability admission.
    const f = fixture(); identity.role = 'admin';
    f.installed.configurationJson = JSON.stringify({ renovate: { repository: '../not-host-validated', automaticRuns: true } });
    if (field === 'profile') f.operator.profile = 'conductor';
    if (field === 'resource-profile') f.installed.policy.resourceProfileId = 'resource-1';
    expect(await (await f.request()).json()).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ id: f.installed.id, canActivateAutomaticRuns: true, repository: null, application }),
    ]) });
    expect(f.effects).toEqual([]);
  });

  it('fails closed on corrupt saved configuration without exposing it or starting work', async () => {
    const f = fixture(); identity.role = 'admin'; f.installed.configurationJson = '{PRIVATE_CONFIGURATION';
    const response = await f.request();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal error' });
    expect(f.effects).toEqual([]);
  });

  it('retains enterprise and authenticated-human gates for installed reads', async () => {
    const f = fixture();
    expect((await f.request('', f.env, false)).status).toBe(401);
    expect((await f.request('', { ...f.env, ENTERPRISE_MODE: 'inactive' } as Env)).status).toBe(404);
  });
});
