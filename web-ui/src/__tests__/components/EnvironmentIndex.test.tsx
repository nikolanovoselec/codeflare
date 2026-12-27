import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { createRouter } from '@solidjs/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationRequestError, type ConfigurationPreview } from '../../api/client';
import { ApiError } from '../../api/fetch-helper';
import type { FallbackRouting, PiReasoningLevel, ProfileRevisionRef, ReasoningConfiguration, ReasoningDiscoveryResult, ReasoningRouteVerification } from '../../types';

const RequestError = vi.hoisted(() => class ConfigurationRequestError extends Error {
  constructor(public status: number, public body: Record<string, unknown>) {
    super(typeof body.error === 'string' ? body.error : 'Environment request failed');
  }
});
const api = vi.hoisted(() => ({ configuration: vi.fn(), catalog: vi.fn(), preview: vi.fn(), start: vi.fn(), run: vi.fn(), inventory: vi.fn(), discover: vi.fn() }));
vi.mock('../../api/client', async original => ({
  ...await original<typeof import('../../api/client')>(),
  getAdminConfiguration: (...args: unknown[]) => api.configuration(...args),
  getReasoningCatalog: (...args: unknown[]) => api.catalog(...args),
  previewConfiguration: (...args: unknown[]) => api.preview(...args),
  startConfigurationRun: (...args: unknown[]) => api.start(...args),
  getConfigurationRun: (...args: unknown[]) => api.run(...args),
  getReasoningRouteInventory: (...args: unknown[]) => api.inventory(...args),
  discoverReasoningCompatibility: (...args: unknown[]) => api.discover(...args),
  ConfigurationRequestError: RequestError,
}));

import AdministrationLayout from '../../components/admin/AdministrationLayout';
import EnvironmentIndex, { EnvironmentAreaDetail } from '../../components/admin/EnvironmentIndex';
import { getBuiltInProfile, getBuiltInProfileRef, normalizeCustomProfile } from '../../../../src/lib/reasoning-profiles';

const ref = { id: 'workers-ai-glm-thinking', revision: 1, hash: 'a'.repeat(64) };
const levels: PiReasoningLevel[] = ['off', 'medium', 'high'];
const key = (profile: ProfileRevisionRef) => `${profile.id}\u001f${profile.revision}\u001f${profile.hash}`;
const proof = (route = 'development', profileRef: ProfileRevisionRef = ref, supportedLevels = levels): ReasoningRouteVerification => ({
  schemaVersion: 1, profileRef, routeVersion: `${route}-v1`, inventoryDigest: `${route}-digest`,
  connectionFingerprint: 'saved-connection-digest', canaryVersion: 'canary', supportedLevels,
  scope: 'single-model', checkedAt: '2026-09-06T12:00:00Z',
});
const inventory = (route: string, verification?: ReasoningRouteVerification) => ({
  route, routeVersion: `${route}-v1`, inventoryDigest: `${route}-digest`,
  legs: [{ nodeId: `${route}-model`, provider: 'workers-ai', declaredModel: `@cf/${route}` }],
  ...(verification && { verification }),
});
const verified = (verification = proof(), checkId = 'development-check'): ReasoningDiscoveryResult => ({
  classification: 'Verified', assignable: true, compatibleLevels: verification.supportedLevels,
  diagnostics: [], checkId, verification,
});
const profileDraft = {
  schemaVersion: 1, enabled: true, ingressContract: 'ai-gateway-chat-completions',
  supportedLevels: ['off', 'medium'], removePaths: ['reasoning_effort'],
  levels: { off: [{ path: 'reasoning_effort', value: null }], medium: [{ path: 'reasoning_effort', value: 'medium' }] },
  aliases: {}, offSemantics: { status: 'explicit-value', path: 'reasoning_effort', value: null },
  recognizedResponseFields: {}, classification: 'Compatible, unverified',
  toolCompatibility: { status: 'unverified', levels: [] }, validatedTransports: [], limitations: [], evidence: [],
};
const mapped = (): ReasoningDiscoveryResult => ({
  route: 'development', classification: 'Verified', assignable: true, outcome: 'custom-profile', profileDraft,
});
const customRef = (profile: ProfileRevisionRef): ProfileRevisionRef => ({ id: profile.id, revision: profile.revision, hash: profile.hash });
const group = { accessGroup: 'developers', routes: ['development'], defaultRoute: 'development', reasoning: 'medium' };
const aiRouting = () => ({
  gatewayUrl: 'https://gateway.ai.cloudflare.com/v1/account/gateway', tokenState: 'administration',
  dynamicRoutes: ['development'], defaultRoute: { route: 'development', reasoning: 'medium' },
  routeContextWindows: { development: 262144 }, availableAccessGroups: ['developers', 'archivists', 'support'],
  reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], fallbackRouting: { enabled: false },
    routeAssignments: { development: { activeProfile: ref, verification: proof() } },
  } as ReasoningConfiguration,
  groupRouting: [group],
});
const configuration = (routing: unknown = aiRouting(), revision = 7) => ({
  mode: 'enterprise', revision, applicableSections: ['aiRouting'], sections: { aiRouting: routing, domain: {} }, activeRunId: null, latest: {},
});
const catalog = () => ({
  schemaVersion: 1, profiles: [{ ...ref, name: 'GLM thinking', enabled: true, supportedLevels: levels }],
  notices: [], usage: [], routes: ['development'], routeCatalogStatus: 'ready',
  connection: { status: 'ready', message: 'Routes can be read.' },
});
const warning = { code: 'reasoning_observed_path', message: 'Development passed on the observed path. Other backends remain untested.' };
interface SubmittedRouting {
  gatewayUrl: string;
  replacementToken: string;
  dynamicRoutes: string[];
  defaultRoute: { route: string; reasoning: string };
  routeContextWindows: Record<string, number>;
  reasoningConfiguration: ReasoningConfiguration;
  groupRouting: typeof group[];
  fallbackRouting: FallbackRouting;
  routeChecks: Record<string, string | null>;
}
const preview = (section: ConfigurationPreview['section'], baseRevision: number, values: SubmittedRouting): ConfigurationPreview => ({
  section, baseRevision, currentRevision: baseRevision,
  changes: [{ field: 'reasoningConfiguration', after: values.reasoningConfiguration },
    { field: 'routeContextWindows', after: values.routeContextWindows }],
  tasks: [{ id: 'configure_model_routing', dependsOn: [] }], warnings: [], exclusions: [],
});
const stream = () => new Response(`${JSON.stringify({ type: 'snapshot', run: { runId: 'saved-routing', section: 'aiRouting', state: 'succeeded', tasks: [], resultingRevision: 8 } })}\n`);
const Router = createRouter({
  scrollRestoration: false,
  routes: [{
    path: '/admin', component: AdministrationLayout,
    children: [
      { path: '/environment', component: EnvironmentIndex },
      { path: '/environment/:section', component: EnvironmentAreaDetail },
    ],
  }],
});

const mount = () => render(() => <Router />);
async function section(name: string) {
  const navigation = await screen.findByRole('navigation', { name: 'AI Gateway configuration sections' });
  await fireEvent.click(within(navigation).getByRole('button', { name }));
}
async function openRoute(name: string) {
  await section('Dynamic routes');
  const button = await screen.findByRole('button', { name: `Configure ${name}` });
  if (button.getAttribute('aria-expanded') === 'false') await fireEvent.click(button);
}
async function verifyRoute(name = 'development') {
  await openRoute(name);
  const button = screen.getByRole('button', { name: `Verify Profile for ${name}` });
  await waitFor(() => expect(button).toBeEnabled());
  await fireEvent.click(button);
  const result = within(within(screen.getByRole('article', { name: `${name} route` })).getByRole('region', { name: 'Check result' }));
  expect(await result.findByText('Check passed · live-verified')).toBeVisible();
  expect(result.getByText('Review changes')).toBeVisible();
  expect(result.getByText('Confirm Save')).toBeVisible();
}
const draft = (container: HTMLElement): ReasoningConfiguration => JSON.parse((container.querySelector('input[name="reasoningConfiguration"]') as HTMLInputElement).value);
const submitted = (): SubmittedRouting => api.preview.mock.calls[api.preview.mock.calls.length - 1]![2];
const saved = (): SubmittedRouting => api.start.mock.calls[api.start.mock.calls.length - 1]![2];
// Server GET returns durable configuration, not credential drafts or transient check receipts.
function persisted(values: SubmittedRouting) {
  const { replacementToken: _token, routeChecks: _checks, ...routing } = values;
  return { ...routing, tokenState: 'administration', availableAccessGroups: aiRouting().availableAccessGroups };
}
async function review() {
  const save = screen.getByRole('button', { name: 'Review changes' });
  await waitFor(() => expect(save).toBeEnabled());
  await fireEvent.click(save);
  expect(await screen.findByRole('heading', { name: 'Confirm Save' })).toBeVisible();
}
async function confirm() {
  await fireEvent.click(screen.getByRole('button', { name: 'Confirm Save' }));
  expect(await screen.findByRole('heading', { name: 'Execution succeeded' })).toBeVisible();
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  window.history.replaceState({}, '', '/admin/environment/aiRouting');
  api.configuration.mockResolvedValue(configuration());
  api.catalog.mockResolvedValue(catalog());
  api.preview.mockImplementation(async (section, baseRevision, values) => preview(section, baseRevision, values));
  api.inventory.mockImplementation(async (route: string) => inventory(route, route === 'development' ? proof() : undefined));
  api.start.mockImplementation(async () => stream());
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe('REQ-SETUP-017/018/024 and REQ-AGENT-064: Integrations configuration', () => {
  const integrations = (mode = 'enterprise', activeRunId: string | null = null) => ({
    mode, revision: 7, applicableSections: ['cloudflareConnection', ...(mode === 'enterprise' ? ['browserRendering'] : [])], activeRunId, latest: {},
    sections: {
      cloudflareConnection: { clientId: 'saved-client', clientSecretState: 'administration' },
      ...(mode === 'enterprise' && { browserRendering: { configured: true, accountId: 'browser-account', tokenState: 'administration' } }),
    },
  });
  const cloudflarePreview = (willReplace = false): ConfigurationPreview => ({
    section: 'cloudflareConnection', baseRevision: 7, currentRevision: 7,
    changes: [
      { field: 'clientId', before: 'saved-client', after: 'next-client' },
      { field: 'replacementSecret', secret: { willReplace } },
    ],
    tasks: [{ id: 'configure_cloudflare_connection', dependsOn: [] }], warnings: [], exclusions: [],
  });

  it.each(['default', 'onboarding', 'saas', 'enterprise'])('opens Integrations in %s using the existing section and preserves blank secrets', async mode => {
    window.history.replaceState({}, '', '/admin/environment');
    api.configuration.mockResolvedValue(integrations(mode));
    api.preview.mockResolvedValue(cloudflarePreview());
    api.start.mockResolvedValue(new Response(`${JSON.stringify({ type: 'snapshot', run: {
      runId: 'saved-integrations', section: 'cloudflareConnection', state: 'succeeded', tasks: [], resultingRevision: 8,
    } })}\n`));
    mount();
    const link = await screen.findByRole('link', { name: /Integrations/ });
    expect(link).toHaveAttribute('href', '/admin/environment/cloudflareConnection');
    if (mode === 'enterprise') {
      expect(screen.getByRole('link', { name: /Browser Run/ })).toHaveAttribute('href', '/admin/environment/browserRendering');
    } else {
      expect(screen.queryByRole('link', { name: /Browser Run/ })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: /Cloudflare connection/ })).not.toBeInTheDocument();
    await fireEvent.click(link);
    expect(await screen.findByRole('heading', { name: 'Integrations' })).toBeVisible();
    expect(screen.getByLabelText('Cloudflare OAuth client ID')).toHaveValue('saved-client');
    expect(screen.getByLabelText('Replacement client secret')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Replacement client secret')).toHaveValue('');
    await fireEvent.input(screen.getByLabelText('Cloudflare OAuth client ID'), { target: { value: 'next-client' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText('Preserve saved secret')).toBeVisible();
    expect(screen.getByText('Update Cloudflare connection')).toBeVisible();
    expect(api.preview).toHaveBeenCalledWith('cloudflareConnection', 7, { clientId: 'next-client', replacementSecret: '', customScopes: null, allowedAccountIds: null });
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(await screen.findByRole('heading', { name: 'Execution succeeded' })).toBeVisible();
    expect(api.start).toHaveBeenCalledWith('cloudflareConnection', 7, { clientId: 'next-client', replacementSecret: '', customScopes: null, allowedAccountIds: null }, []);
    expect(screen.getByText('Integrations updated. Revision 8 is active.')).toBeVisible();
  });

  it('masks a replacement secret in review and sends only the reviewed values after warning confirmation', async () => {
    window.history.replaceState({}, '', '/admin/environment/cloudflareConnection');
    api.configuration.mockResolvedValue(integrations());
    api.preview.mockResolvedValue({ ...cloudflarePreview(true), warnings: [warning] });
    api.start.mockRejectedValueOnce(new ConfigurationRequestError(409, { error: 'Configuration revision changed' }));
    mount();
    const secret = await screen.findByLabelText('Replacement client secret');
    await fireEvent.input(secret, { target: { value: 'replacement-test-secret' } });
    await fireEvent.input(screen.getByLabelText('Cloudflare OAuth client ID'), { target: { value: 'next-client' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText('Replace saved secret')).toBeVisible();
    expect(screen.queryByText('replacement-test-secret')).not.toBeInTheDocument();
    const apply = screen.getByRole('button', { name: 'Apply change' });
    expect(apply).toBeDisabled();
    await fireEvent.click(apply);
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('checkbox', { name: /Confirm warning/ }));
    await fireEvent.click(apply);
    expect(api.start).toHaveBeenCalledWith('cloudflareConnection', 7,
      { clientId: 'next-client', replacementSecret: 'replacement-test-secret', customScopes: null, allowedAccountIds: null }, [warning.code]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Reload current settings before applying again.');
    expect(screen.queryByRole('heading', { name: 'Execution succeeded' })).not.toBeInTheDocument();
  });

  it('blocks review while another configuration run owns the admission fence', async () => {
    window.history.replaceState({}, '', '/admin/environment/cloudflareConnection');
    api.configuration.mockResolvedValue(integrations('enterprise', 'busy-run'));
    mount();
    expect(await screen.findByRole('heading', { name: 'Integrations' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Settings change active' })).toBeVisible();
    const review = screen.getByRole('button', { name: 'Review changes' });
    expect(review).toBeDisabled();
    await fireEvent.submit(review.closest('form')!);
    expect(api.preview).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });

  it('keeps pending review and apply busy without admitting another mutation', async () => {
    window.history.replaceState({}, '', '/admin/environment/cloudflareConnection');
    api.configuration.mockResolvedValue(integrations());
    let finishReview!: (value: ConfigurationPreview) => void;
    api.preview.mockReturnValueOnce(new Promise(resolve => { finishReview = resolve; }));
    let rejectApply!: (reason: Error) => void;
    api.start.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectApply = reject; }));
    mount();
    const review = await screen.findByRole('button', { name: 'Review changes' });
    await fireEvent.click(review);
    expect(screen.getByRole('button', { name: 'Reviewing…' })).toBeDisabled();
    await fireEvent.submit(review.closest('form')!);
    expect(api.start).not.toHaveBeenCalled();
    finishReview(cloudflarePreview());
    const apply = await screen.findByRole('button', { name: 'Apply change' });
    await fireEvent.click(apply);
    expect(screen.getByRole('button', { name: 'Applying…' })).toBeDisabled();
    rejectApply(new Error('Configuration unavailable'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Configuration unavailable');
    expect(screen.getByRole('button', { name: 'Apply change' })).toBeEnabled();
    expect(screen.queryByRole('heading', { name: 'Execution succeeded' })).not.toBeInTheDocument();
  });
});

describe('REQ-ENTERPRISE-031 explicit routing activation', () => {
  describe.each(['default', 'onboarding', 'saas', 'enterprise'] as const)('REQ-SETUP-019/028: %s loaded sync editor', mode => {
    it.each(['include', 'exclude'] as const)('REQ-SETUP-018: reviews human-readable sync policy %s before explicit Apply change', async syncPolicyMode => {
      // Exercise both catalog navigation and direct detail loading in the incumbent Router.
      window.history.replaceState({}, '', syncPolicyMode === 'include' ? '/admin/environment' : '/admin/environment/dataGovernance');
      const projection = (policy: string, revision: number) => ({ mode, revision, applicableSections: ['dataGovernance'],
        sections: { dataGovernance: {
          ...(mode === 'enterprise' && { governedMode: false, viewOnlyStorage: false }), syncPolicyMode: policy,
        } }, activeRunId: null, latest: {} });
      api.configuration.mockResolvedValue(projection(syncPolicyMode === 'include' ? 'exclude' : 'include', 7));
      api.preview.mockImplementation(async (section, baseRevision, values) => ({ section, baseRevision,
        currentRevision: baseRevision, changes: [{ field: 'syncPolicyMode', after: values.syncPolicyMode }],
        tasks: [{ id: 'configure_sync_policy', dependsOn: [] }], warnings: [], exclusions: [] }));
      api.start.mockImplementation(async () => new Response(`${JSON.stringify({ type: 'snapshot', run: {
        runId: 'saved-policy', section: 'dataGovernance', state: 'succeeded', tasks: [], resultingRevision: 8,
      } })}\n`));
      const view = mount();
      if (syncPolicyMode === 'include') {
        const link = await screen.findByRole('link', { name: /Data governance/ });
        expect(link).toHaveAttribute('href', '/admin/environment/dataGovernance');
        expect(link).toHaveTextContent('save unless excluded');
        await fireEvent.click(link);
      }
      const toggle = await screen.findByRole('checkbox', { name: 'Save only approved locations' });
      expect(toggle).toHaveProperty('checked', syncPolicyMode !== 'include');
      if (mode !== 'enterprise') {
        expect(screen.queryByRole('checkbox', { name: 'Disable customer-key encryption (SSE-C)' })).toBeNull();
        expect(screen.queryByRole('checkbox', { name: 'Disable storage downloads' })).toBeNull();
        expect(screen.getByText('Operation').parentElement).not.toHaveTextContent(/encryption|download/i);
      }
      await fireEvent.click(toggle);
      const values = { ...(mode === 'enterprise' && { governedMode: false, viewOnlyStorage: false }), syncPolicyMode };
      await fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
      expect(await screen.findByText(syncPolicyMode === 'include'
        ? 'Include: save only approved locations' : 'Exclude (default): save unless excluded', { selector: 'dd' })).toBeVisible();
      expect(screen.getByText('Nothing is saved until Apply change. Only the tasks listed below will run.')).toBeVisible();
      expect(screen.getByText('Update saved-file locations')).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Execution succeeded' })).not.toBeInTheDocument();
      expect(api.preview).toHaveBeenCalledWith('dataGovernance', 7, values);
      expect(api.start).not.toHaveBeenCalled();
      await fireEvent.click(screen.getByRole('button', { name: 'Apply change' }));
      expect(await screen.findByRole('heading', { name: 'Execution succeeded' })).toBeVisible();
      expect(api.start).toHaveBeenCalledWith('dataGovernance', 7, values, []);
      view.unmount();
      api.configuration.mockResolvedValue(projection(syncPolicyMode, 8));
      window.history.replaceState({}, '', '/admin/environment/dataGovernance');
      mount();
      expect(await screen.findByRole('checkbox', { name: 'Save only approved locations' }))
        .toHaveProperty('checked', syncPolicyMode === 'include');
    });
  });

  it('REQ-SETUP-019/028: loading and failed authoritative sync reads never show an Exclude-default editor', async () => {
    window.history.replaceState({}, '', '/admin/environment/dataGovernance');
    let rejectRead!: (reason: Error) => void;
    api.configuration.mockReturnValue(new Promise((_resolve, reject) => { rejectRead = reject; }));
    mount();
    expect(await screen.findByText('Loading Administration…')).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Save only approved locations' })).toBeNull();
    rejectRead(new Error('read unavailable'));
    expect(await screen.findByRole('heading', { name: 'Administration unavailable' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: 'Save only approved locations' })).toBeNull();
    expect(api.preview).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });

  it('REQ-SETUP-019/018: an active configuration run blocks sync review through the actual loaded route', async () => {
    window.history.replaceState({}, '', '/admin/environment/dataGovernance');
    api.configuration.mockResolvedValue({ mode: 'default', revision: 7, applicableSections: ['dataGovernance'],
      sections: { dataGovernance: { syncPolicyMode: 'include' } }, activeRunId: 'busy-run', latest: {} });
    mount();
    expect(await screen.findByRole('heading', { name: 'Settings change active' })).toBeVisible();
    const reviewButton = screen.getByRole('button', { name: 'Review changes' });
    expect(reviewButton).toBeDisabled();
    await fireEvent.submit(reviewButton.closest('form')!);
    expect(api.preview).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Save only approved locations' })).toBeChecked();
  });

  it('REQ-ENTERPRISE-093 AC1/AC2: saved connection failures show safe recovery guidance and preserve the connection for retry', async () => {
    const recovery = 'Saved routing reconciliation failed. Reload Environment settings before retrying.';
    api.catalog.mockRejectedValueOnce(new ApiError(recovery, 503, 'Service Unavailable'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(recovery);
    await section('Connection');
    expect(screen.getByLabelText('AI Gateway URL')).toHaveValue(aiRouting().gatewayUrl);
    expect(screen.getByLabelText('Replacement API token')).toHaveValue('');
    await fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(await screen.findByText('Connected · 1 routes readable')).toBeVisible();
    expect(screen.getByLabelText('AI Gateway URL')).toHaveValue(aiRouting().gatewayUrl);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('REQ-ENTERPRISE-093 AC3: unexpected connection exceptions retain a safe fallback without exposing raw error details', async () => {
    api.catalog.mockRejectedValueOnce(new Error('private-provider-detail'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('The connection could not be checked. Try again.');
    expect(screen.queryByText(/private-provider-detail/)).not.toBeInTheDocument();
  });

  it('REQ-ENTERPRISE-044: automatic inventory cleanup advances the review revision without saving unrelated edits', async () => {
    const live = aiRouting();
    api.configuration.mockResolvedValueOnce(configuration({ ...live,
      dynamicRoutes: ['development', 'obsolete-route'],
      reasoningConfiguration: { ...live.reasoningConfiguration,
        routeAssignments: { ...live.reasoningConfiguration.routeAssignments, 'obsolete-route': { activeProfile: ref } } },
    }, 7)).mockResolvedValue(configuration(live, 8));
    api.catalog.mockResolvedValueOnce({ ...catalog(), reconciliation: {
      status: 'applied', removedDynamicRoutes: ['obsolete-route'], removedNativeTargetIds: [], revision: 8,
    } });
    mount();
    await screen.findByText('Connected · 1 routes readable');
    await openRoute('development');
    expect(screen.queryByRole('button', { name: 'Configure obsolete-route' })).toBeNull();
    const contextWindow = screen.getByLabelText('development context window');
    await fireEvent.input(contextWindow, { target: { value: '196608' } });
    await review();
    expect(api.preview).toHaveBeenLastCalledWith('aiRouting', 8, expect.objectContaining({
      routeContextWindows: { development: 196608 },
    }));
    expect(submitted().reasoningConfiguration.routeAssignments).not.toHaveProperty('obsolete-route');
    expect(api.start).not.toHaveBeenCalled();
    expect(api.discover).not.toHaveBeenCalled();
  });

  it.each([false, true])('REQ-ENTERPRISE-044: eight routes with only Bedrock verified remain untouched after inventory failures (other assignments: %s)', async (assigned) => {
    const routes = ['bedrock_opus', 'development', 'general_usage', 'documentation', 'code_review', 'codeflare_mesh', 'codeflare-mesh-research', 'freestyler'];
    const bedrock = getBuiltInProfile('dynamic-bedrock-anthropic-provider-default')!;
    const bedrockRef = getBuiltInProfileRef('dynamic-bedrock-anthropic-provider-default');
    const verification = { ...proof('bedrock_opus', bedrockRef, []), method: 'administrator' as const };
    const routeAssignments = Object.fromEntries(routes.filter((route) => assigned || route === 'bedrock_opus').map((route) => [route, {
      activeProfile: route === 'bedrock_opus' ? bedrockRef : ref,
      ...(route === 'bedrock_opus' && { verification }),
    }]));
    api.configuration.mockResolvedValueOnce(configuration({ ...aiRouting(), dynamicRoutes: [], groupRouting: {},
      defaultRoute: { route: '', reasoning: 'off' }, fallbackRouting: { enabled: false },
      routeContextWindows: Object.fromEntries(routes.map((route) => [route, route === 'bedrock_opus' ? 5000000 : 256000])),
      reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments, fallbackRouting: { enabled: false } },
    }));
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [...catalog().profiles, bedrock], routes });
    api.inventory.mockImplementation(async (route: string) => {
      if (route !== 'bedrock_opus') throw new Error('Inventory unavailable');
      return inventory(route, verification);
    });
    const view = mount();
    const action = await screen.findByRole('button', { name: 'Review changes' });
    expect(action).toBeDisabled();
    await waitFor(() => expect(api.inventory).toHaveBeenCalledTimes(8));
    await openRoute('bedrock_opus');
    expect(action).toBeDisabled();
    expect(draft(view.container).routeAssignments).toEqual(routeAssignments);
    await fireEvent.submit(action.closest('form')!);
    expect(api.preview).not.toHaveBeenCalled();
    expect(api.discover).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-081: shows each non-empty authoritative validation reason once when Review is rejected', async () => {
    const routeReason = 'Route development requires a successful check for its exact profile, gateway, and inventory';
    const credentialReason = 'AI Gateway credentials are unavailable';
    api.preview.mockRejectedValueOnce(new ConfigurationRequestError(400, {
      error: 'Environment values are invalid',
      fields: {
        reasoningConfiguration: [routeReason, '', routeReason],
        credentials: ['   ', credentialReason],
      },
    }));
    mount();
    await section('Connection');
    await fireEvent.input(screen.getByLabelText('Replacement API token'), { target: { value: 'replacement-token' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText(`${routeReason} ${credentialReason}`, { exact: true })).toBeVisible();
  });

  it('REQ-ENTERPRISE-081: rejected Confirm Save shows authoritative field reasons and preserves the reviewed draft', async () => {
    const reason = 'Native target verification is no longer current';
    api.preview.mockImplementation(async (section, baseRevision, values) => ({ ...preview(section, baseRevision, values), warnings: [warning] }));
    api.start.mockRejectedValueOnce(new ConfigurationRequestError(400, {
      error: 'Environment values are invalid',
      fields: { reasoningConfiguration: [reason, '', reason] },
    }));
    mount();
    await openRoute('development');
    await screen.findByText('@cf/development');
    await fireEvent.input(screen.getByLabelText('development context window'), { target: { value: '192000' } });
    await review();
    const reviewedDraft = structuredClone(submitted());
    await fireEvent.click(screen.getByRole('checkbox', { name: /confirm warning/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm Save' }));
    expect(await screen.findByText(reason, { exact: true })).toBeVisible();
    expect(screen.queryByText('Environment values are invalid', { exact: true })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Confirm Save' })).toBeVisible();
    expect(api.start).toHaveBeenCalledExactlyOnceWith('aiRouting', 7, reviewedDraft, [warning.code]);
    expect(api.discover).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    expect(screen.getByLabelText('development context window')).toHaveValue('192000');
  });

  it.each(['developers', 'Fallback'])('REQ-ENTERPRISE-044: reverting %s route membership disables review', async (policy) => {
    const initial = aiRouting();
    const routes = ['development', 'staging', 'production'];
    initial.dynamicRoutes = routes;
    initial.groupRouting = [{ ...group, routes }];
    initial.reasoningConfiguration.routeAssignments = Object.fromEntries(routes.map((route) => [route, { activeProfile: ref, verification: proof(route) }]));
    initial.reasoningConfiguration.fallbackRouting = { enabled: true, routes, defaultRoute: 'development', reasoning: 'medium' };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.catalog.mockResolvedValue({ ...catalog(), routes });
    api.inventory.mockImplementation(async (route: string) => inventory(route, proof(route)));
    mount();
    await section('Access & fallback');
    await screen.findByRole('checkbox', { name: `${policy} Dynamic Route - production route` });
    const action = screen.getByRole('button', { name: 'Review changes' });
    expect(action).toBeDisabled();
    await fireEvent.click(screen.getByRole('checkbox', { name: `${policy} Dynamic Route - staging route` }));
    expect(action).toBeEnabled();
    await fireEvent.click(screen.getByRole('checkbox', { name: `${policy} Dynamic Route - staging route` }));
    expect(screen.getByRole('checkbox', { name: `${policy} Dynamic Route - staging route` })).toBeChecked();
    expect(action).toBeDisabled();
    await fireEvent.submit(action.closest('form')!);
    expect(api.preview).not.toHaveBeenCalled();
  });
  it('REQ-ENTERPRISE-044: loading and normalization stay clean; edits and reverts control review', async () => {
    api.catalog.mockResolvedValue({ ...catalog(), routes: ['development', 'unconfigured'] });
    mount();
    let action = await screen.findByRole('button', { name: 'Review changes' });
    expect(action).toBeDisabled();
    await openRoute('development');
    await screen.findByText('@cf/development');
    await waitFor(() => expect(api.inventory).toHaveBeenCalledWith('unconfigured'));
    expect(action).toBeDisabled();
    await fireEvent.submit(action.closest('form')!);
    expect(api.preview).not.toHaveBeenCalled();
    expect(screen.queryByText('Ready to save. Incomplete routes stay inactive and do not block these settings.')).not.toBeInTheDocument();
    const context = screen.getByLabelText('development context window');
    await fireEvent.input(context, { target: { value: '192000' } });
    expect(action).toBeEnabled();
    await review();
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.submit(action.closest('form')!);
    expect(api.preview).toHaveBeenCalledTimes(1);
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    expect(screen.getByLabelText('development context window')).toHaveValue('192000');
    action = screen.getByRole('button', { name: 'Review changes' });
    await waitFor(() => expect(action).toBeEnabled());
    await fireEvent.input(screen.getByLabelText('development context window'), { target: { value: '262144' } });
    expect(action).toBeDisabled();
    await fireEvent.submit(action.closest('form')!);
    expect(api.preview).toHaveBeenCalledTimes(1);
  });

  it('REQ-ENTERPRISE-041: streams visible task progress outside technical details', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    api.start.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } })));
    mount();
    await openRoute('development');
    await screen.findByText('@cf/development');
    await fireEvent.input(screen.getByLabelText('development context window'), { target: { value: '192000' } });
    await review();
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm Save' }));
    const snapshot = (state: string) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ type: 'snapshot', run: {
      runId: 'routing-progress', section: 'aiRouting', state, resultingRevision: state === 'succeeded' ? 8 : undefined,
      tasks: [{ id: 'configure_ai_gateway', state: 'succeeded' }, { id: 'configure_model_routing', state }],
    } })}\n`));
    snapshot('running');
    await screen.findByRole('heading', { name: 'Execution running' });
    const task = screen.getByText('Update model routing', { exact: false }).closest('li')!;
    expect(task.closest('details')).toBeNull();
    expect(within(task).getByText('running')).toHaveClass('is-running');
    snapshot('succeeded'); controller.close();
    await screen.findByRole('heading', { name: 'Execution succeeded' });
    const completed = screen.getByText('Update model routing', { exact: false }).closest('li')!;
    expect(within(completed).getByText('succeeded')).toHaveClass('is-succeeded');
    expect(completed.closest('details')).toBeNull();
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, submitted(), []);
  });
  it('REQ-ENTERPRISE-044: reviews a checked connection change before routes or access policies exist', async () => {
    const initial = {
      ...aiRouting(),
      dynamicRoutes: [],
      defaultRoute: { route: '', reasoning: 'off' },
      routeContextWindows: {},
      groupRouting: [],
      reasoningConfiguration: { ...aiRouting().reasoningConfiguration, routeAssignments: {} },
    };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.catalog.mockResolvedValue({ ...catalog(), routes: [] });
    mount();

    await section('Connection');
    const save = screen.getByRole('button', { name: 'Review changes' });
    expect(save).toBeDisabled();
    await fireEvent.input(screen.getByLabelText('Replacement API token'), { target: { value: 'replacement-token' } });
    expect(save).toBeEnabled();
    await fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await review();

    expect(submitted()).toMatchObject({
      replacementToken: 'replacement-token',
      dynamicRoutes: [],
      defaultRoute: { route: '', reasoning: 'off' },
      routeContextWindows: {},
      groupRouting: [],
      fallbackRouting: { enabled: false },
    });
    expect(api.start).not.toHaveBeenCalled();
  });

  it.each(['token-first', 'url-first', 'url-only'] as const)('REQ-ENTERPRISE-044/057: connection drafts preserve saved policies before and after checking (%s)', async (order) => {
    const initial = { ...aiRouting(), routeChecks: { development: 'saved-check' },
      fallbackRouting: { enabled: true, routes: ['development'], defaultRoute: 'development', reasoning: 'medium' as const } };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    mount();

    await section('Connection');
    const editToken = () => fireEvent.input(screen.getByLabelText('Replacement API token'), { target: { value: 'rotated-token' } });
    const editUrl = () => fireEvent.input(screen.getByLabelText('AI Gateway URL'), { target: { value: 'https://gateway.ai.cloudflare.com/v1/account/rotated-gateway' } });
    if (order === 'token-first') { await editToken(); await editUrl(); }
    else if (order === 'url-first') { await editUrl(); await editToken(); }
    else await editUrl();
    const save = screen.getByRole('button', { name: 'Review changes' });
    const expectPreservedDraft = () => {
      expect(submitted().replacementToken).toBe(order === 'url-only' ? '' : 'rotated-token');
      expect(submitted().dynamicRoutes).toEqual(['development']);
      expect(submitted().groupRouting).toEqual([group]);
      expect(submitted().fallbackRouting).toEqual({ enabled: true, routes: ['development'], defaultRoute: 'development', reasoning: 'medium' });
      expect(submitted().routeChecks).toEqual({ development: 'saved-check' });
      expect(submitted().reasoningConfiguration.routeAssignments.development.verification).toEqual(proof());
    };
    expect(save).toBeEnabled();
    await fireEvent.click(save);
    expect(await screen.findByRole('heading', { name: 'Confirm Save' })).toBeVisible();
    expectPreservedDraft();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    await section('Connection');
    await fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await screen.findByText('Connected · 1 routes readable');
    await review();
    expectPreservedDraft();
  });

  it.each(['legacy evidence', 'missing inventory digest', 'missing saved inventory proof', 'mismatched saved connection', 'mismatched saved profile'] as const)(
    'REQ-ENTERPRISE-044: %s cannot enable Save for a configured group', async (invalid) => {
      const initial = aiRouting();
      const inspected = inventory('development', proof());
      if (invalid === 'legacy evidence') {
        initial.reasoningConfiguration.routeAssignments.development = { activeProfile: ref, legs: [{
          nodeId: 'development-model', provider: 'workers-ai', declaredModel: '@cf/development', profileRef: ref,
          evidence: { current: true, toolReplay: true, ingress: 'ai-gateway-chat-completions', status: 'Verified' },
        }] };
      }
      if (invalid === 'missing saved inventory proof') inspected.verification = undefined;
      if (invalid === 'missing inventory digest') inspected.inventoryDigest = '';
      if (invalid === 'mismatched saved connection') inspected.verification = { ...proof(), connectionFingerprint: 'other-connection' };
      if (invalid === 'mismatched saved profile') inspected.verification = { ...proof(), profileRef: { ...ref, hash: 'f'.repeat(64) } };
      api.configuration.mockResolvedValueOnce(configuration(initial));
      api.inventory.mockResolvedValue(inspected);
      const view = mount();
      await openRoute('development');
      await screen.findByText('@cf/development');
      expect(screen.getByRole('button', { name: 'Configure development' })).toHaveTextContent('Needs confirmation · inactive');
      const save = screen.getByRole('button', { name: 'Review changes' });
      expect(save).toBeDisabled();
      await fireEvent.submit(save.closest('form')!);
      expect(api.preview).not.toHaveBeenCalled();
      expect(api.start).not.toHaveBeenCalled();
      expect(screen.queryByRole('heading', { name: 'Confirm Save' })).not.toBeInTheDocument();
      const groups = JSON.parse((view.container.querySelector('input[name="groupRouting"]') as HTMLInputElement).value);
      expect(groups).toEqual([{ accessGroup: 'developers', routes: [], defaultRoute: '', reasoning: 'off' }]);
    },
  );

  it.each([undefined, 'administrator'] as const)('REQ-ENTERPRISE-038: saves %s verification through Review, Back, confirmation and reload', async (method) => {
    const initial = aiRouting();
    initial.reasoningConfiguration.routeAssignments.development = { activeProfile: ref };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.inventory.mockImplementation(async (route: string) => inventory(route));
    const verification = { ...proof(), ...(method && { method }) };
    const confirmationWarning = { code: 'administrator_confirmed', message: 'Administrator confirmation does not include live checks.' };
    api.discover.mockResolvedValueOnce(method ? { classification: 'Administrator-confirmed', assignable: true, checkId: 'development-check', verification } : verified());
    if (method) api.preview.mockImplementation(async (section, baseRevision, values) => ({ ...preview(section, baseRevision, values), warnings: [confirmationWarning] }));
    mount();
    await openRoute('development');
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeDisabled();
    if (method) {
      const action = screen.getByRole('button', { name: 'Mark development as verified' });
      await waitFor(() => expect(action).toBeEnabled());
      await fireEvent.click(action);
      expect(await within(screen.getByRole('region', { name: 'Check result' })).findByText('Administrator-confirmed')).toBeVisible();
      expect(screen.queryByRole('table', { name: 'Selected profile checks' })).toBeNull();
    } else await verifyRoute();
    expect(api.discover).toHaveBeenCalledWith({ route: 'development', profileRef: ref, ...(method && { administratorConfirmed: true }), maxCompletionTokens: 4096 });
    expect(api.start).not.toHaveBeenCalled();
    await review();
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    await review();
    if (method) {
      expect(screen.getByRole('button', { name: 'Confirm Save' })).toBeDisabled();
      await fireEvent.click(screen.getByRole('checkbox', { name: /confirm warning/i }));
    }
    await confirm();
    const savedValues = saved();
    expect(savedValues.reasoningConfiguration.routeAssignments.development).toEqual({ activeProfile: ref, routeVersion: 'development-v1', verification });
    expect(savedValues.routeChecks).toEqual({ development: 'development-check' });
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, submitted(), method ? [confirmationWarning.code] : []);
    api.configuration.mockResolvedValueOnce(configuration(persisted(savedValues), 8));
    api.inventory.mockImplementation(async (route: string) => inventory(route, savedValues.reasoningConfiguration.routeAssignments[route]?.verification));
    cleanup();
    const reloaded = mount();
    await openRoute('development');
    await screen.findByText('@cf/development');
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeDisabled();
    expect(within(screen.getByRole('button', { name: 'Configure development' })).getByText(method ? 'Administrator-confirmed' : 'Verified')).toBeVisible();
    expect(draft(reloaded.container).routeAssignments.development).toEqual(savedValues.reasoningConfiguration.routeAssignments.development);
    // Restoring a persisted proof must use management reads, not another paid check.
    expect(api.discover).toHaveBeenCalledTimes(1);
  });

  it('REQ-ENTERPRISE-041: reviews, saves and reloads an inactive administrator-confirmed profile and context without assigning access', async () => {
    const route = 'bedrock_opus';
    const profile = getBuiltInProfile('dynamic-bedrock-anthropic-provider-default')!;
    const profileRef = getBuiltInProfileRef('dynamic-bedrock-anthropic-provider-default');
    const verification: ReasoningRouteVerification = { ...proof(route, profileRef, []), method: 'administrator' };
    const initial = { ...aiRouting(), dynamicRoutes: [], groupRouting: [], defaultRoute: { route: '', reasoning: 'off' },
      routeContextWindows: {}, reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {}, fallbackRouting: { enabled: false } },
    };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [profile], routes: [route] });
    api.inventory.mockResolvedValue(inventory(route));
    api.discover.mockResolvedValueOnce({ classification: 'Administrator-confirmed', assignable: true, checkId: 'inactive-check', verification });
    mount();
    await openRoute(route);
    const select = screen.getByLabelText(`${route} Pi compatibility profile`);
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2));
    await fireEvent.change(select, { target: { value: key(profileRef) } });
    await fireEvent.input(screen.getByLabelText(`${route} context window`), { target: { value: '1048576' } });
    const action = screen.getByRole('button', { name: `Mark ${route} as verified` });
    await waitFor(() => expect(action).toBeEnabled());
    await fireEvent.click(action);
    expect(await within(screen.getByRole('region', { name: 'Check result' })).findByText('Administrator-confirmed')).toBeVisible();
    await review();
    const expectSummary = () => {
      const row = within(screen.getByRole('table', { name: 'Dynamic routes' })).getByRole('row', { name: /bedrock_opus/ });
      expect(within(row).getByText('Dynamic Route - AWS Bedrock - Claude')).toBeVisible();
      expect(within(row).getByText('1,048,576 tokens')).toBeVisible();
      expect(within(row).getByText('Provider default')).toBeVisible();
      expect(screen.queryByRole('region', { name: 'Fallback' })).toBeNull();
    };
    expectSummary();
    await confirm();
    expectSummary();
    const savedValues = saved();
    expect(savedValues.dynamicRoutes).toEqual([]);
    expect(savedValues.groupRouting.every((policy) => policy.routes.length === 0)).toBe(true);
    expect(savedValues.fallbackRouting).toEqual({ enabled: false });
    expect(savedValues.routeContextWindows).toEqual({ [route]: 1048576 });
    expect(savedValues.reasoningConfiguration.routeAssignments[route]).toMatchObject({ activeProfile: profileRef, verification });
    api.configuration.mockResolvedValueOnce(configuration(persisted(savedValues), 8));
    api.inventory.mockResolvedValue(inventory(route, verification));
    cleanup(); mount();
    await openRoute(route);
    expect(screen.getByLabelText(`${route} Pi compatibility profile`)).toHaveValue(key(profileRef));
    expect(screen.getByLabelText(`${route} context window`)).toHaveValue('1048576');
    expect(screen.getByRole('button', { name: `Configure ${route}` })).toHaveTextContent('Not active in a policy');
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeDisabled();
    expect(api.discover).toHaveBeenCalledTimes(1);
  });

  it('REQ-ENTERPRISE-057: preserves a native-only policy before and after checking connection changes', async () => {
    const targetId = '11111111-1111-4111-8111-111111111111';
    const handle = `cf-native-${targetId}`;
    const nativeRef = { id: 'native-openai-compat', revision: 1, hash: 'd'.repeat(64) };
    const initial = {
      ...aiRouting(), dynamicRoutes: [], routeContextWindows: {},
      nativeTargets: [{
        id: targetId, handle, label: 'GPT 5.6 Terra', provider: 'openai', model: 'gpt-5.6-terra', contextWindow: 200000,
        profileRef: nativeRef, enabled: true,
        verification: { method: 'administrator', checkedAt: '2026-09-09T12:00:00.000Z', current: true },
      }],
      defaultRoute: { route: handle, reasoning: 'off' },
      groupRouting: [{ accessGroup: 'developers', routes: [handle], defaultRoute: handle, reasoning: 'off' }],
      reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], fallbackRouting: { enabled: false }, routeAssignments: {} },
    };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.catalog.mockResolvedValue({
      ...catalog(), routes: [], profiles: [{ ...nativeRef, name: 'OpenAI native', enabled: true, supportedLevels: ['off'] }],
      providers: [{ provider: 'openai', label: 'OpenAI', configured: true, defaultSelection: true, supported: true }],
      providerCatalogStatus: 'ready',
    });
    mount();
    await screen.findByText('Connected · 0 routes readable');
    const reviewButton = screen.getByRole('button', { name: 'Review changes' });
    expect(reviewButton).toBeDisabled();
    await section('Connection');
    await fireEvent.change(screen.getByLabelText('Gateway URL format'), { target: { value: 'account-api' } });
    await fireEvent.input(screen.getByLabelText('AI Gateway URL'), { target: { value: 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/' } });
    await fireEvent.input(screen.getByLabelText('Replacement API token'), { target: { value: 'rotated-token' } });
    expect(reviewButton).toBeEnabled();
    const expected = expect.objectContaining({
      gatewayUrl: 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/',
      gatewayId: 'gateway', replacementToken: 'rotated-token',
      dynamicRoutes: [],
      nativeTargets: [expect.objectContaining({ id: targetId, enabled: true })],
      groupRouting: [{ accessGroup: 'developers', routes: [handle], defaultRoute: handle, reasoning: 'off' }],
    });
    await fireEvent.click(reviewButton);
    expect(api.preview).toHaveBeenLastCalledWith('aiRouting', 7, expected);
    await fireEvent.click(await screen.findByRole('button', { name: 'Back to edit' }));
    await section('Connection');
    await fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await screen.findByText('Connected · 0 routes readable');
    await waitFor(() => expect(reviewButton).toBeEnabled());
    await fireEvent.click(reviewButton);
    expect(api.preview).toHaveBeenLastCalledWith('aiRouting', 7, expected);
  });

  it('REQ-ENTERPRISE-034: saves a different manually selected revision without configuring unrelated gateway routes', async () => {
    const nextRef = { ...ref, revision: 2, hash: 'b'.repeat(64) };
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [...catalog().profiles, { ...nextRef, name: 'GLM thinking', enabled: true, supportedLevels: levels }], routes: ['development', 'unconfigured'] });
    api.discover.mockResolvedValueOnce(verified(proof('development', nextRef), 'selected-revision-check'));
    const view = mount();
    await openRoute('development');
    const select = screen.getByLabelText('development Pi compatibility profile');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(select).toHaveValue(key(ref));
    await fireEvent.change(select, { target: { value: key(nextRef) } });
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    expect(draft(view.container).routeAssignments.development.activeProfile).toEqual(nextRef);
    await verifyRoute();
    expect(api.discover).toHaveBeenCalledWith({ route: 'development', profileRef: nextRef, maxCompletionTokens: 4096 });
    await openRoute('unconfigured');
    expect(screen.getByLabelText('unconfigured Pi compatibility profile')).toHaveValue('');
    await review();
    expect(within(screen.getByRole('table', { name: 'Dynamic routes' })).queryByRole('row', { name: /unconfigured/ })).not.toBeInTheDocument();
    await confirm();
    const savedValues = saved();
    expect(savedValues).toEqual({
      gatewayUrl: aiRouting().gatewayUrl, replacementToken: '', dynamicRoutes: ['development'], routeContextWindows: { development: 262144 },
      nativeTargets: [], defaultRoute: aiRouting().defaultRoute, groupRouting: [group], fallbackRouting: { enabled: false }, routeChecks: { development: 'selected-revision-check' },
      reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], fallbackRouting: { enabled: false }, routeAssignments: { development: { activeProfile: nextRef, routeVersion: 'development-v1', verification: proof('development', nextRef) } } },
    });
    api.configuration.mockResolvedValueOnce(configuration(persisted(savedValues), 8));
    api.inventory.mockImplementation(async (route: string) => inventory(route, route === 'development' ? proof('development', nextRef) : undefined));
    cleanup(); mount();
    await openRoute('development');
    await screen.findByText('@cf/development');
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeDisabled();
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(nextRef));
    await openRoute('unconfigured');
    expect(screen.getByLabelText('unconfigured Pi compatibility profile')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Configure unconfigured' })).toHaveTextContent('Not active in a policy');
  });

  it('REQ-ENTERPRISE-036: creates and assigns to the mapped route only, retaining the canonical draft until explicit Save', async () => {
    api.discover.mockResolvedValueOnce(mapped());
    const view = mount();
    await openRoute('development');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Discover Profile for development' })).toBeEnabled());
    await fireEvent.click(screen.getByRole('button', { name: 'Discover Profile for development' }));
    await screen.findByText('Create a custom Pi profile');
    await fireEvent.input(screen.getByLabelText('Profile name'), { target: { value: 'GLM 4.7 Flash' } });
    await fireEvent.keyDown(screen.getByLabelText('Profile name'), { key: 'Enter' });
    expect(api.preview).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Create & Assign' }));
    const expectedProfile = normalizeCustomProfile({ ...profileDraft, id: 'custom-glm-4-7-flash', name: 'GLM 4.7 Flash', revision: 1 });
    const selectedRef = customRef(expectedProfile);
    expect(draft(view.container).customProfileRevisions).toEqual([expectedProfile]);
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(selectedRef));
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    expect(api.start).not.toHaveBeenCalled();
    const selectedProof = proof('development', selectedRef, ['off', 'medium']);
    api.discover.mockResolvedValueOnce(verified(selectedProof, 'custom-draft-check'));
    await verifyRoute();
    expect(api.discover).toHaveBeenLastCalledWith({ route: 'development', profileRef: selectedRef, profileDraft: expectedProfile, maxCompletionTokens: 4096 });
    await review();
    const firstPreview = submitted();
    const row = within(screen.getByRole('table', { name: 'Dynamic routes' })).getByRole('row', { name: /development/ });
    expect(within(row).getByText('GLM 4.7 Flash')).toBeVisible();
    expect(within(row).getByText('Pending save')).toBeVisible();
    expect(firstPreview.reasoningConfiguration.customProfileRevisions).toEqual([expectedProfile]);
    expect(firstPreview.reasoningConfiguration.routeAssignments.development).toEqual({ activeProfile: selectedRef, routeVersion: 'development-v1', verification: selectedProof });
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    await openRoute('development');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled());
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(selectedRef));
    expect(draft(view.container)).toEqual(firstPreview.reasoningConfiguration);
    await review();
    expect(submitted()).toEqual(firstPreview);
    await confirm();
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, firstPreview, []);
    const savedValues = saved();
    api.configuration.mockResolvedValueOnce(configuration(persisted(savedValues), 8));
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [expectedProfile] });
    api.inventory.mockImplementation(async (route: string) => inventory(route, selectedProof));
    cleanup();
    const reloaded = mount();
    await openRoute('development');
    await screen.findByText('@cf/development');
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeDisabled();
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(selectedRef));
    expect(draft(reloaded.container)).toEqual(savedValues.reasoningConfiguration);
    expect(within(screen.getByRole('button', { name: 'Configure development' })).getByText('Verified')).toBeVisible();
    // Map + selected Verify only; neither Back nor reload should start another paid check.
    expect(api.discover).toHaveBeenCalledTimes(2);
  });

  it('REQ-ENTERPRISE-036: saves a mapped custom revision while preserving another configured route and its saved custom profile', async () => {
    const archived = normalizeCustomProfile({ id: 'custom-archive', name: 'Archive reasoning', schemaVersion: 1, revision: 3, enabled: true, supportedLevels: ['off'], removePaths: ['reasoning_effort'], levels: { off: [{ path: 'reasoning_effort', value: 'none' }] }, offSemantics: { status: 'explicit-value', path: 'reasoning_effort', value: 'none' } });
    const archiveProof = proof('archive', customRef(archived), ['off']);
    const archive = { activeProfile: customRef(archived), verification: archiveProof };
    const initial = { ...aiRouting(), dynamicRoutes: ['development', 'archive'], routeContextWindows: { development: 262144, archive: 65536 },
      groupRouting: [group, { accessGroup: 'archivists', routes: ['archive'], defaultRoute: 'archive', reasoning: 'off' }],
      reasoningConfiguration: { ...aiRouting().reasoningConfiguration, customProfileRevisions: [archived], routeAssignments: { development: { activeProfile: ref }, archive } },
    };
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [...catalog().profiles, archived], routes: ['development', 'archive', 'unconfigured'] });
    api.inventory.mockImplementation(async (route: string) => inventory(route, route === 'archive' ? archiveProof : undefined));
    api.discover.mockResolvedValueOnce(mapped());
    mount();
    await openRoute('development');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Discover Profile for development' })).toBeEnabled());
    await fireEvent.click(screen.getByRole('button', { name: 'Discover Profile for development' }));
    await screen.findByText('Create a custom Pi profile');
    await fireEvent.input(screen.getByLabelText('Profile name'), { target: { value: 'Development custom' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Create & Assign' }));
    expect(api.preview).not.toHaveBeenCalled();
    await review();
    const firstPreview = submitted();
    const pending = normalizeCustomProfile({ ...profileDraft, id: 'custom-development-custom', name: 'Development custom', revision: 1 });
    expect(firstPreview.reasoningConfiguration.customProfileRevisions).toEqual([archived, pending]);
    expect(firstPreview.reasoningConfiguration.routeAssignments).toEqual({ archive, development: { activeProfile: customRef(pending) } });
    expect(firstPreview.dynamicRoutes).toEqual(['archive']);
    expect(firstPreview.routeContextWindows).toEqual({ development: 262144, archive: 65536 });
    expect(firstPreview.defaultRoute).toEqual({ route: 'archive', reasoning: 'off' });
    expect(firstPreview.groupRouting).toEqual([
      { accessGroup: 'developers', routes: [], defaultRoute: '', reasoning: 'off' },
      { accessGroup: 'archivists', routes: ['archive'], defaultRoute: 'archive', reasoning: 'off' },
    ]);
    expect(firstPreview.fallbackRouting).toEqual({ enabled: false });
    expect(within(screen.getByRole('table', { name: 'Dynamic routes' })).getByText('Development custom')).toBeVisible();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    await openRoute('archive');
    expect(screen.getByLabelText('archive Pi compatibility profile')).toHaveValue(key(customRef(archived)));
    await openRoute('development');
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(customRef(pending)));
    await review();
    expect(submitted()).toEqual(firstPreview);
    await confirm();
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, firstPreview, []);
    expect(saved().dynamicRoutes).toEqual(['archive']);
    expect(screen.getByRole('heading', { name: 'Execution succeeded' })).toBeVisible();
    // The unfinished development draft was mapped but never verified or activated.
    expect(api.discover).toHaveBeenCalledExactlyOnceWith({ route: 'development', maxCompletionTokens: 4096 });
  });

  it('REQ-ENTERPRISE-035: keeps a matched Kimi selection in the hidden draft until explicit Save confirmation', async () => {
    const kimiRef = { id: 'workers-ai-kimi-k-thinking', revision: 3, hash: 'b'.repeat(64) };
    api.catalog.mockResolvedValue({ ...catalog(), profiles: [...catalog().profiles, { ...kimiRef, name: 'Kimi thinking', supportedLevels: ['medium', 'high'] }] });
    api.discover.mockResolvedValueOnce({ route: 'development', classification: 'Verified', assignable: true, outcome: 'existing-profile',
      matchedProfiles: [{ profileRef: kimiRef, name: 'Kimi thinking', supportedLevels: ['medium', 'high'] }],
    });
    const view = mount();
    await openRoute('development');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Discover Profile for development' })).toBeEnabled());
    await fireEvent.click(screen.getByRole('button', { name: 'Discover Profile for development' }));
    const assign = await screen.findByRole('button', { name: 'Assign profile' });
    expect(draft(view.container).routeAssignments.development.activeProfile).toEqual(ref);
    expect(screen.queryByRole('button', { name: 'Create & Assign' })).not.toBeInTheDocument();
    expect(api.preview).not.toHaveBeenCalled();
    await fireEvent.click(assign);
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(kimiRef));
    expect(draft(view.container).routeAssignments.development).toEqual({ activeProfile: kimiRef });
    expect(draft(view.container).customProfileRevisions).toEqual([]);
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    expect(api.start).not.toHaveBeenCalled();
    const selectedProof = proof('development', kimiRef, ['medium', 'high']);
    api.discover.mockResolvedValueOnce(verified(selectedProof, 'kimi-check'));
    await verifyRoute();
    expect(api.discover).toHaveBeenLastCalledWith({ route: 'development', profileRef: kimiRef, maxCompletionTokens: 4096 });
    await review();
    const firstPreview = submitted();
    expect(firstPreview.reasoningConfiguration.routeAssignments.development).toEqual({ activeProfile: kimiRef, routeVersion: 'development-v1', verification: selectedProof });
    expect(screen.queryByText('Pending save')).not.toBeInTheDocument();
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to edit' }));
    await openRoute('development');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled());
    expect(screen.getByLabelText('development Pi compatibility profile')).toHaveValue(key(kimiRef));
    expect(draft(view.container)).toEqual(firstPreview.reasoningConfiguration);
    await review();
    expect(submitted()).toEqual(firstPreview);
    await confirm();
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, firstPreview, []);
  });

  it('REQ-ENTERPRISE-041: blocks Save confirmation until the API warning is confirmed and submits that exact code', async () => {
    const observedProof = { ...proof(), scope: 'observed-path' as const };
    const initial = aiRouting();
    initial.reasoningConfiguration.routeAssignments.development.verification = observedProof;
    api.configuration.mockResolvedValueOnce(configuration(initial));
    api.inventory.mockImplementation(async (route: string) => ({ ...inventory(route, observedProof), legs: [
      ...inventory(route).legs, { nodeId: 'backup', provider: 'openai', declaredModel: 'backup-model' },
    ] }));
    api.preview.mockImplementation(async (section, baseRevision, values) => ({ ...preview(section, baseRevision, values), warnings: [warning] }));
    mount();
    await openRoute('development');
    await fireEvent.input(screen.getByLabelText('development context window'), { target: { value: '192000' } });
    await review();
    expect(screen.getByText(warning.message)).toBeVisible();
    const apply = screen.getByRole('button', { name: 'Confirm Save' });
    expect(apply).toBeDisabled();
    await fireEvent.click(apply);
    expect(api.start).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('checkbox', { name: /confirm warning/i }));
    expect(apply).toBeEnabled();
    expect(api.start).not.toHaveBeenCalled();
    await confirm();
    expect(api.start).toHaveBeenCalledWith('aiRouting', 7, submitted(), [warning.code]);
    expect(saved().reasoningConfiguration.routeAssignments.development.verification).toEqual(observedProof);
    expect(saved().dynamicRoutes).toEqual(['development']);
    expect(screen.getByRole('table', { name: 'Dynamic routes' })).toBeVisible();
  });
});

describe('REQ-OPERATOR-008: one Environment identity and operator-limit area', () => {
  it('edits global eligibility alongside Access and Identity, not inside an operator', async () => {
    window.history.replaceState({}, '', '/admin/environment/access');
    api.configuration.mockResolvedValueOnce({ mode: 'enterprise', revision: 7, applicableSections: ['access'],
      sections: { access: { adminUsers: ['admin@example.test'], userAccessGroups: ['review-team'], adminAccessGroups: [] } },
      activeRunId: null, latest: {} });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path === '/api/operator-management/options') return new Response(JSON.stringify({ users: ['admin@example.test'],
        groups: [{ issuer: 'https://team.cloudflareaccess.com', id: 'review-team' }],
        capabilities: ['session', 'pi', 'storage', 'inference', 'fetch'], resourceProfileIds: [],
        ceiling: { capabilities: ['inference'], resourceProfileIds: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (path === '/api/operator-management/access') return new Response(JSON.stringify({ revision: 1,
        managers: { users: ['admin@example.test'], groups: [] }, ceiling: { capabilities: ['inference'], resourceProfileIds: [] } }),
        { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    }));
    mount();
    fireEvent.click(await screen.findByText('Operator eligibility and limits'));
    const panel = await screen.findByRole('region', { name: 'Operator eligibility and limits' });
    expect(panel).toBeVisible();
    expect(screen.getAllByText('Operator eligibility and limits')).toHaveLength(1);
    expect(await screen.findByRole('checkbox', { name: /admin@example.test/i })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /inference/i })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Eligible manager users' })).not.toBeInTheDocument();
  });
});
