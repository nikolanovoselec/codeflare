import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import OperatorInstalled from '../../components/OperatorInstalled';
import { expandTechnicalDetails } from './operator-run-view';
import { ApiError } from '../../api/fetch-helper';

// Reactive incumbent session facade: exercise session/generation invalidation without runtime I/O.
const activeSession = vi.hoisted(() => ({ set: (_value: unknown) => {}, list: (_value: unknown) => {} }));
vi.mock('../../stores/session', async () => {
  const { createSignal } = await import('solid-js');
  const [current, setCurrent] = createSignal<unknown>();
  activeSession.set = value => { setCurrent(value); };
  const [listed, setListed] = createSignal<Array<Record<string, unknown>> | undefined>();
  activeSession.list = value => { setListed(value as Array<Record<string, unknown>> | undefined); };
  return { sessionStore: { preferences: { userTimezone: 'UTC' }, getActiveSession: current, get sessions() { return listed() ?? []; }, get statusUnavailable() { return server.sessionUnavailable; } } };
});
const runningSession = { id: 'ownersession1', status: 'running', lifecycle: 'running', generation: 3 };

const server = vi.hoisted(() => ({
  page: [] as Array<Record<string, unknown>>, older: [] as Array<Record<string, unknown>>,
  installations: [] as Array<Record<string, unknown>>, olderInstallations: [] as Array<Record<string, unknown>>,
  canImportLocal: false, canImportGithub: false, githubSubmission: false, githubFeedback: '', verificationFails: false,
  catalog: [] as Array<Record<string, unknown>>, catalogConflict: false, catalogError: null as Error | null,
  runPages: {} as Record<string, { items: Array<Record<string, unknown>>; nextCursor: string | null }>,
  installationPages: {} as Record<string, { items: Array<Record<string, unknown>>; cursor: string | null }>,
  detail: {} as Record<string, unknown>,
  diagnosticError: new Error('Diagnostics unavailable'),
  management: {} as Record<string, unknown>, preview: {} as Record<string, unknown>, previewTargets: [] as string[],
  prepared: {} as Record<string, { installationId: string; invocation: unknown; revision: number; phase: string }>,
  nextCursor: null as string | null, installCursor: null as string | null,
  previewError: false, installError: false, prepareError: false, startError: false, saveError: false,
  startWait: null as Promise<void> | null, reconcileError: false,
  prepareWait: null as Promise<void> | null, inspectWait: null as Promise<void> | null,
  configuration: { renovate: { repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3600 }, retained: 'unchanged' },
  savedPolicy: null as unknown, savedRevision: null as number | null,
  // Wire-command journal: the intentional contract forbids implicit Enable/Activate writes.
  mutations: [] as Array<{ kind: string; command: unknown }>,
  sessionUnavailable: false,
  hosts: [] as Array<Record<string, unknown>>, hostError: false, enableError: false,
  activateWait: null as Promise<void> | null, activateError: null as Error | null,

}));
vi.mock('../../api/client', () => ({ getSessions: async () => {
  if (server.hostError) throw new Error('Unavailable');
  return server.hosts;
} }));
vi.mock('../../api/operator-activities', () => ({
  deactivateApplicationRuns: async (command: unknown) => {
    server.mutations.push({ kind: 'deactivate', command });
    return { revision: 8 };
  },
  activateApplicationRuns: async (command: unknown) => {
    server.mutations.push({ kind: 'activate', command });
    if (server.activateWait) await server.activateWait;
    if (server.activateError) throw server.activateError;
    return { activatedAt: '2026-11-11T00:00:00.000Z' };
  },
  listOperatorActivities: async (cursor: string | null) => ({
    ...(Object.keys(server.runPages).length ? server.runPages[cursor ?? ''] : {
      items: cursor ? server.older : server.page, nextCursor: cursor ? null : server.nextCursor }),
    workingCount: 0, unreadCount: 0, latestSequence: 1 }),
  acknowledgeOperatorActivities: async () => ({ unreadCount: 0 }),
  getOperatorActivity: async () => server.detail,
  cancelOperatorActivity: async () => server.detail,
  getOperatorActivityDiagnostics: async () => { throw server.diagnosticError; },
  getOperatorActivityDiagnosticHistory: async () => { throw new Error('Diagnostics unavailable'); },
  getOperatorActivityDiagnosticRecord: async () => { throw new Error('Diagnostics unavailable'); },
  exportOperatorActivityDiagnostics: async () => { throw new Error('Diagnostics unavailable'); },
}));
vi.mock('../../api/operator-management', () => ({
  getPrivateSubmission: async (id: string) => server.githubSubmission ? { releaseId: 'original-1', revision: 7, controlsRevision: 4, submissionRevision: 2,
    valid: !server.githubFeedback, published: !server.githubFeedback, source: 'github-release', repositoryUrl: 'https://github.com/acme/watch',
    bundleDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), version: 'v1', name: 'CI watch', description: 'Report CI runs.',
    permissions: ['GitHub read'], status: server.githubFeedback ? 'changes' : 'approved', feedback: server.githubFeedback }
    : ({ releaseId: 'draft-1', revision: 7, controlsRevision: 4, valid: true, published: false,
    source: 'local-build', repositoryUrl: null, bundleDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), version: 'v1',
    name: 'CI watch', description: 'Report CI runs.', permissions: ['GitHub read'],
    ...(server.installations.some(item => item.id === id && item.submissionStatus === 'pending')
      ? { status: 'pending', submissionRevision: 3 } : { status: 'changes', submissionRevision: 2, feedback: 'Describe the output.' }) }),
  checkGithubSubmission: async () => {
    if (server.verificationFails) throw new ApiError('Unavailable', 409, 'Conflict');
    return { candidate: { version: 'v2', name: 'CI watch', repositoryUrl: 'https://github.com/acme/watch', description: 'Report job failures.',
      fingerprint: 'f'.repeat(64), permissions: ['GitHub read', 'Inference'], destinations: ['api.github.com'], setup: ['repository'],
      bundleDigest: 'c'.repeat(64), manifestDigest: 'd'.repeat(64) } };
  },
  submitGithubSubmission: async (id: string, command: unknown) => {
    server.mutations.push({ kind: 'version', command: { id, ...command as object } });
    if (server.saveError) throw new Error('Unconfirmed');
    return { revision: 1 };
  },
  submitPrivateRelease: async (id: string, command: unknown) => {
    server.mutations.push({ kind: 'submit', command: { id, ...command as object } });
    server.installations = server.installations.map(item => item.id === id ? { ...item, submissionStatus: 'pending' } : item);
    return { revision: 3 };
  },
  listPublishedReleases: async (search: string, cursor: string | null, release: string | null) => {
    if (server.catalogError) throw server.catalogError;
    const matches = server.catalog.filter(item => release ? item.releaseId === release : String(item.name).toLowerCase().includes(search.toLowerCase()));
    const start = cursor ? matches.findIndex(item => item.releaseId === cursor) + 1 : 0;
    if ((release && !matches.length) || (cursor && !start)) throw new ApiError('Not found', 404, 'Not found');
    const items = matches.slice(start, start + 5);
    return { items, cursor: start + 5 < matches.length ? items[4].releaseId : null, total: matches.length };
  },
  activateCatalogRelease: async (releaseId: string, command: unknown) => {
    server.mutations.push({ kind: 'catalog', command: { releaseId, ...command as object } });
    if (server.activateWait) await server.activateWait;
    if (server.catalogConflict) throw new ApiError('Conflict', 409, 'Conflict');
    return { id: 'install-1', revision: 1, enabled: false };
  },
  importPrivateGithub: async (repositoryUrl: string) => {
    server.mutations.push({ kind: 'github', command: { repositoryUrl } });
    return { id: 'my-copy', name: 'Release brief', version: 'v1', requestedCapabilities: ['fetch'], trust: 'github-release', repositoryUrl };
  },
  installPrivatePackage: async (files: File[]) => {
    server.mutations.push({ kind: 'import', command: files.map(file => file.name) });
    return { id: 'my-copy', name: 'Release brief', version: 'local-123456789abc', requestedCapabilities: ['fetch'], trust: 'local-build' };
  },
  getPersonalSettings: async (id: string) => ({ revision: server.installations.find(item => item.id === id)?.revision,
    configuration: structuredClone(server.configuration) }),
  savePersonalSettings: async (id: string, revision: number, configuration: unknown) => {
    server.mutations.push({ kind: 'personal-settings', command: { id, revision, configuration } });
    if (server.saveError) throw new ApiError('Conflict', 409, 'Conflict');
    return { revision: 8, enabled: false };
  },
  enablePersonalInstallation: async (id: string, revision: number, enabled: boolean) => {
    server.mutations.push({ kind: 'personal-enable', command: { id, revision, enabled } });
    return { revision: 8, enabled };
  },
  listOperatorInstallations: async (cursor: string | null, focus?: string) => {
    if (server.installError) throw new Error('Unavailable');
    if (focus) return { items: server.installations.filter(item => item.id === focus), cursor: null };
    if (Object.keys(server.installationPages).length) {
      const page = server.installationPages[cursor ?? ''];
      if (!page) throw new Error('Unavailable page');
      return page;
    }
    if (cursor === 'older-installations') return { items: server.olderInstallations, cursor: null };
    if (cursor) throw new Error('Unavailable page');
    return { items: server.installations, cursor: server.installCursor, canImportLocal: server.canImportLocal, canImportGithub: server.canImportGithub };
  },
  getInstallationActivityPreview: async (target: string) => {
    server.previewTargets.push(target);
    if (server.previewError) throw new Error('Unavailable');
    return server.preview;
  },
  enableInstallation: async (...command: unknown[]) => {
    server.mutations.push({ kind: 'enable', command });
    if (server.enableError) throw new ApiError('Conflict', 409, 'Conflict');
    const [id, enabled, revision] = command;
    server.installations = server.installations.map(item => item.id === id ? { ...item, enabled, revision: Number(revision) + 1 } : item);
    return server.installations.find(item => item.id === id);
  },
  getManagedOperator: async () => server.management,
  configureInstallation: async (_id: string, value: { revision: number; policy: unknown; configuration: typeof server.configuration }) => {
    server.mutations.push({ kind: 'configure', command: value });
    if (server.saveError) throw new ApiError('Conflict', 409, 'Conflict');
    server.configuration = structuredClone(value.configuration); server.savedPolicy = value.policy;
    server.savedRevision = value.revision;
    const installation = { id: 'install-1', releaseId: 'release-1', revision: value.revision + 1, enabled: false,
      policy: value.policy, configuration: server.configuration };
    server.installations = server.installations.map(item => ({ ...item, enabled: false, revision: installation.revision,
      automaticRuns: value.configuration.renovate.automaticRuns, repetitionIntervalSeconds: value.configuration.renovate.repetitionIntervalSeconds }));
    server.management = { ...server.management, installations: [installation] };
    return installation;
  },
  prepareInstallationActivity: async (installationId: string, invocation: unknown, revision: number) => {
    if (server.prepareWait) await server.prepareWait;
    if (server.prepareError) throw new Error('Preparation unavailable');
    const activityId = `prepared-${Object.keys(server.prepared).length + 1}`;
    server.prepared[activityId] = { installationId, invocation, revision, phase: 'prepared' };
    return { activityId, startCapability: 'PRIVATE_START_CAPABILITY', startExpiresAt: Date.now() + 60000 };
  },
  startInstallationActivity: async (id: string) => {
    if (server.startWait) await server.startWait;
    if (server.startError) throw new Error('Start response lost');
    server.prepared[id].phase = 'queued';
    return { ok: true };
  },
  getOwnedActivity: async (id: string) => {
    if (server.inspectWait) await server.inspectWait;
    if (server.reconcileError) throw new Error('Activity unavailable');
    return { ...server.detail, activityId: id, executionStatus: server.prepared[id]?.phase ?? 'unknown' };
  },
}));
const row = (id: string, name = 'Renovate Dispatcher') => ({ activityId: id, operatorId: 'dispatcher', operatorName: name,
  context: 'acme/updates', executionStatus: 'completed', cleanupStatus: 'released', collectionStatus: 'consumed',
  attention: false, sessionId: null, source: null, updatedAt: new Date().toISOString() });
// Synthetic application contract: historical configuration keys are package data only.
const application = { controlVersion: 1,
  githubWriteRepositoriesPath: '/renovate/repository',
  schedule: { enabledPath: '/renovate/automaticRuns', intervalSecondsPath: '/renovate/repetitionIntervalSeconds' },
  configurationSchema: { type: 'object', properties: { renovate: { type: 'object', required: ['repository'], properties: {
    repository: { type: 'string', title: 'Repository', maxLength: 201 },
    automaticRuns: { type: 'boolean', title: 'Automatic runs', default: false },
    repetitionIntervalSeconds: { type: 'integer', title: 'Repeat interval', format: 'duration-seconds', default: 3600 },
  } } } },
};
const installation = (extra: Record<string, unknown> = {}) => ({ id: 'install-1', operatorId: 'dispatcher',
  name: 'Renovate Dispatcher', installationName: 'Updates', version: 'v0.1.27', revision: 7,
  application, profile: 'dispatcher', canActivateAutomaticRuns: true,
  enabled: true, approved: true, canInvoke: true, canManage: true, guidedMode: 'repository',
  repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3600, ...extra });
async function open(segment = 'Runs') {
  render(() => <OperatorActivityButton enabled />);
  await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Runs' })).toBeTruthy());
  if (segment !== 'Runs') await fireEvent.click(screen.getByRole('tab', { name: segment }));
}
async function configure() {
  const button = await screen.findByRole('button', { name: /^configure(?: automatic runs)?$/i });
  if (button.getAttribute('aria-expanded') !== 'true') await fireEvent.click(button);
}
async function review() {
  await open('My Operators');
  await fireEvent.click(await screen.findByRole('button', { name: /run once/i }));
  await screen.findByRole('heading', { name: 'Start a manual run' });
}
beforeEach(() => {
  server.sessionUnavailable = false; server.hosts = []; server.hostError = false; server.enableError = false;
  activeSession.list(undefined); activeSession.set(undefined); server.mutations = []; server.activateWait = null; server.activateError = null;
  server.page = [row('run-1')]; server.older = [row('older-run')]; server.installations = [installation()];
  server.githubSubmission = false; server.githubFeedback = ''; server.verificationFails = false;
  server.canImportLocal = false; server.canImportGithub = false; server.catalog = []; server.catalogConflict = false; server.catalogError = null;
  server.olderInstallations = []; server.runPages = {}; server.installationPages = {};
  server.detail = { ...row('run-1'), sdkCleanupReleased: true, checkpoint: null,
    result: { repository: 'acme/updates', results: [{ pullRequest: 42, decision: 'DO_NOT_MERGE', outcome: 'NOT_MERGED',
      comment: 'Compatibility evidence is unavailable.\n\n' + 'Readable assessment. '.repeat(90) }] } };
  server.preview = { name: 'Renovate Dispatcher', version: 'v0.1.27', revision: 7, guidedAssessment: true,
    application, inputSchema: { type: 'object', properties: { note: { type: 'string', title: 'Run note', default: 'Draft retained' } } },
    description: 'Synthetic package effect disclosure.', guidedMode: null, requiresSourceHost: false };
  server.configuration = { renovate: { repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3600 }, retained: 'unchanged' };
  server.management = { releases: [{ id: 'release-1', application }], installations: [{ id: 'install-1', releaseId: 'release-1', revision: 7, enabled: true,
    policy: { capabilities: ['fetch', 'inference'], resourceProfileId: null }, configuration: server.configuration }] };
  server.prepared = {}; server.nextCursor = null; server.installCursor = null;
  server.previewTargets = [];
  server.previewError = false; server.installError = false; server.prepareError = false; server.startError = false;
  server.saveError = false; server.reconcileError = false; server.startWait = null;
  server.prepareWait = null; server.inspectWait = null;
  server.savedPolicy = null; server.savedRevision = null;
  server.diagnosticError = new Error('Diagnostics unavailable');
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

// REQ-OPERATOR-099: Installed review, invocation and presentation.
// UI-boundary outcomes do not substitute for backend policy/SDK qualification.
describe('REQ-OPERATOR-086: dropdown Runs and Installed workspace', () => {
  const card = { releaseId: 'v2', revision: 3, controlsRevision: 4, publicationRevision: 5, operatorId: 'dispatcher',
    name: 'Release brief', version: 'v2', description: 'Report the newest release.', repositoryUrl: 'https://github.com/acme/brief',
    bundleDigest: 'a'.repeat(64), permissions: ['GitHub read', 'Inference'], destinations: ['api.github.com'],
    setup: ['repository'], limits: { automatic: false, sourceResponseBytes: 1048576, operationLimit: 100 }, installed: null };
  it('REQ-OPERATOR-235 AC2: describes each release before review and the disabled copy before activation', async () => {
    server.catalog = [card, { ...card, releaseId: 'v1', version: 'v1', description: 'List older releases.', permissions: [] }];
    await open('Catalog');
    const latest = await screen.findByRole('button', { name: 'Review Release brief v2' });
    expect(latest).toHaveAccessibleDescription(/Report the newest release.*GitHub read.*Inference/);
    expect(latest).toHaveTextContent('v2 · GitHub release');
    expect(latest).toHaveTextContent('View release');
    expect(screen.getByRole('button', { name: 'Review Release brief v1' })).toHaveAccessibleDescription(/List older releases/);
    await fireEvent.click(latest);
    expect(await screen.findByRole('button', { name: 'Activate' })).toHaveAccessibleDescription(/creates a disabled Catalog copy/i);
    await fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review Release brief v2' })).toHaveFocus());
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-086 AC3/7: identifies same-name runs by context and describes page-local filters and outcomes', async () => {
    server.page.push({ ...row('run-2'), context: 'acme/web', executionStatus: 'failed' });
    server.nextCursor = 'run-2';
    await open();
    const view = await screen.findByRole('button', { name: 'View run-2' });
    const failed = screen.getByRole('article', { name: /Renovate Dispatcher.*acme\/web/ });
    expect(failed).toContainElement(view);
    expect(within(failed).getByRole('button', { name: 'Diagnostics for run-2' })).toHaveTextContent('Diagnose');
    expect(screen.getByRole('button', { name: 'View run-1' })).toHaveTextContent('View result');
    expect(view).toHaveAccessibleDescription(/Renovate Dispatcher.*Failed/);
    expect(screen.getByRole('button', { name: 'View run-1' })).toHaveAccessibleDescription(/Renovate Dispatcher.*Finished/);
    expect(screen.getByRole('searchbox', { name: 'Find a run' })).toHaveAccessibleDescription(/current page/i);
    expect(screen.getByRole('combobox', { name: 'Filter runs by operator' })).toHaveAccessibleDescription(/current page/i);
    await fireEvent.click(view);
    await fireEvent.click(await screen.findByRole('button', { name: 'Back to activities' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'View run-2' })).toHaveFocus());
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-099 AC3/5: distinguishes Run once targets and announces effects and scheduling before start', async () => {
    server.installations = [installation(), installation({ id: 'other', installationName: 'Restricted', canInvoke: false })];
    server.installCursor = 'older-installations';
    await open('My Operators');
    const allowed = within(await screen.findByRole('article', { name: 'Updates' }));
    const restricted = within(screen.getByRole('article', { name: 'Restricted' }));
    expect(screen.getByRole('searchbox', { name: 'Find an installed operator' })).toHaveAccessibleDescription(/current page/i);
    const run = allowed.getByRole('button', { name: 'Run once' });
    expect(run).toHaveAccessibleDescription(/Updates.*acme\/updates/);
    const blocked = restricted.getByRole('button', { name: 'Run once' });
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAccessibleDescription(/Restricted.*Invocation permission required/);
    await fireEvent.click(run);
    expect(await screen.findByRole('button', { name: 'Start one run' })).toHaveAccessibleDescription(/Synthetic package effect disclosure.*Automatic runs: off.*unchanged/);
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-099/226: reviews permissions by keyboard and activates once into the owner’s settings without running', async () => {
    server.catalog = [card];
    server.installations = [installation({ origin: 'catalog', canManage: false, enabled: false, revision: 1, version: card.version })];
    await open();
    await fireEvent.keyDown(screen.getByRole('tab', { name: 'Runs' }), { key: 'Home' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Catalog' }));
    const search = await screen.findByRole('searchbox', { name: 'Search Catalog' });
    await fireEvent.input(search, { target: { value: 'absent' } });
    expect(await screen.findByText('No matching releases.')).toBeVisible();
    await fireEvent.input(search, { target: { value: 'brief' } });
    await fireEvent.click(await screen.findByRole('button', { name: 'Review Release brief v2' }));
    expect(await screen.findByText('api.github.com')).toBeVisible();
    expect(screen.getByText('acme/brief')).toBeVisible();
    expect(screen.getByText(/GitHub read.*Inference/)).toBeVisible();
    expect(screen.getByText(/repository required/i)).toBeVisible();
    expect(server.mutations).toEqual([]);
    let release!: () => void;
    server.activateWait = new Promise<void>(resolve => { release = resolve; });
    const activate = screen.getByRole('button', { name: 'Activate' });
    // Native clicks share a turn; the test fireEvent wrapper flushes after every dispatch.
    activate.click(); activate.click();
    expect(activate).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'My Operators' })).toBeDisabled();
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('tab', { name: 'Catalog' })).toHaveAttribute('aria-selected', 'true');
    expect(server.mutations).toEqual([{ kind: 'catalog', command: { releaseId: 'v2', revision: 3,
      controlsRevision: 4, publicationRevision: 5, operatorId: 'dispatcher' } }]);
    release();
    expect(await screen.findByDisplayValue('acme/updates')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'My Operators' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'My Operators' })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Close operators' })).toBeEnabled();
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-099: Configure reopens the same owner copy with fresh settings and no activation', async () => {
    server.catalog = [{ ...card, installed: { id: 'install-1', revision: 7, releaseId: card.releaseId, version: card.version, permissions: card.permissions } }];
    server.installations = [installation({ origin: 'catalog', canManage: false, version: card.version }), installation({ id: 'other', installationName: 'Other copy' })];
    await open();
    for (const repository of ['acme/updates', 'acme/current']) {
      server.configuration.renovate.repository = repository;
      await fireEvent.click(screen.getByRole('tab', { name: 'Catalog' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Review Release brief v2' }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Configure' }));
      expect(await screen.findByDisplayValue(repository)).toBeVisible();
      expect(screen.queryByRole('article', { name: 'Other copy' })).toBeNull();
    }
    expect(server.mutations).toEqual([]);
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-073: requires permission change review and reconciles stale upgrades without retrying', async () => {
    server.catalogConflict = true;
    server.catalog = [{ ...card, installed: { id: 'install-1', revision: 7, releaseId: 'v1', version: 'v1', permissions: ['GitHub read'] } }];
    await open('Catalog');
    await fireEvent.click(await screen.findByRole('button', { name: 'Review Release brief v2' }));
    const change = await screen.findByRole('button', { name: 'Switch to v2' });
    expect(change).toBeDisabled();
    expect(screen.getByText(/Added: Inference/)).toBeVisible();
    expect(screen.getByText(/only your catalog copy/i)).toBeVisible();
    await fireEvent.click(screen.getByRole('checkbox', { name: /reviewed the changes/ }));
    await fireEvent.click(change);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Refresh/);
    expect(change).toBeDisabled();
    expect(server.mutations).toMatchObject([{ kind: 'catalog', command: { replace: { id: 'install-1', revision: 7, reviewed: true } } }]);
    server.catalog = [];
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh Catalog' }));
    expect(await screen.findByText('No releases available.')).toBeVisible();
    expect(server.mutations).toHaveLength(1);
  });
  it('REQ-OPERATOR-086: retries the same Catalog search page and recovers from an expired cursor', async () => {
    server.catalog = [card, ...Array.from({ length: 6 }, (_, index) => ({ ...card, name: `Tool ${index}`, releaseId: `tool-${index}` }))];
    await open('Catalog');
    const search = await screen.findByRole('searchbox', { name: 'Search Catalog' });
    await fireEvent.input(search, { target: { value: 'Tool' } });
    await screen.findByRole('button', { name: 'Review Tool 4 v2' });
    server.catalogError = new Error('private upstream details');
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t load search results/i);
    expect(screen.queryByText(/private upstream details/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh Catalog' })).toBeNull();
    server.catalogError = null;
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Review Tool 5 v2' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Review Tool 0 v2' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Newer 5' }));
    const next = await screen.findByRole('button', { name: 'Load 5 more' });
    server.catalog = server.catalog.filter(item => item.releaseId !== 'tool-4');
    await fireEvent.click(next);
    await fireEvent.click(await screen.findByRole('button', { name: 'Back to first page' }));
    expect(await screen.findByRole('button', { name: 'Review Tool 0 v2' })).toBeVisible();
    expect(search).toHaveValue('Tool');
    expect(screen.queryByRole('button', { name: 'Review Release brief v2' })).toBeNull();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-086: retries a failed release read without changing the selection or activating it', async () => {
    server.catalog = [card];
    await open('Catalog');
    const review = await screen.findByRole('button', { name: 'Review Release brief v2' });
    server.catalogError = new ApiError('Private details', 503, 'Unavailable');
    await fireEvent.click(review);
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn’t load this release/i);
    expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
    server.catalogError = null;
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: card.name })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Activate' })).toBeEnabled();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-067: distinguishes an unavailable Catalog from an empty list without disclosing access details', async () => {
    server.catalogError = new ApiError('Private access details', 404, 'Not found');
    await open('Catalog');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Catalog unavailable');
    expect(alert).toHaveTextContent(/administrator/);
    expect(screen.queryByText(/Private access details|No releases available/)).toBeNull();
    server.catalogError = null;
    await fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('No releases available.')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-235/236: a release link opens the Catalog installation, not an identically named private draft', async () => {
    const original = window.location.href;
    try {
      window.history.replaceState({}, '', '/app?operatorRelease=v2');
      server.canImportGithub = true;
      const same = { name: card.name, installationName: card.name, canManage: false, version: card.version, trust: 'github-release' };
      server.installations = [installation({ ...same, id: 'my-draft', origin: 'private', submissionStatus: 'draft' }),
        installation({ ...same, origin: 'catalog' })];
      server.catalog = [{ ...card, installed: { id: 'install-1', revision: 7, releaseId: 'v2', version: 'v2', permissions: card.permissions } }];
      render(() => <OperatorActivityButton enabled compact />);
      expect(await screen.findByText(/your catalog copy is installed/i)).toBeVisible();
      await fireEvent.click(await screen.findByRole('button', { name: 'Configure' }));
      const copy = within(await screen.findByRole('article', { name: card.name }));
      expect(copy.getByText('Catalog')).toBeVisible();
      expect(copy.queryByRole('button', { name: /submit|catalog status/i })).toBeNull();
      expect(copy.queryByRole('textbox', { name: /copy name/i })).toBeNull();
      expect(server.mutations).toEqual([]);
    } finally { window.history.replaceState({}, '', original); }
  });
  it('REQ-OPERATOR-067: an unavailable release link never substitutes another Catalog item', async () => {
    const original = window.location.href;
    try {
      window.history.replaceState({}, '', '/app?operatorRelease=hidden');
      server.catalog = [card];
      render(() => <OperatorActivityButton enabled compact />);
      expect(await screen.findByRole('alert')).toHaveTextContent('This release is unavailable');
      expect(screen.queryByText('Release brief')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Activate' })).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Back to Catalog' }));
      expect(await screen.findByRole('button', { name: 'Review Release brief v2' })).toBeVisible();
      expect(screen.getByRole('searchbox', { name: 'Search Catalog' })).toHaveFocus();
      expect(server.mutations).toEqual([]);
    } finally { window.history.replaceState({}, '', original); }
  });
  it('REQ-OPERATOR-226: Create with Codeflare needs a current Pi session and stays separate from importing', async () => {
    server.canImportLocal = true;
    await open('My Operators');
    const trigger = await screen.findByRole('button', { name: 'Create with Codeflare' });
    await fireEvent.click(trigger);
    const send = screen.getByRole('button', { name: 'Send to Codeflare' });
    expect(send).toBeDisabled();
    const pi = { ...runningSession, agentType: 'pi', name: 'Pi #1', workspace: 'terminal', terminalMode: 'classic', piSurface: 'chat' };
    activeSession.list([pi]);
    await fireEvent.input(screen.getByLabelText('Describe your Operator'), { target: { value: 'Summarize releases for owner/project.' } });
    expect(screen.queryByRole('combobox', { name: 'Use session' })).toBeNull();
    expect(screen.getByText(/open.*chat/i)).toBeVisible();
    expect(send).toBeDisabled(); // No fallback, even to a single running chat.
    activeSession.set(pi);
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.getByRole('group', { name: 'Active chat' })).toHaveTextContent('Vibe · Pi #1');
    expect(screen.queryByRole('combobox', { name: 'Use session' })).toBeNull();
    activeSession.list([]);
    await waitFor(() => expect(send).toBeDisabled());
    await fireEvent.click(screen.getByRole('button', { name: 'My Operators' }));
    expect(await screen.findByRole('button', { name: 'Import' })).toBeEnabled();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-238: GitHub creation needs an explicit source when local builds are disabled', async () => {
    server.canImportGithub = true;
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Create with Codeflare' }));
    const pi = { ...runningSession, agentType: 'pi', name: 'Pi #1', workspace: 'terminal', terminalMode: 'classic', piSurface: 'chat' };
    activeSession.list([pi]);
    activeSession.set(pi);
    const send = screen.getByRole('button', { name: 'Send to Codeflare' });
    const input = screen.getByLabelText('Describe your Operator');
    await fireEvent.input(input, { target: { value: 'Summarize releases for owner/project.' } });
    expect(send).toBeDisabled();
    await fireEvent.input(input, { target: { value: 'Summarize releases for owner/project.\nOperator source: acme/brief' } });
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.getByText(/Source: acme\/brief/)).toHaveTextContent('GitHub read: owner/project');
    expect(send).toHaveAccessibleDescription(/Pi #1.*Source: acme\/brief.*GitHub read: owner\/project/);
    expect(screen.queryByText(/GitHub read: .*acme\/brief/)).toBeNull();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-044: the private import picker keeps GitHub separate from local trust, supports cancel and never starts a run', async () => {
    server.canImportGithub = true;
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    expect(screen.queryByRole('button', { name: 'Import build or ZIP' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Import from GitHub' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(server.mutations).toEqual([]);
    await fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Import from GitHub' }));
    const repositoryUrl = 'https://github.com/acme/release-brief';
    await fireEvent.input(screen.getByLabelText('GitHub repository URL'), { target: { value: repositoryUrl } });
    await fireEvent.click(screen.getByRole('button', { name: 'Install private copy' }));
    expect(await screen.findByText(/Release brief.*v1.*GitHub.*disabled.*Mediated requests/i)).toBeVisible();
    expect(server.mutations).toEqual([{ kind: 'github', command: { repositoryUrl } }]);
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-044: an eligible owner imports a disabled ZIP and sees local trust and requested actions without starting it', async () => {
    server.canImportLocal = true;
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Import build or ZIP' }));
    expect(screen.getByLabelText('Operator package')).toHaveAccessibleDescription(/ZIP.*cannot verify the publisher/i);
    expect(screen.getByRole('button', { name: 'Install private copy' })).toHaveAccessibleDescription(/starts disabled/i);
    const file = new File(['fixture'], 'release.zip', { type: 'application/zip' });
    const picker = screen.getByLabelText('Operator package');
    await fireEvent.change(picker, { target: { files: [file] } });
    expect(screen.getByText('release.zip')).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'Clear selected package' }));
    expect(screen.queryByText('release.zip')).toBeNull();
    expect(screen.getByRole('button', { name: 'Install private copy' })).toBeDisabled();
    expect(picker).toHaveFocus();
    await fireEvent.change(picker, { target: { files: [file] } });
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Install private copy' }));
    expect(await screen.findByText(/Release brief.*local-123456789abc.*disabled.*Mediated requests/i)).toBeVisible();
    expect(server.mutations).toEqual([{ kind: 'import', command: ['release.zip'] }]);
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-236: only an eligible private draft offers a first submission, never a Catalog copy or an existing review', async () => {
    server.canImportLocal = server.canImportGithub = true;
    const copy = { canManage: false, origin: 'private', trust: 'local-build' };
    server.installations = [
      installation({ ...copy, id: 'draft', installationName: 'Draft', submissionStatus: 'draft' }),
      installation({ ...copy, id: 'pending', installationName: 'Waiting', trust: 'github-release', submissionStatus: 'pending' }),
      installation({ ...copy, id: 'approved', installationName: 'Released', submissionStatus: 'approved' }),
      installation({ ...copy, id: 'public', installationName: 'Published copy', origin: 'catalog', trust: 'github-release' }),
      installation({ id: 'central', installationName: 'Central', origin: 'shared' }),
    ];
    await open('My Operators');
    const draft = await screen.findByRole('article', { name: 'Draft' });
    expect(within(draft).getByRole('button', { name: 'Submit to Catalog' })).toBeEnabled();
    for (const name of ['Waiting', 'Released', 'Published copy', 'Central']) {
      const card = within(screen.getByRole('article', { name }));
      expect(card.queryByRole('button', { name: /submit|newer release/i })).toBeNull();
      if (name === 'Waiting' || name === 'Released') expect(card.getByRole('button', { name: /catalog status/i })).toBeEnabled();
      else expect(card.queryByRole('button', { name: /catalog status/i })).toBeNull();
      if (name === 'Central') expect(card.queryByRole('button', { name: /remove copy/i })).toBeNull();
    }
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-043: shows owner feedback and resubmits only the reviewed version and description', async () => {
    server.canImportLocal = true;
    server.installations = [installation({ origin: 'private', canManage: false, trust: 'local-build', submissionStatus: 'changes' })];
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Submit to Catalog' }));
    expect(await screen.findByText('Describe the output.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Description for the Catalog' })).toHaveAccessibleDescription(/Describe the output/);
    expect(screen.getByRole('button', { name: 'Submit for review' })).toHaveAccessibleDescription(/settings.*schedule.*stay private/i);
    expect(screen.queryByRole('button', { name: 'Check for a newer release' })).toBeNull();
    expect(screen.getByText('GitHub read')).toBeVisible();
    expect(server.mutations).toEqual([]);
    await fireEvent.input(screen.getByRole('textbox', { name: 'Description for the Catalog' }), { target: { value: 'Describe failed checks.' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('Submitted for review. Your copy stays private.')).toBeVisible();
    const status = await screen.findByRole('button', { name: /catalog status/i });
    expect(screen.queryByRole('button', { name: 'Submit to Catalog' })).toBeNull();
    await fireEvent.click(status);
    expect(await screen.findByText('In review')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Catalog status' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /submit|newer release/i })).toBeNull();
    expect(server.mutations).toEqual([{ kind: 'submit', command: { id: 'install-1', releaseId: 'draft-1', revision: 7,
      controlsRevision: 4, submissionRevision: 2, bundleDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), description: 'Describe failed checks.' } }]);
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-236: previews verified GitHub permissions and submits only the confirmed version', async () => {
    server.canImportGithub = server.githubSubmission = true;
    server.installations = [installation({ origin: 'private', trust: 'github-release', canManage: false, version: 'v1', submissionStatus: 'approved' })];
    await open('My Operators');
    const status = await screen.findByRole('button', { name: /catalog status/i });
    expect(screen.queryByRole('button', { name: 'Submit to Catalog' })).toBeNull();
    await fireEvent.click(status);
    const check = await screen.findByRole('button', { name: 'Check for a newer release' });
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
    server.verificationFails = true;
    await fireEvent.click(check);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
    server.verificationFails = false;
    await fireEvent.click(check);
    expect(await screen.findByText('v2')).toBeVisible();
    expect(screen.getByText(/cccccccc…cccccccc/)).toBeVisible();
    expect(screen.getByText('repository')).toBeVisible();
    expect(screen.getByText('GitHub read · Inference')).toBeVisible();
    expect(screen.getByText('api.github.com')).toBeVisible();
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Published')).toBeVisible();
    expect(server.mutations).toEqual([]);
    await fireEvent.click(await screen.findByRole('button', { name: 'Check for a newer release' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('Submitted for review. Your copy stays private.')).toBeVisible();
    expect(server.mutations).toEqual([{ kind: 'version', command: { id: 'install-1', releaseId: 'original-1', revision: 7,
      controlsRevision: 4, submissionRevision: 2, fingerprint: 'f'.repeat(64), description: 'Report job failures.' } }]);
  });
  it('REQ-OPERATOR-236: submits a newer GitHub build directly from requested changes', async () => {
    server.canImportGithub = server.githubSubmission = true;
    server.githubFeedback = 'Replace the restricted build.';
    server.installations = [installation({ origin: 'private', trust: 'github-release', canManage: false, version: 'v0', submissionStatus: 'changes' })];
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Submit to Catalog' }));
    expect(await screen.findByText(server.githubFeedback)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeDisabled();
    await fireEvent.click(screen.getByRole('button', { name: 'Check for a newer release' }));
    expect(await screen.findByText('v2')).toBeVisible();
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText('Submitted for review. Your copy stays private.')).toBeVisible();
    expect(server.mutations).toEqual([{ kind: 'version', command: { id: 'install-1', releaseId: 'original-1', revision: 7,
      controlsRevision: 4, submissionRevision: 2, fingerprint: 'f'.repeat(64), description: 'Report job failures.' } }]);
  });
  it('REQ-OPERATOR-236: refreshes status after an uncertain GitHub submission before offering another check', async () => {
    server.canImportGithub = server.githubSubmission = server.saveError = true;
    server.installations = [installation({ origin: 'private', trust: 'github-release', canManage: false, version: 'v1', submissionStatus: 'approved' })];
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: /catalog status/i }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Check for a newer release' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
    expect(await screen.findByText(/Submission not confirmed/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check for a newer release' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    expect(await screen.findByRole('button', { name: 'Check for a newer release' })).toBeVisible();
  });
  it('REQ-OPERATOR-247: names the delegated decision before starting a review schedule', async () => {
    server.installations = [installation({ origin: 'catalog', canManage: false, automaticRuns: true, automaticRunStatus: 'inactive',
      requestedCapabilities: ['catalog-review'], canActivateAutomaticRuns: true, repetitionIntervalSeconds: 1800 })];
    await open('My Operators');
    const review = await screen.findByRole('button', { name: 'Review delegation' });
    await fireEvent.click(review);
    const consent = within(screen.getByRole('group', { name: 'Delegate review' }));
    const cancel = consent.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    expect(consent.getByText(/Every 30 minutes/)).toBeVisible();
    await fireEvent.click(cancel);
    expect(review).toHaveFocus();
    await fireEvent.click(review);
    const start = screen.getByRole('button', { name: 'Delegate review and activate' });
    expect(start).toHaveAccessibleDescription(/approve submitted versions.*flag concerns.*cannot publish or install/i);
    expect(server.mutations).toEqual([]);
    await fireEvent.click(start);
    await waitFor(() => expect(server.mutations).toEqual([
      { kind: 'activate', command: { installationId: 'install-1', revision: 7, catalogReview: true } },
    ]));
  });
  it('REQ-OPERATOR-209/216: expired personal consent requires reauthorization and an uncertain response needs refresh before stopping', async () => {
    const pin = installation({ origin: 'catalog', canManage: false, automaticRuns: true, automaticRunStatus: 'expired',
      canActivateAutomaticRuns: true, repetitionIntervalSeconds: 1800 });
    server.installations = [pin];
    server.activateError = new Error('lost response');
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Review schedule' }));
    const consent = within(screen.getByRole('group', { name: 'Automatic runs' }));
    expect(screen.getByRole('switch', { name: 'Enabled for Updates', checked: true })).toHaveAccessibleDescription(/Schedule expired/);
    const start = consent.getByRole('button', { name: 'Reauthorize schedule' });
    expect(consent.getByText(/Every 30 minutes/)).toBeVisible();
    expect(server.mutations).toEqual([]);
    await fireEvent.click(start);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Refresh installations/);
    expect(start).toBeDisabled();
    server.installations = [{ ...pin, automaticRunStatus: 'active' }];
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh installations' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Stop schedule' }));
    await waitFor(() => expect(server.mutations).toEqual([
      { kind: 'activate', command: { installationId: 'install-1', revision: 7 } },
      { kind: 'deactivate', command: { installationId: 'install-1', revision: 7 } },
    ]));
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-226: inspects the bound private test and opens its exact run without starting work', async () => {
    server.installations = [installation({ origin: 'private', canManage: false, testActivityId: 'test-2' })];
    server.detail = { ...server.detail, activityId: 'test-2', version: 'v0.1.27', result: { summary: 'A new release is available.' } };
    await open('My Operators');
    const review = await screen.findByRole('button', { name: 'Review test' });
    expect(screen.queryByText('A new release is available.')).toBeNull();
    await fireEvent.click(review);
    expect(await screen.findByText('A new release is available.')).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Test run' })).getByText('completed')).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'View test run' }));
    const runs = screen.getByRole('tabpanel', { name: 'Runs' });
    expect(await within(runs).findByText('A new release is available.')).toBeVisible();
    await expandTechnicalDetails(runs);
    expect(within(runs).getByText('test-2')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Runs' })).toHaveAttribute('aria-selected', 'true');
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-226: a different test result cannot attest to the current private copy', async () => {
    server.installations = [installation({ origin: 'private', canManage: false, testActivityId: 'test-2' })];
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: 'Review test' }));
    expect(await screen.findByText('Test result unavailable for this version.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'View test run' })).toBeNull();
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-226: My Operators shows the private pin and saves only personal settings without running', async () => {
    server.installations = [installation({ origin: 'private', canManage: false, requestedCapabilities: ['fetch', 'inference'] })];
    await open('My Operators');
    expect(await screen.findByText('Private')).toBeVisible();
    expect(screen.getByText('v0.1.27')).toBeVisible();
    expect(screen.getByText(/Mediated requests.*Inference/)).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
    const field = await screen.findByDisplayValue('acme/updates');
    await fireEvent.input(field, { target: { value: 'acme/another' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(server.mutations).toEqual([{ kind: 'personal-settings', command: {
      id: 'install-1', revision: 7, configuration: { ...server.configuration,
        renovate: { ...server.configuration.renovate, repository: 'acme/another' } } } }]));
    expect(await screen.findByText(/settings saved.*disabled/i)).toBeVisible();
    expect(server.prepared).toEqual({});
  });
  async function reviewWithUnsavedSettings(different: boolean) {
    const copy = installation({ origin: 'private' });
    const target = different ? installation({ id: 'install-2', installationName: 'Other copy' }) : copy;
    server.installations = different ? [copy, target] : [copy];
    await open('My Operators');
    const dialog = screen.getByRole('dialog').querySelector('dialog')!;
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    const row = within(await screen.findByRole('article', { name: 'Updates' }));
    await fireEvent.click(row.getByRole('button', { name: 'Configure' }));
    const field = await row.findByDisplayValue('acme/updates');
    await fireEvent.input(field, { target: { value: 'acme/changed' } });
    const run = (different ? within(screen.getByRole('article', { name: 'Other copy' })) : row).getByRole('button', { name: 'Run once' });
    run.focus();
    await fireEvent.click(run);
    return { field, run, target };
  }
  it('does not preview or execute a target disabled during Run once confirmation', async () => {
    const { target } = await reviewWithUnsavedSettings(true);
    const discard = screen.getByRole('button', { name: 'Discard edits' });
    target.enabled = false;
    await fireEvent.click(discard);
    expect(screen.queryByRole('heading', { name: 'Start a manual run' })).toBeNull();
    expect(server.previewTargets).toEqual([]);
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });
  it.each([false, true])('protects configuration before Run once, including a different target: %s', async different => {
    const { field, run, target } = await reviewWithUnsavedSettings(different);
    await fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(run).toHaveFocus();
    expect(field).toHaveValue('acme/changed');
    expect(server.previewTargets).toEqual([]);
    await fireEvent.click(run);
    await fireEvent.click(screen.getByRole('button', { name: 'Discard edits' }));
    expect(await screen.findByRole('button', { name: 'Start one run' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Back to My Operators' })).toHaveFocus();
    expect(server.previewTargets).toEqual([target.id]);
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-226: reports unsaved copy edits to the overlay until reverted or discarded', async () => {
    server.installations = [installation({ origin: 'private', canManage: false })];
    let dirty = false;
    render(() => <OperatorInstalled locked={() => {}} opened={() => {}} dirty={value => { dirty = value; }} />);
    await fireEvent.click(await screen.findByRole('button', { name: 'Configure' }));
    const field = await screen.findByDisplayValue('acme/updates');
    expect(dirty).toBe(false);
    await fireEvent.input(field, { target: { value: 'acme/changed' } });
    await waitFor(() => expect(dirty).toBe(true));
    await fireEvent.input(field, { target: { value: 'acme/updates' } });
    await waitFor(() => expect(dirty).toBe(false));
    await fireEvent.input(screen.getByRole('textbox', { name: /copy name/i }), { target: { value: 'Unsubmitted' } });
    await waitFor(() => expect(dirty).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
    await waitFor(() => expect(dirty).toBe(false));
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-226: discarding shared settings or an import clears the overlay draft signal', async () => {
    server.canImportGithub = true;
    let dirty = false;
    render(() => <OperatorInstalled locked={() => {}} opened={() => {}} dirty={value => { dirty = value; }} />);
    await configure();
    await fireEvent.input(await screen.findByDisplayValue('acme/updates'), { target: { value: 'acme/changed' } });
    await waitFor(() => expect(dirty).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel configuration' }));
    await waitFor(() => expect(dirty).toBe(false));
    expect(screen.getByRole('button', { name: 'Configure' })).toHaveFocus();
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Import from GitHub' }));
    await fireEvent.input(screen.getByLabelText('GitHub repository URL'), { target: { value: 'https://github.com/acme/brief' } });
    await waitFor(() => expect(dirty).toBe(true));
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(dirty).toBe(false));
    expect(server.mutations).toEqual([]);
  });
  it('REQ-OPERATOR-099: a changed personal revision stops review before preparation', async () => {
    server.installations = [installation({ origin: 'private', canManage: false, revision: 7 })];
    Object.assign(server.preview, { revision: 8 });
    await review();
    expect(await screen.findByText(/Installation changed or invocation unavailable/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start one run' })).toBeNull();
    expect(server.prepared).toEqual({});
  });
  it.each([true, false])('REQ-OPERATOR-099: explicit owner enable toggle changes only the selected installation from %s', async enabled => {
    server.installations = [installation({ origin: 'private', canManage: false, enabled, requestedCapabilities: ['fetch'] })];
    await open('My Operators');
    const toggle = await screen.findByRole('switch', { name: 'Enabled for Updates', checked: enabled });
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveTextContent(enabled ? 'Enabled' : 'Disabled');
    expect(toggle).toHaveAccessibleDescription(enabled ? /manual and scheduled runs.*may finish.*Schedule off/i : /manual runs only.*Schedule off/i);
    expect(screen.getByText('Schedule off')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(Enable|Disable)$/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run once' })).toHaveAccessibleDescription(enabled ? /Updates.*Enabled/ : /Updates.*Disabled/);
    await fireEvent.click(toggle);
    await waitFor(() => expect(server.mutations).toEqual([{ kind: 'personal-enable', command: { id: 'install-1', revision: 7, enabled: !enabled } }]));
    expect(server.prepared).toEqual({});
  });
  it('REQ-OPERATOR-226 AC5/6: editing a disabled copy cannot enable it or authorize an unconfirmed schedule', async () => {
    server.installations = [installation({ origin: 'catalog', canManage: false, enabled: false, automaticRuns: true, automaticRunStatus: 'unconfirmed' })];
    await open('My Operators');
    const toggle = await screen.findByRole('switch', { name: 'Enabled for Updates', checked: false });
    expect(toggle).toHaveAccessibleDescription(/Schedule unconfirmed/);
    expect(screen.getByText(/Refresh installations to check the schedule/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Review schedule|Activate schedule|Stop schedule/ })).toBeNull();
    await configure();
    expect(toggle).toBeDisabled();
    toggle.click();
    await fireEvent.click(await screen.findByRole('button', { name: 'Cancel configuration' }));
    expect(toggle).toBeEnabled();
    expect(toggle).not.toBeChecked();
    expect(server.mutations).toEqual([]);
  });
  it.each([{ approved: false }, { restriction: 'inference' }, { application: null }])(
    'REQ-OPERATOR-226 AC2/7: an owner can turn off but not enable a blocked copy (%j)', async limit => {
      const pin = installation({ origin: 'catalog', canManage: false, ...limit });
      server.installations = [pin, { ...pin, id: 'install-2', installationName: 'Another', enabled: false }];
      await open('My Operators');
      const card = within(await screen.findByRole('article', { name: 'Updates' }));
      const toggle = card.getByRole('switch', { name: 'Enabled for Updates', checked: true });
      expect(toggle).toBeEnabled();
      if ('approved' in limit) expect(card.getByText('Approval required')).toBeVisible();
      if ('restriction' in limit) expect(card.getByText(/Blocked by Capability Limits: inference/)).toBeVisible();
      if ('application' in limit) expect(card.getByText(/Install a compatible release/)).toBeVisible();
      else expect(card.getByRole('button', { name: 'Run once' })).toBeDisabled();
      const unavailable = screen.getByRole('switch', { name: 'Enabled for Another', checked: false });
      expect(unavailable).toBeDisabled();
      unavailable.click();
      await fireEvent.click(toggle);
      await waitFor(() => expect(server.mutations).toEqual([{ kind: 'personal-enable', command: { id: 'install-1', revision: 7, enabled: false } }]));
    });
  it.each([390, 1024])('REQ-OPERATOR-086: at %i px the visible footer refreshes only the current inventory and preserves its search', async width => {
    const previous = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    try {
      server.canImportLocal = true;
      await open('My Operators');
      const panel = screen.getByRole('dialog');
      expect(await within(panel).findByRole('button', { name: 'Create with Codeflare' })).toBeVisible();
      expect(within(panel).queryByRole('button', { name: 'Refresh runs' })).toBeNull();
      expect(within(panel).getByText('1 operator on this page')).toBeVisible();
      const field = within(panel).getByRole('searchbox', { name: 'Find an installed operator' });
      await fireEvent.input(field, { target: { value: 'security' } });
      server.installations = [installation({ name: 'Security check' })];
      await fireEvent.click(within(panel).getByRole('button', { name: 'Refresh installations' }));
      expect(await within(panel).findByRole('heading', { name: 'Security check' })).toBeVisible();
      expect(field).toHaveValue('security');
      await fireEvent.click(within(panel).getByRole('tab', { name: 'Runs' }));
      expect(within(panel).getByRole('button', { name: 'Refresh runs' })).toBeVisible();
      expect(within(panel).queryByRole('button', { name: 'Refresh installations' })).toBeNull();
      expect(server.mutations).toEqual([]);
    } finally { Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: previous }); }
  });
  it('REQ-OPERATOR-086: follows a bounded release result and returns focus to the same run without replay', async () => {
    server.detail = { ...server.detail, version: 'v1', result: { status: 'brief', repository: 'owner/repo', tag: 'v3.4',
      summary: 'A new sign-in option.', quote: 'Passkeys now supported', source: 'https://api.github.com/repos/owner/repo/releases/latest' } };
    await open();
    await fireEvent.click(await screen.findByRole('button', { name: 'View run-1' }));
    const back = await screen.findByRole('button', { name: 'Back to activities' });
    await waitFor(() => expect(document.activeElement).toBe(back));
    expect(await screen.findByText('Passkeys now supported')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open release notes' })).toHaveAttribute('href', 'https://github.com/owner/repo/releases/tag/v3.4');
    await fireEvent.click(back);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View run-1' })));
    expect(server.mutations).toEqual([]);
  });
  it.each([['owner/repo', '../x', 'https://api.github.com/repos/owner/repo/releases/latest'],
    ['owner/repo', 'v3', 'https://outside.test/'], ['../repo', 'v3', 'https://api.github.com/repos/../repo/releases/latest']])(
    'REQ-OPERATOR-086: an unverified release source for %s %s cannot create links', async (repository, tag, source) => {
      server.detail = { ...server.detail, result: { repository, tag, source, status: 'brief', summary: 'Read only', quote: 'Safe' } };
      await open();
      await fireEvent.click(await screen.findByRole('button', { name: 'View run-1' }));
      expect(await screen.findByText('Read only')).toBeVisible();
      expect(screen.queryByRole('link', { name: 'Open release notes' })).toBeNull();
    });
  it.each(['Back to My Operators', 'Cancel'])('REQ-OPERATOR-099: %s restores keyboard focus to the selected installation without preparing a run', async action => {
    server.installations = [installation(), installation({ id: 'second', installationName: 'Another workspace' })];
    await open('My Operators');
    const launcher = async () => within(await screen.findByRole('article', { name: 'Another workspace' })).getByRole('button', { name: 'Run once' });
    const trigger = await launcher();
    trigger.focus();
    await fireEvent.click(trigger);
    const back = await screen.findByRole('button', { name: 'Back to My Operators' });
    await waitFor(() => expect(back).toHaveFocus());
    await fireEvent.click(await screen.findByRole('button', { name: action }));
    const restored = await launcher();
    await waitFor(() => expect(restored).toHaveFocus());
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
    await fireEvent.keyDown(restored, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Operator activity' })).toHaveFocus();
  });
  it('AC1/8: keeps segments and nested navigation in the existing dialog without preparing work on opening', async () => {
    await review();
    expect(screen.getByRole('tab', { name: 'My Operators' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Runs' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back to My Operators' })).toBeTruthy();
    expect(screen.getByText('Review one invocation. Automatic scheduling is a separate setting.')).toBeVisible();
    expect(server.prepared).toEqual({});
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { name: 'My Operators' })).toBeTruthy();
    expect(screen.getByText('Run once when needed. Automatic runs are optional and configured separately.')).toBeVisible();
    expect(server.prepared).toEqual({});
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Operator activity' }));
  });

  it('AC2: preserves current-page search and pagination when details return or no rows match', async () => {
    server.page.push({ ...row('run-2', 'Pull Request Reviewer'), operatorId: 'reviewer' });
    server.nextCursor = 'run-2';
    await open();
    const search = screen.getByRole('searchbox', { name: 'Find a run' });
    await fireEvent.input(search, { target: { value: 'Renovate' } });
    expect(screen.queryByRole('button', { name: 'View run-2' })).toBeNull();
    expect(screen.getByText(/current page/i)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'View run-1' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Back to activities' }));
    expect((screen.getByRole('searchbox', { name: 'Find a run' }) as HTMLInputElement).value).toBe('Renovate');
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Find a run' }), { target: { value: 'no-match' } });
    expect(screen.getByText(/no matching runs/i)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Load 5 more' }));
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Find a run' }), { target: { value: '' } });
    expect(await screen.findByRole('button', { name: 'View older-run' })).toBeTruthy();
  });

  it('AC2: Installed search filters only the current page and survives empty matches, pagination and manual-review back navigation', async () => {
    server.installations = [installation(),
      installation({ id: 'review-install', name: 'Pull Request Reviewer', installationName: 'Review workspace', repository: 'acme/service' }),
      installation({ id: 'monitor-install', name: 'Checks', installationName: 'Special queue', repository: 'acme/observability' })];
    server.installCursor = 'older-installations';
    server.olderInstallations = [installation({ id: 'older-install', installationName: 'Older updates' })];
    await open('My Operators');
    await screen.findByRole('article', { name: 'Review workspace' });
    const panel = screen.getByRole('tabpanel', { name: 'My Operators' });
    expect(within(panel).queryByRole('article', { name: 'Older updates' })).toBeNull();
    const search = within(panel).getByRole('searchbox', { name: 'Find an installed operator' });
    await fireEvent.input(search, { target: { value: '  REVIEWER  ' } });
    expect(within(panel).getByRole('article', { name: 'Review workspace' })).toBeTruthy();
    expect(within(panel).queryByRole('article', { name: 'Updates' })).toBeNull();
    expect(within(panel).queryByRole('article', { name: 'Special queue' })).toBeNull();
    await fireEvent.input(search, { target: { value: 'special queue' } });
    expect(within(panel).getByRole('article', { name: 'Special queue' })).toBeTruthy();
    expect(within(panel).queryByRole('article', { name: 'Review workspace' })).toBeNull();
    await fireEvent.input(search, { target: { value: 'observability' } });
    expect(within(panel).getByRole('article', { name: 'Special queue' })).toBeTruthy();
    expect(within(panel).getByText(/current page/i)).toBeTruthy();
    await fireEvent.input(search, { target: { value: 'older' } });
    expect(within(panel).getByText('No matching installed operators on this page.')).toBeTruthy();
    expect(within(panel).queryByRole('article')).toBeNull();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Load 5 more' }));
    expect(await within(panel).findByRole('article', { name: 'Older updates' })).toBeTruthy();
    expect((within(panel).getByRole('searchbox', { name: 'Find an installed operator' }) as HTMLInputElement).value).toBe('older');
    await fireEvent.click(within(panel).getByRole('button', { name: 'Run once' }));
    await within(panel).findByRole('heading', { name: 'Start a manual run' });
    await fireEvent.click(within(panel).getByRole('button', { name: 'Back to My Operators' }));
    expect(await within(panel).findByRole('article', { name: 'Older updates' })).toBeTruthy();
    expect((within(panel).getByRole('searchbox', { name: 'Find an installed operator' }) as HTMLInputElement).value).toBe('older');
    await fireEvent.click(within(panel).getByRole('button', { name: 'Newer 5' }));
    expect(await within(panel).findByText('No matching installed operators on this page.')).toBeTruthy();
    expect(within(panel).queryByRole('article', { name: 'Older updates' })).toBeNull();
    await fireEvent.input(within(panel).getByRole('searchbox', { name: 'Find an installed operator' }), { target: { value: '' } });
    expect(within(panel).getByRole('article', { name: 'Review workspace' })).toBeTruthy();
  });

  it.each(['Runs', 'My Operators'])('AC2: %s uses identical five-entry navigation through every row and back', async segment => {
    const rows = Array.from({ length: 12 }, (_, index) => segment === 'Runs' ? row(`run-${index + 1}`)
      : installation({ id: `install-${index + 1}`, installationName: `Installation ${index + 1}` }));
    for (const offset of [0, 5, 10]) {
      const key = offset ? `page-${offset}` : '';
      const next = offset === 10 ? null : `page-${offset + 5}`;
      if (segment === 'Runs') server.runPages[key] = { items: rows.slice(offset, offset + 5), nextCursor: next };
      else server.installationPages[key] = { items: rows.slice(offset, offset + 5), cursor: next };
    }
    await open(segment);
    const panel = screen.getByRole('tabpanel', { name: segment });
    const firstRow = (index: number) => segment === 'Runs'
      ? within(panel).findByRole('button', { name: `View run-${index}` })
      : within(panel).findByRole('article', { name: `Installation ${index}` });
    const assertPage = async (start: number, count: number) => {
      await firstRow(start);
      expect(within(panel).getAllByRole('article')).toHaveLength(count);
      for (let index = start; index < start + count; index += 1) await firstRow(index);
    };
    await assertPage(1, 5);
    // Intentional shared user-copy contract, paired with the actual page transitions.
    expect(within(panel).queryByRole('button', { name: 'Newer 5' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /more installations|newer installations/i })).toBeNull();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Load 5 more' }));
    await assertPage(6, 5);
    await fireEvent.click(within(panel).getByRole('button', { name: 'Load 5 more' }));
    await assertPage(11, 2);
    expect(within(panel).queryByRole('button', { name: 'Load 5 more' })).toBeNull();
    await fireEvent.click(within(panel).getByRole('button', { name: 'Newer 5' }));
    await assertPage(6, 5);
    await fireEvent.click(screen.getByRole('tab', { name: segment === 'Runs' ? 'My Operators' : 'Runs' }));
    await fireEvent.click(screen.getByRole('tab', { name: segment }));
    await assertPage(6, 5);
    await fireEvent.click(within(panel).getByRole('button', { name: 'Newer 5' }));
    await assertPage(1, 5);
    expect(within(panel).queryByRole('button', { name: 'Newer 5' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('AC2/10: retries an unavailable Installed page without losing its five-entry cursor or search', async () => {
    const rows = Array.from({ length: 10 }, (_, index) => installation({ id: `install-${index + 1}`,
      installationName: `Installation ${index + 1}` }));
    server.installationPages = { '': { items: rows.slice(0, 5), cursor: 'page-5' },
      'page-5': { items: rows.slice(5), cursor: null } };
    await open('My Operators');
    const panel = screen.getByRole('tabpanel', { name: 'My Operators' });
    await within(panel).findByRole('article', { name: 'Installation 1' });
    await fireEvent.input(within(panel).getByRole('searchbox', { name: 'Find an installed operator' }),
      { target: { value: 'Installation 7' } });
    expect(within(panel).getByText('No matching installed operators on this page.')).toBeTruthy();
    server.installError = true;
    await fireEvent.click(within(panel).getByRole('button', { name: 'Load 5 more' }));
    await within(panel).findByText('Installations unavailable');
    server.installError = false;
    await fireEvent.click(within(panel).getByRole('button', { name: 'Retry installations' }));
    await within(panel).findByRole('article', { name: 'Installation 7' });
    expect(within(panel).getAllByRole('article')).toHaveLength(1);
    expect((within(panel).getByRole('searchbox', { name: 'Find an installed operator' }) as HTMLInputElement).value).toBe('Installation 7');
    await fireEvent.input(within(panel).getByRole('searchbox', { name: 'Find an installed operator' }), { target: { value: '' } });
    expect(within(panel).getAllByRole('article')).toHaveLength(5);
    await fireEvent.click(within(panel).getByRole('button', { name: 'Newer 5' }));
    await within(panel).findByRole('article', { name: 'Installation 1' });
    expect(within(panel).getAllByRole('article')).toHaveLength(5);
    expect(server.prepared).toEqual({});
  });

  it('AC2: filters the visible page by operator independently of execution state', async () => {
    server.page.push({ ...row('run-2', 'Pull Request Reviewer'), operatorId: 'reviewer' });
    await open();
    const filter = screen.getByRole('combobox', { name: 'Filter runs by operator' });
    // Intentional uppercase user-copy contract: native mobile pickers must show
    // the same labels as the closed control, without changing filter values.
    expect(within(filter).getByRole('option', { name: 'ALL OPERATORS' })).toBeTruthy();
    expect(within(filter).getByRole('option', { name: 'RENOVATE DISPATCHER' })).toBeTruthy();
    expect(within(filter).getByRole('option', { name: 'PULL REQUEST REVIEWER' })).toBeTruthy();
    await fireEvent.change(filter, { target: { value: 'reviewer' } });
    expect(screen.queryByRole('button', { name: 'View run-1' })).toBeNull();
    expect(screen.getByRole('button', { name: 'View run-2' })).toBeTruthy();
  });

  it('AC3: presents supplied version and outcomes separately from completed execution, without inventing missing counts', async () => {
    server.page = [{ ...row('run-1'), version: 'v0.1.27', resultSummary: { assessed: 1, merged: 0, notMerged: 1, deferred: 0, unknown: 0 } }];
    await open();
    expect(screen.getByText('v0.1.27')).toBeTruthy();
    expect(screen.getByText('0 merged')).toBeTruthy();
    expect(screen.getByText('1 not merged')).toBeTruthy();
    expect(screen.getByText('Finished')).toBeVisible();
    expect(screen.queryByText(/all clear/i)).toBeNull();
  });

  it('AC3: makes unavailable outcome metadata explicit rather than showing zero merges', async () => {
    await open();
    expect(await screen.findByText('Outcome details unavailable')).toBeTruthy();
    expect(screen.queryByText('0 merged')).toBeNull();
  });

  it('AC4: exposes full bounded multiline assessments and safe PR links without treating SDK release as physical cessation', async () => {
    await open();
    await fireEvent.click(screen.getByRole('button', { name: 'View run-1' }));
    await waitFor(() => expect(screen.getByText(/SDK release confirmed/)).toBeTruthy());
    expect(screen.getByText(/Collection: consumed/)).toBeTruthy();
    const full = screen.getByText('Read full assessment');
    await fireEvent.click(full);
    expect(screen.getByText(/Readable assessment\./).textContent).toContain('Readable assessment. '.repeat(90));
    expect(screen.getByRole('link', { name: 'PR #42' }).getAttribute('href')).toBe('https://github.com/acme/updates/pull/42');
    expect(screen.queryByText(/physically stopped/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'View diagnostics' })).toBeTruthy();
    await fireEvent.click(screen.getByText('Technical details', { selector: 'summary' }));
    expect(screen.getByRole('button', { name: 'Copy activity ID' })).toBeVisible();
  });

  it('AC4: keeps explicitly opened diagnostics visible across elapsed time, focus and reconnect', async () => {
    vi.useFakeTimers();
    render(() => <OperatorActivityButton enabled />);
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'View run-1' }));
    await vi.advanceTimersByTimeAsync(0);
    await fireEvent.click(screen.getByRole('button', { name: 'View diagnostics' }));
    await vi.advanceTimersByTimeAsync(0);
    // The first explicit action must read evidence, not reveal another open button.
    expect(screen.queryByRole('button', { name: 'View diagnostics' })).toBeNull();
    const failure = 'Diagnostic metadata is invalid or unavailable. It cannot be used as evidence.';
    expect(screen.getByText(failure)).toBeTruthy();
    // A forbidden background read would replace this retained error with a
    // different public outcome. Only the next explicit open may consume it.
    server.diagnosticError = new ApiError('Forbidden', 403, 'Forbidden');
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText(failure)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide diagnostics' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Hide diagnostics' }));
    expect(screen.queryByText(failure)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'View diagnostics' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText(failure)).toBeNull();
    expect(screen.getByText('Diagnostics are not available: access or permission could not be confirmed.')).toBeVisible();
    expect(server.prepared).toEqual({});
  });

  it('AC4: never creates external assessment links from an untrusted repository path or opaque URL', async () => {
    server.detail.result = { repository: 'acme/updates?token=PRIVATE', results: [{ pullRequest: 42,
      outcome: 'NOT_MERGED', decision: 'DO_NOT_MERGE', comment: '<script>not executable</script>', url: 'javascript:alert(1)' }] };
    await open();
    await fireEvent.click(screen.getByRole('button', { name: 'View run-1' }));
    await screen.findByRole('button', { name: 'Back to activities' });
    expect(screen.queryByRole('link', { name: 'PR #42' })).toBeNull();
    expect(screen.queryByRole('link', { name: /posted assessment/i })).toBeNull();
    expect(screen.queryByText('PRIVATE')).toBeNull();
  });

  it('AC5/6: distinguishes each real installation and never grants invocation through management', async () => {
    server.installations = [installation({ id: 'manage-only', installationName: 'Managed only', canInvoke: false }),
      installation({ id: 'invoke-only', installationName: 'Invocation only', canManage: false })];
    await open('My Operators');
    const first = await screen.findByRole('article', { name: 'Managed only' });
    const second = screen.getByRole('article', { name: 'Invocation only' });
    expect(within(first).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(true);
    expect(within(first).getByText(/invocation permission required/i)).toBeTruthy();
    expect(within(second).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(false);
    expect(within(second).queryByRole('checkbox')).toBeNull();
    expect(within(second).getByText(/management permission/i)).toBeTruthy();
  });

  it.each([
    {}, { enabled: false }, { approved: false }, { application: null, guidedMode: null, automaticRuns: null },
  ])('AC5/6: retains management navigation independently of invocation and readiness %j', async extra => {
    server.installations = [installation({ ...extra, canManage: true, canInvoke: false })];
    await open('My Operators');
    const item = await screen.findByRole('article', { name: 'Updates' });
    if ('application' in extra && extra.application === null) {
      expect(within(item).queryByRole('button', { name: 'Run once' })).toBeNull();
      expect(within(item).getByText('Install a compatible release before starting.')).toBeVisible();
    } else expect(within(item).getByRole('button', { name: 'Run once' })).toBeDisabled();
    // Intentional navigation contract: this usable link enters the existing reauthorizing management route.
    expect(screen.getByRole('link', { name: 'Manage installations' }).getAttribute('href')).toBe('/operators');
    expect(server.prepared).toEqual({});
    expect(server.configuration.renovate.automaticRuns).toBe(false);
  });

  it.each([true, false])('AC5: invocation permission %s never grants management navigation', async canInvoke => {
    server.installations = [installation({ canManage: false, canInvoke })];
    await open('My Operators');
    const item = await screen.findByRole('article', { name: 'Updates' });
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    expect(within(item).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(!canInvoke);
    expect(server.prepared).toEqual({});
  });

  it('AC5: offers one management destination for a mixed inventory without granting invocation to managers', async () => {
    server.installations = [installation({ id: 'invoke-only', installationName: 'Invocation only', canManage: false }),
      installation({ id: 'manage-only', installationName: 'Managed only', canInvoke: false }),
      installation({ id: 'second-manager', installationName: 'Second managed installation', canInvoke: false })];
    await open('My Operators');
    const managed = await screen.findByRole('article', { name: 'Managed only' });
    const invoked = screen.getByRole('article', { name: 'Invocation only' });
    const secondManaged = screen.getByRole('article', { name: 'Second managed installation' });
    expect(screen.getByRole('link', { name: 'Manage installations' }).getAttribute('href')).toBe('/operators');
    for (const item of [managed, invoked, secondManaged]) {
      expect(within(item).queryByRole('link', { name: 'Manage installations' })).toBeNull();
    }
    expect(within(managed).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(true);
    expect(within(secondManaged).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(true);
    expect(within(invoked).getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(false);
    expect(server.prepared).toEqual({});
  });

  it.each([false, true])('AC5/10: does not invent management eligibility for an empty or unavailable inventory (error=%s)', async unavailable => {
    server.installations = []; server.installError = unavailable;
    await open('My Operators');
    await screen.findByText(unavailable ? 'Installations unavailable' : 'No installed operators on this page.');
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('AC5: refreshed management revocation removes navigation while preserving invocation eligibility', async () => {
    await open('My Operators');
    expect((await screen.findByRole('link', { name: 'Manage installations' })).getAttribute('href')).toBe('/operators');
    server.installations = [installation({ canManage: false })];
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh installations' }));
    await screen.findByText(/management permission required to change scheduling/i);
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    expect(screen.getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(false);
    expect(server.prepared).toEqual({});
  });

  it.each([
    { enabled: false }, { approved: false }, { application: null, guidedMode: null, automaticRuns: null },
  ])('AC6: does not offer a usable launcher for installation state %j', async extra => {
    server.installations = [installation(extra)];
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    if ('application' in extra && extra.application === null) {
      expect(within(card).queryByRole('button', { name: 'Run once' })).toBeNull();
      expect(within(card).getByText('Install a compatible release before starting.')).toBeVisible();
    } else {
      const button = within(card).getByRole('button', { name: 'Run once' });
      expect(button).toBeDisabled();
      await fireEvent.click(button);
    }
    expect(server.mutations).toEqual([]);
    expect(server.prepared).toEqual({});
    expect(screen.queryByRole('heading', { name: 'Start a manual run' })).toBeNull();
  });

  it('AC6/10: exposes unsupported scheduling and installation load errors honestly with retry', async () => {
    server.installError = true;
    await open('My Operators');
    expect(await screen.findByText('Installations unavailable')).toBeTruthy();
    expect(screen.queryByText(/no installed operators/i)).toBeNull();
    server.installError = false; server.installations = [installation({ application: null, guidedMode: null, automaticRuns: null })];
    await fireEvent.click(screen.getByRole('button', { name: 'Retry installations' }));
    expect(await screen.findByText('Not configurable')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('AC7: explicitly saves supported scheduling with the current revision and unrelated configuration/policy preserved', async () => {
    await open('My Operators');
    await configure();
    await fireEvent.click(await screen.findByRole('checkbox', { name: /automatic runs/i }));
    expect(screen.getByText(/saving.*disables/i)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await waitFor(() => expect(server.savedRevision).toBe(7));
    expect(server.configuration).toEqual({ renovate: { repository: 'acme/updates', automaticRuns: true, repetitionIntervalSeconds: 3600 }, retained: 'unchanged' });
    expect(server.savedPolicy).toEqual({ capabilities: ['fetch', 'inference'], resourceProfileId: null });
    expect(server.prepared).toEqual({});
    expect(await screen.findByText(/saved.*disabled/i)).toBeTruthy();
    await configure();
    await waitFor(() => {
      expect((screen.getByRole('checkbox', { name: /automatic runs/i }) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByRole('button', { name: /run once/i }).hasAttribute('disabled')).toBe(true);
    });
    await configure();
    await fireEvent.click(screen.getByRole('checkbox', { name: /automatic runs/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await waitFor(() => expect(server.savedRevision).toBe(8));
    expect(server.configuration).toEqual({ renovate: { repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3600 }, retained: 'unchanged' });
    expect(server.installations[0].enabled).toBe(false);
    expect(server.prepared).toEqual({});
  });

  it('AC7: lets a manager edit supported scheduling while the installation remains disabled', async () => {
    server.installations = [installation({ enabled: false, canInvoke: false })];
    await open('My Operators');
    expect((await screen.findByRole('button', { name: /run once/i })).hasAttribute('disabled')).toBe(true);
    await configure();
    await fireEvent.click(screen.getByRole('checkbox', { name: /automatic runs/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    expect(await screen.findByText(/saved.*disabled/i)).toBeTruthy();
    expect(server.configuration.renovate.automaticRuns).toBe(true);
    expect(server.installations[0].enabled).toBe(false);
    expect(server.prepared).toEqual({});
  });

  it('AC7: treats a stale scheduling save as unconfirmed and does not silently enable or replay it', async () => {
    server.saveError = true;
    await open('My Operators');
    await configure();
    await fireEvent.click(await screen.findByRole('checkbox', { name: /automatic runs/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    expect(await screen.findByText(/revision.*changed|revision.*stale/i)).toBeTruthy();
    expect(server.savedRevision).toBeNull();
    expect(server.configuration.renovate.automaticRuns).toBe(false);
    expect(server.prepared).toEqual({});
  });

  it('AC8/9: uses declared input and package disclosure without injecting the configured repository or touching scheduling', async () => {
    server.preview.configuredRepository = 'acme/current';
    await review();
    expect(screen.queryByRole('textbox', { name: 'Repository' })).toBeNull();
    const note = screen.getByRole('textbox', { name: 'Run note' });
    expect(note).toHaveValue('Draft retained');
    await fireEvent.input(note, { target: { value: 'Explicit input' } });
    expect(screen.getByText('Synthetic package effect disclosure.')).toBeVisible();
    expect(screen.getByText(/off.*unchanged/i)).toBeTruthy();
    expect(server.prepared).toEqual({});
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await waitFor(() => expect(server.prepared).toEqual({ 'prepared-1': {
      installationId: 'install-1', revision: 7, invocation: { note: 'Explicit input' }, phase: 'queued' } }));
    expect(server.configuration.renovate.automaticRuns).toBe(false);
    expect(server.savedRevision).toBeNull();
    expect(document.body.textContent).not.toContain('PRIVATE_START_CAPABILITY');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Runs' })).toHaveAttribute('aria-selected', 'true'));
  });

  it.each(['private', 'catalog'])('REQ-OPERATOR-058/099: %s review shows the fresh selected target once, retaining unrelated input and omitting the optional duplicate from preparation', async origin => {
    const target = { type: 'string', title: 'Destination', maxLength: 201 };
    const definition = { controlVersion: 1, githubWriteRepositoriesPath: '/project/destination',
      configurationSchema: { type: 'object', properties: { project: { type: 'object', properties: { destination: target } } } } };
    server.installations = [installation({ origin, canManage: false, application: definition, repository: 'stale/list-value' })];
    server.preview = { ...server.preview, revision: 7, application: definition, configuredRepository: 'acme/current',
      inputSchema: { type: 'object', properties: { destination: target, note: { type: 'string', title: 'Run note' } } } };
    await review();
    expect(await screen.findByText(/acme\/current/)).toBeVisible();
    expect(screen.queryByText(/stale\/list-value/)).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Destination' })).toBeNull();
    await fireEvent.input(screen.getByRole('textbox', { name: 'Run note' }), { target: { value: 'One run' } });
    expect(server.prepared).toEqual({});
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await waitFor(() => expect(server.prepared['prepared-1']).toEqual({ installationId: 'install-1', revision: 7, invocation: { note: 'One run' }, phase: 'queued' }));
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-099: a shared preview without a revision cannot authorize a manual run', async () => {
    server.installations = [installation({ origin: 'shared' })];
    delete server.preview.revision;
    await review();
    expect(await screen.findByRole('alert')).toHaveTextContent(/installation changed/i);
    expect(screen.queryByRole('button', { name: 'Start one run' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('REQ-OPERATOR-058: stale shared repository reviews cannot prepare a run', async () => {
    server.installations = [installation({ origin: 'shared' })];
    Object.assign(server.preview, { revision: 8, configuredRepository: 'acme/updated' });
    await review();
    expect(await screen.findByRole('alert')).toHaveTextContent(/installation changed/i);
    expect(screen.queryByRole('button', { name: 'Start one run' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('REQ-OPERATOR-058: a missing preview target cannot fall back to a list value or a one-time override', async () => {
    server.preview.inputSchema = { type: 'object', properties: { repository: { type: 'string', title: 'Repository' } } };
    await review();
    expect(await screen.findByRole('alert')).toHaveTextContent(/unavailable|settings/i);
    expect(screen.queryByRole('textbox', { name: 'Repository' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start one run' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('AC8: renders repository and numeric inputs only when the package declares them and sends them unchanged', async () => {
    server.installations = [installation({ guidedMode: null, automaticRuns: null })];
    server.preview = { name: 'Synthetic Application', version: 'v2', revision: 7, application, configuredRepository: 'acme/current',
      description: 'Package-defined invocation.', guidedAssessment: false, guidedMode: null, requiresSourceHost: false,
      inputSchema: { type: 'object', required: ['repository', 'pullRequest'], properties: {
        repository: { type: 'string', title: 'Repository' },
        pullRequest: { type: 'integer', title: 'Pull request number', minimum: 1 },
      } } };
    await review();
    expect(screen.getByText('Package-defined invocation.')).toBeVisible();
    await fireEvent.input(screen.getByRole('textbox', { name: 'Repository' }), { target: { value: 'acme/other' } });
    await fireEvent.input(screen.getByRole('spinbutton', { name: 'Pull request number' }), { target: { value: '17' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await waitFor(() => expect(server.prepared['prepared-1']).toEqual({ installationId: 'install-1', revision: 7,
      invocation: { repository: 'acme/other', pullRequest: 17 }, phase: 'queued' }));
    // Whether that repository is admissible is the application's SDK contract, not a browser rewrite.
  });

  it('REQ-OPERATOR-099: empty declared input starts a shared run at the reviewed revision without a repository selector', async () => {
    const definition = { controlVersion: 1 };
    server.installations = [installation({ origin: 'shared', revision: 13, application: definition, repository: null, guidedMode: null })];
    server.preview = { ...server.preview, revision: 13, application: definition, inputSchema: { type: 'object', properties: {} } };
    await review();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(/off.*unchanged/i)).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await waitFor(() => expect(server.prepared['prepared-1']).toEqual({ installationId: 'install-1', revision: 13, invocation: {}, phase: 'queued' }));
    expect(server.mutations).toEqual([]);
    expect(server.configuration.renovate.automaticRuns).toBe(false);
  });

  it('AC8: unsupported application control requires an upgrade and offers no run', async () => {
    server.installations = [installation({ application: { controlVersion: 2 } })];
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    expect(within(card).getByText(/upgrade|compatible release/i)).toBeVisible();
    expect(within(card).queryByRole('button', { name: 'Run once' })).toBeNull();
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });

  it('AC8: a stale or denied preview removes the launcher without preparing work', async () => {
    server.previewError = true;
    await open('My Operators');
    await fireEvent.click(await screen.findByRole('button', { name: /run once/i }));
    expect(await screen.findByText(/installation.*unavailable|invocation.*unavailable/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start one run' })).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it('AC9: pending launch disables duplicate submission and navigation that would lose uncertain work', async () => {
    let resolve!: () => void;
    server.startWait = new Promise<void>(done => { resolve = done; });
    await review();
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await waitFor(() => expect(server.prepared['prepared-1']?.phase).toBe('prepared'));
    expect(screen.getByRole('button', { name: /start one run|starting/i }).hasAttribute('disabled')).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: /start one run|starting/i }));
    expect(screen.getByRole('tab', { name: 'Runs' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    resolve();
    await waitFor(() => expect(server.prepared).toEqual({ 'prepared-1': { installationId: 'install-1', revision: 7,
      invocation: {}, phase: 'queued' } }));
  });

  it('AC9: an uncertain start stays blocked until its exact prepared Activity can be inspected', async () => {
    server.startError = true; server.reconcileError = true;
    await review();
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    const inspect = await screen.findByRole('button', { name: 'Inspect prepared activity' });
    expect(screen.getByRole('button', { name: 'Start one run' }).hasAttribute('disabled')).toBe(true);
    await fireEvent.click(inspect);
    expect(await screen.findByText(/Prepared activity unavailable/)).toBeVisible();
    expect(server.prepared).toEqual({ 'prepared-1': { installationId: 'install-1', revision: 7, invocation: {}, phase: 'prepared' } });
    expect(screen.getByRole('button', { name: 'Start one run' }).hasAttribute('disabled')).toBe(true);
    server.reconcileError = false;
    await fireEvent.click(screen.getByRole('button', { name: 'Inspect prepared activity' }));
    expect(await screen.findByText(/prepared-1/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('PRIVATE_START_CAPABILITY');
  });

  it('AC9: a successful but unknown inspection cannot discard an uncertain start or authorize another launch', async () => {
    server.startError = true;
    await review();
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    await screen.findByRole('button', { name: 'Inspect prepared activity' });
    server.prepared['prepared-1'].phase = 'unknown';
    await fireEvent.click(screen.getByRole('button', { name: 'Inspect prepared activity' }));
    await screen.findByText(/outcome.*unknown/i);
    expect(screen.getByRole('tab', { name: 'Runs' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Start one run' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('link', { name: 'Manage installations' })).toBeNull();
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    server.prepared['prepared-1'].phase = 'queued';
    await fireEvent.click(screen.getByRole('button', { name: 'Inspect prepared activity' }));
    await screen.findByText(/Activity prepared-1: queued/);
    expect(server.prepared).toEqual({ 'prepared-1': { installationId: 'install-1', revision: 7, invocation: {}, phase: 'queued' } });
    expect(screen.getByRole('tab', { name: 'Runs' }).hasAttribute('disabled')).toBe(false);
  });

  it('REQ-OPERATOR-099 AC3: current preview version survives segment switching and cancellation without preparing work', async () => {
    server.preview.version = 'current-preview-v2';
    server.preview.configuredRepository = 'acme/current-preview';
    await review();
    expect(screen.getByText('current-preview-v2 · Updates')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Run note' })).toHaveValue('Draft retained');
    await fireEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    await screen.findByRole('heading', { name: 'Recent runs' });
    await fireEvent.click(screen.getByRole('tab', { name: 'My Operators' }));
    expect(screen.getByText('current-preview-v2 · Updates')).toBeVisible();
    expect(screen.getByText('Synthetic package effect disclosure.')).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('article', { name: 'Updates' });
    expect(server.prepared).toEqual({});
    expect(server.configuration.renovate.automaticRuns).toBe(false);
    expect(server.savedRevision).toBeNull();
  });

  it('REQ-OPERATOR-099 AC2: a changed revision at management read preserves configuration and never submits a scheduling save', async () => {
    server.management = { ...server.management, installations: [{ id: 'install-1', releaseId: 'release-1', revision: 8,
      policy: { capabilities: ['fetch'] }, configuration: server.configuration }] };
    const original = structuredClone(server.configuration);
    await open('My Operators');
    await configure();
    await fireEvent.click(await screen.findByRole('checkbox', { name: /automatic runs/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await screen.findByText('Installation revision changed. Refresh before saving again.');
    expect(server.configuration).toEqual(original);
    expect(server.savedRevision).toBeNull();
    expect(server.prepared).toEqual({});
  });

  it.each(['prepare', 'start', 'inspect'] as const)(
    'REQ-OPERATOR-099 AC6: pending %s retains review and prevents another launch or dismissal', async stage => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      if (stage === 'prepare') server.prepareWait = gate;
      else if (stage === 'start') server.startWait = gate;
      else { server.startError = true; server.inspectWait = gate; }
      const width = window.innerWidth;
      Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true, writable: true });
      try {
        await review();
        const trigger = screen.getByRole('button', { name: 'Operator activity' });
        let rect = { top: 28, bottom: 64, left: 1140, right: 1184,
          width: 44, height: 36, x: 1140, y: 28, toJSON: () => ({}) };
        vi.spyOn(trigger, 'getBoundingClientRect').mockImplementation(() => rect);
        await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
        if (stage === 'inspect') {
          await fireEvent.click(await screen.findByRole('button', { name: 'Inspect prepared activity' }));
        } else if (stage === 'start') {
          await waitFor(() => expect(server.prepared['prepared-1']?.phase).toBe('prepared'));
        }
        // Exercise the real owner's width-change path while the request is still gated.
        Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true, writable: true });
        fireEvent.resize(window);
        const panel = screen.getByRole('dialog', { name: 'Operator activity' });
        expect(panel).toBeVisible();
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(within(panel).getByRole('heading', { name: 'Start a manual run' })).toBeVisible();
        expect(within(panel).getByRole('textbox', { name: 'Run note' })).toHaveValue('Draft retained');
        expect(panel.style.top).toBe('72px');
        expect(panel.style.right).toBe('96px');

        rect = { top: 52, bottom: 88, left: 1276, right: 1320,
          width: 44, height: 36, x: 1276, y: 52, toJSON: () => ({}) };
        Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true });
        fireEvent.resize(window);
        expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBeVisible();
        expect(panel.style.top).toBe('96px');
        expect(panel.style.right).toBe('120px');
        expect(screen.getByRole('tab', { name: 'My Operators' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByRole('tab', { name: 'Runs' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Close operators' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Back to My Operators' })).toBeDisabled();
        const launch = screen.getByRole('button', { name: /start one run|starting/i });
        expect(launch).toBeDisabled();
        await fireEvent.click(launch);
        await fireEvent.keyDown(document, { key: 'Escape' });
        await fireEvent.mouseDown(document.body);
        await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
        expect(screen.getByRole('dialog')).toBeVisible();
        expect(screen.getByRole('heading', { name: 'Start a manual run' })).toBeVisible();
        expect(server.prepared).toEqual(stage === 'prepare' ? {} : { 'prepared-1': {
          installationId: 'install-1', revision: 7, invocation: {}, phase: 'prepared' } });
        release();
        if (stage === 'inspect') {
          await screen.findByText('Activity prepared-1: prepared. No new run was started.');
          expect(screen.getByRole('tab', { name: 'Runs' })).not.toBeDisabled();
          expect(screen.getByRole('button', { name: 'Start one run' })).toBeDisabled();
        } else {
          await waitFor(() => expect(server.prepared).toEqual({ 'prepared-1': {
            installationId: 'install-1', revision: 7, invocation: {}, phase: 'queued' } }));
        }
        expect(server.configuration.renovate.automaticRuns).toBe(false);
        expect(server.savedRevision).toBeNull();
      } finally {
        release();
        Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
      }
    },
  );

  it('AC9: failed preparation cannot borrow an earlier activity to authorize retry', async () => {
    server.prepareError = true;
    await review();
    await fireEvent.click(screen.getByRole('button', { name: 'Start one run' }));
    expect(await screen.findByText(/preparation.*not confirmed|preparation.*unavailable/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start one run' }).hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Inspect prepared activity' })).toBeNull();
    expect(server.prepared).toEqual({});
  });
});

// Task94: public interaction contracts for REQ-OPERATOR-099 AC2/5 and 209 AC2–6.
// Labels below are intentional accessible-control contracts, not markup snapshots.
const quantity = () => screen.getByRole('spinbutton', { name: /repeat interval|interval quantity/i });
const unit = () => screen.getByRole('combobox', { name: /interval unit/i });
const acknowledged = /activation (?:accepted|acknowledged)/i;
function configured(extra: Record<string, unknown> = {}) {
  server.installations = [installation({ automaticRuns: true, ...extra })];
  server.configuration.renovate.automaticRuns = true;
  activeSession.set({ ...runningSession });
}
describe('Task94 installed role help and independent controls', () => {
  it.each([
    { profile: 'dispatcher', name: 'Conductor', badge: 'D', role: 'Dispatcher' },
    { profile: 'conductor', name: 'Renovate Dispatcher', badge: 'C', role: 'Conductor' },
  ])('REQ-OPERATOR-099 AC1/2: verified $profile defeats spoofed name $name and preserves real identity', async ({ profile, name, badge, role }) => {
    server.installations = [installation({ profile, name, guidedMode: profile === 'conductor' ? null : 'repository',
      application: profile === 'conductor' ? null : application, automaticRuns: profile === 'conductor' ? null : false })];
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    expect(within(card).getByRole('heading', { name })).toBeVisible();
    expect(within(card).getByText('v0.1.27')).toBeVisible();
    expect(within(card).getByText('acme/updates')).toBeVisible();
    expect(within(card).getByText(/enabled/i)).toBeVisible();
    const help = within(card).getByRole('button', { name: new RegExp(`about ${role}`, 'i') });
    expect(help.textContent).toContain(badge);
    expect(help).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(help);
    expect(help).toHaveAttribute('aria-expanded', 'true');
    const id = help.getAttribute('aria-controls');
    expect(id).toBeTruthy();
    const explanation = document.getElementById(id!)!;
    expect(explanation).toBeVisible();
    if (profile === 'dispatcher') {
      expect(explanation.textContent).toMatch(/container/i);
      expect(explanation.textContent).not.toMatch(/Renovate|merge|assessment|pull request/i);
      expect(explanation.textContent).toMatch(/policy|permission/i);
    } else {
      expect(explanation.textContent).toMatch(/session|container/i);
      expect(explanation.textContent).not.toMatch(/pull request|review/i);
      expect(explanation.textContent).toMatch(/coordinat/i);
      expect(screen.queryByRole('button', { name: /conductor run|start review coordination/i })).toBeNull();
      expect(within(card).queryByRole('button', { name: 'Run once' })).toBeNull();
      expect(within(card).getByText('Install a compatible release before starting.')).toBeVisible();
    }
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });

  it.each(['dispatcher', 'conductor'])('application metadata permits the same input form for %s independently of the role control', async profile => {
    server.installations = [installation({ profile, guidedMode: null })];
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    expect(within(card).getByRole('button', { name: `About ${profile === 'dispatcher' ? 'Dispatcher' : 'Conductor'}` })).toBeEnabled();
    await fireEvent.click(within(card).getByRole('button', { name: 'Run once' }));
    expect(await screen.findByRole('textbox', { name: 'Run note' })).toHaveValue('Draft retained');
    expect(server.prepared).toEqual({});
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-099 AC2/5: help closes on Escape before the dropdown, returns focus, and closes on outside tap without work', async () => {
    await open('My Operators');
    const help = await screen.findByRole('button', { name: /about dispatcher/i });
    help.focus();
    await fireEvent.click(help);
    const id = help.getAttribute('aria-controls')!;
    await fireEvent.keyDown(help, { key: 'Escape', bubbles: true });
    expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBeVisible();
    expect(help).toHaveAttribute('aria-expanded', 'false');
    const dismissed = document.getElementById(id);
    if (dismissed) expect(dismissed).not.toBeVisible();
    expect(document.activeElement).toBe(help);
    await fireEvent.click(help);
    // Outside the disclosure, but inside the dropdown: do not dismiss the workspace.
    await fireEvent.click(screen.getByRole('heading', { name: 'My Operators' }));
    expect(help).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('dialog', { name: 'Operator activity' })).toBeVisible();
    expect(server.mutations).toEqual([]);
    expect(server.prepared).toEqual({});
    await fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('REQ-OPERATOR-099 AC2: role help stays explicit across elapsed time and focus changes, with unique per-installation association', async () => {
    server.installations.push(installation({ id: 'second', installationName: 'Second' }));
    await open('My Operators');
    const first = within(await screen.findByRole('article', { name: 'Updates' })).getByRole('button', { name: /about dispatcher/i });
    const second = within(screen.getByRole('article', { name: 'Second' })).getByRole('button', { name: /about dispatcher/i });
    await fireEvent.click(first);
    const firstId = first.getAttribute('aria-controls');
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('focus'));
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(firstId!)).toBeVisible();
    await fireEvent.click(second);
    expect(second.getAttribute('aria-controls')).not.toBe(firstId);
    expect(document.getElementById(second.getAttribute('aria-controls')!)).toBeVisible();
    expect(server.mutations).toEqual([]);
    expect(server.prepared).toEqual({});
  });

  it('REQ-OPERATOR-099 AC5: Configure is collapsed and independent of Run once; opening either disclosure starts no work', async () => {
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    const config = within(card).getByRole('button', { name: /^configure(?: automatic runs)?$/i });
    expect(config).toHaveAttribute('aria-expanded', 'false');
    expect(within(card).queryByRole('checkbox', { name: /automatic runs/i })).toBeNull();
    expect(within(card).getByText(/run once/i)).toBeVisible();
    expect(within(card).getByRole('button', { name: /run once/i })).toBeEnabled();
    await configure();
    expect(config).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(config.getAttribute('aria-controls')!)).toBeVisible();
    await fireEvent.click(config);
    expect(config).toHaveAttribute('aria-expanded', 'false');
    expect(server.mutations).toEqual([]);
    expect(server.prepared).toEqual({});
  });
});

describe('Task94 exact human-unit scheduling', () => {
  it.each([
    [3600, '1', 'hours'], [5400, '90', 'minutes'], [3661, '3661', 'seconds'],
  ] as Array<[number, string, string]>)('REQ-OPERATOR-209 AC2: %i saved seconds round-trip as %s %s without rounding or implicit Save', async (seconds, amount, units) => {
    server.installations = [installation({ automaticRuns: true, repetitionIntervalSeconds: seconds })];
    server.configuration.renovate.automaticRuns = true;
    server.configuration.renovate.repetitionIntervalSeconds = seconds;
    await open('My Operators');
    await configure();
    expect(quantity()).toHaveValue(Number(amount));
    expect(unit()).toHaveValue(units);
    // Toggle only: untouched nondivisible seconds must survive the human-unit form.
    await fireEvent.click(screen.getByRole('checkbox', { name: /automatic runs/i }));
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await waitFor(() => expect(server.savedRevision).toBe(7));
    expect(server.configuration.renovate.repetitionIntervalSeconds).toBe(seconds);
    expect(server.installations[0].enabled).toBe(false);
    expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
    expect(await screen.findByRole('link', { name: 'Manage installations' })).toHaveAttribute('href', '/operators');
  });

  it('REQ-OPERATOR-209 AC2/3: explicit quantity and unit Save preserves policy and unrelated configuration and disables', async () => {
    await open('My Operators');
    await configure();
    await fireEvent.click(screen.getByRole('checkbox', { name: /automatic runs/i }));
    await fireEvent.input(quantity(), { target: { value: '2' } });
    await fireEvent.change(unit(), { target: { value: 'hours' } });
    expect(server.configuration.renovate.repetitionIntervalSeconds).toBe(3600);
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await screen.findByText(/saved.*disabled/i);
    expect(server.configuration).toEqual({ renovate: { repository: 'acme/updates', automaticRuns: true,
      repetitionIntervalSeconds: 7200 }, retained: 'unchanged' });
    expect(server.savedPolicy).toEqual({ capabilities: ['fetch', 'inference'], resourceProfileId: null });
    expect(server.installations[0].enabled).toBe(false);
    expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
    expect(server.prepared).toEqual({});
    expect(screen.queryByText(acknowledged)).toBeNull();
  });

  it.each(['', '0', '-1', '0.1', '9007199254740992'])('REQ-OPERATOR-209 AC2: invalid seconds quantity %j explains validation and cannot Save or Activate', async value => {
    configured();
    await open('My Operators');
    await configure();
    await fireEvent.change(unit(), { target: { value: 'seconds' } });
    await fireEvent.input(quantity(), { target: { value } });
    expect(screen.getByText(/positive.*(?:whole|integer)|(?:whole|integer).*second|valid.*interval/i)).toBeVisible();
    const save = screen.queryByRole('button', { name: 'Save run settings' });
    if (save) fireEvent.submit(save.closest('form')!);
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-209 AC2: Save conflict retains server policy and seconds with no Enable, Activate or replay on focus', async () => {
    configured(); server.saveError = true;
    const original = structuredClone(server.configuration);
    await open('My Operators');
    await configure();
    await fireEvent.input(quantity(), { target: { value: '2' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await screen.findByText(/revision.*changed|revision.*stale/i);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    expect(server.configuration).toEqual(original);
    expect(server.savedPolicy).toBeNull();
    expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
    expect(screen.queryByText(acknowledged)).toBeNull();
  });
});

describe('Task101 compact Installed controls', () => {
  it('REQ-OPERATOR-099 AC2/5 /209 AC4: installed cards expose configuration and manual invocation, never availability or workspace plumbing', async () => {
    configured(); activeSession.set(undefined); server.hosts = [];
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    expect(within(card).getByRole('button', { name: 'Configure' })).toBeEnabled();
    expect(within(card).getByRole('button', { name: 'Run once' })).toBeEnabled();
    expect(within(card).queryByRole('button', { name: /activate|deactivate|start automatic|enable installation|refresh/i })).toBeNull();
    expect(within(card).queryByRole('combobox', { name: 'Running workspace' })).toBeNull();
    expect(within(card).queryByText(/unverified|selected running workspace/i)).toBeNull();
    await configure();
    expect(quantity()).toHaveValue(1); expect(unit()).toHaveValue('hours');
    await fireEvent.input(quantity(), { target: { value: '2' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await screen.findByText(/saved.*disabled/i);
    expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
  });
});

describe('Task101 Installed automatic-off parity', () => {
  it('REQ-OPERATOR-209 AC2: automatic off hides interval and default help while Configure remains initially collapsed', async () => {
    await open('My Operators');
    const card = await screen.findByRole('article', { name: 'Updates' });
    expect(within(card).getByRole('button', { name: 'Configure' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(card).queryByRole('checkbox', { name: 'Automatic runs' })).toBeNull();
    await configure();
    expect(screen.getByRole('checkbox', { name: 'Automatic runs' })).not.toBeChecked();
    expect(screen.queryByRole('spinbutton', { name: 'Repeat interval' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Interval unit' })).toBeNull();
    expect(screen.queryByText(/Default: 1 hour/)).toBeNull();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
    expect(quantity()).toHaveValue(1); expect(unit()).toHaveValue('hours');
    expect(screen.getByText(/Default: 1 hour/)).toBeVisible();
    expect(server.mutations).toEqual([]);
  });

  it('REQ-OPERATOR-209 AC2/3: off and on retain valid draft seconds and only explicit Save writes manual-only settings', async () => {
    configured(); await open('My Operators'); await configure();
    await fireEvent.change(unit(), { target: { value: 'seconds' } });
    await fireEvent.input(quantity(), { target: { value: '3661' } });
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
    expect(screen.queryByRole('spinbutton', { name: 'Repeat interval' })).toBeNull();
    expect(screen.queryByText(/Default: 1 hour/)).toBeNull();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
    expect(quantity()).toHaveValue(3661); expect(unit()).toHaveValue('seconds');
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
    expect(server.mutations).toEqual([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
    await waitFor(() => expect(server.configuration.renovate).toEqual({
      repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: 3661,
    }));
    expect(server.installations[0].enabled).toBe(false);
    expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
  });

  it.each([[900, 900, 15, 'minutes'], [86400, 86400, 24, 'hours']] as const)(
    'REQ-OPERATOR-209 AC2/3: invalid draft switched off recovers saved %i as %i seconds without enabling or starting', async (saved, recovered, amount, units) => {
      configured({ repetitionIntervalSeconds: saved }); server.configuration.renovate.repetitionIntervalSeconds = saved;
      await open('My Operators'); await configure();
      await fireEvent.input(quantity(), { target: { value: '' } });
      expect(screen.getByRole('spinbutton', { name: 'Repeat interval' })).toHaveAttribute('aria-invalid', 'true');
      await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
      expect(screen.queryByRole('spinbutton', { name: 'Repeat interval' })).toBeNull();
      expect(screen.queryByText(/Default: 1 hour/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Save run settings' })).toBeEnabled();
      await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
      expect(quantity()).toHaveValue(amount); expect(unit()).toHaveValue(units);
      await fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic runs' }));
      expect(server.mutations).toEqual([]);
      await fireEvent.click(screen.getByRole('button', { name: 'Save run settings' }));
      await waitFor(() => expect(server.configuration.renovate).toEqual({
        repository: 'acme/updates', automaticRuns: false, repetitionIntervalSeconds: recovered,
      }));
      expect(server.installations[0].enabled).toBe(false);
      expect(server.mutations.map(value => value.kind)).toEqual(['configure']);
    });
});
