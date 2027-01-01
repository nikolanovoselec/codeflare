import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement from '../../components/OperatorManagement';
import { getManagementChoices, type ManualInference } from '../../api/operator-management';

const grant = { users: ['viewer@example.test'], groups: [] };
const inference = { allowedSources: ['managed', 'pi-native'], routeIds: ['saved-route', 'draft-route'],
  defaultRouteId: 'saved-route', reasoningLevels: ['off', 'low', 'high'], defaultReasoningLevel: 'low', inheritUserDefaults: false };
const policy = { capabilities: ['inference'], resourceProfileId: null, inference };
const operator = { id: 'operator-1', name: 'Test Dispatcher', revision: 3, repositoryId: 123,
  repositoryUrl: 'https://github.com/acme/operator', profile: 'dispatcher', realm: 'internal', enabled: true,
  managers: grant, invokers: grant, policy, source: { kind: 'github-release', repositoryUrl: 'https://github.com/acme/operator',
    repositoryId: 123, credentialConfigured: true, approvedWorkflow: null } };
const release = { id: 'release-1', operatorId: operator.id, githubReleaseId: 456, sourceCommit: 'a'.repeat(40),
  manifestDigest: 'b'.repeat(64), bundleDigest: 'c'.repeat(64), interfaceVersion: 1, approved: true, tagName: 'v1',
  publishedAt: '2026-10-01T12:00:00Z', description: 'An installed Dispatcher.' };
const installation = { id: 'installation-1', operatorId: operator.id, name: 'default', releaseId: release.id,
  revision: 2, enabled: true, policy, configuration: { unrelated: 'retain' } };
const choices = { users: ['viewer@example.test'], groups: [], capabilities: ['inference'], resourceProfileIds: [],
  ceiling: { capabilities: ['inference'], resourceProfileIds: [] }, managedRoutes: [
    { id: 'saved-route', label: 'Saved Gateway', reasoningLevels: ['off', 'low', 'high'] },
    { id: 'draft-route', label: 'Draft Gateway', reasoningLevels: ['off', 'low', 'high'] },
  ] };
const native: ManualInference = { source: 'pi-native', status: 'selected', provider: 'saved-provider', model: 'saved-model', reasoningLevel: 'off' };
const managed: ManualInference = { source: 'managed', status: 'selected', provider: 'codeflare-gateway', model: 'saved-route',
  routeId: 'saved-route', reasoningLevel: 'low' };
let context: (id: string) => Promise<ManualInference | undefined>;
let installations = [installation];
let writes: unknown[];
let rejection: string;
beforeEach(() => {
  window.history.replaceState({}, '', '/operators?operator=operator-1');
  context = async () => native; installations = [installation]; writes = []; rejection = 'CONFLICT';
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, window.location.origin);
    if (init?.method === 'POST') { writes.push(JSON.parse(String(init.body))); return Response.json({ error: 'PRIVATE_SERVER_TEXT', code: rejection }, { status: 409 }); }
    if (url.pathname.endsWith('/options')) return Response.json({ ...choices,
      inference: url.searchParams.has('installationId') ? await context(url.searchParams.get('installationId')!) : undefined });
    if (url.pathname.endsWith('/operator-1')) return Response.json({ operator, releases: [release], installations,
      grants: { managers: grant, invokers: grant } });
    return Response.json({ items: [operator], cursor: null });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const status = () => screen.getByRole('status', { name: 'Effective inference' });
function noPicker() {
  expect(screen.queryByRole('combobox', { name: /Managed Gateway|Managed reasoning|Pi reasoning|Native reasoning/i, hidden: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save model settings', hidden: true })).not.toBeInTheDocument();
}

describe('REQ-OPERATOR-096 AC4/5/6/7: effective inference for your next manual run', () => {
  it('REQ-OPERATOR-096: an unapproved Native source is distinguished from a provider restriction', async () => {
    installations = [{ ...installation, policy: { ...policy, inference: { ...inference, allowedSources: ['managed'] } } }];
    context = async () => ({ ...native, status: 'blocked', reason: 'policy-denied' });
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Blocked: Native Pi is not approved in both operator and installation restrictions.'));
    expect(status()).toHaveTextContent('saved-provider');
    expect(writes).toEqual([]);
  });
  it('REQ-OPERATOR-096: Native Medium uses R2 reasoning without Gateway configuration or a separate selector', async () => {
    context = async () => ({ ...native, provider: 'openai-codex', model: 'gpt-6.1-sol', reasoningLevel: 'medium',
      status: 'selected' });
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Native selection'));
    expect(screen.queryByRole('combobox', { name: /Pi reasoning|Native reasoning/ })).not.toBeInTheDocument();
    expect(status()).toHaveTextContent('openai-codex');
    expect(status()).toHaveTextContent('Reasoning: medium');
    noPicker();
    expect(writes).toEqual([]);
  });

  it('labels saved Native provider/model/reasoning as selection, not OAuth success, without a second picker or login', async () => {
    render(() => <OperatorManagement userEmail="viewer@example.test" />);
    await waitFor(() => expect(status()).toHaveTextContent('saved-provider'));
    const region = screen.getByRole('region', { name: 'Your next manual run' });
    expect(status()).toHaveTextContent('saved-model'); expect(status()).toHaveTextContent('Reasoning: off');
    // Intentional user-copy contract: source heading and saved-status label are separate, with no em dash.
    expect(within(status()).getByText('Native selection', { selector: 'strong' })).toBeVisible();
    expect(within(status()).getByText('Saved in your R2 profile')).toBeVisible();
    expect(status()).not.toHaveTextContent('Native selection —');
    expect(region).toHaveTextContent('not proof of OAuth');
    expect(region).toHaveTextContent('not the operator creator or another account');
    expect(region).toHaveTextContent('not an automatic fallback');
    noPicker();
    expect(writes).toEqual([]);
  });
  it('reports the configured Gateway default without a Dispatcher model form', async () => {
    context = async () => ({ ...managed, model: 'owner-default', routeId: 'owner-default' });
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Managed selection'));
    expect(status()).toHaveTextContent('Codeflare default');
    expect(status()).toHaveTextContent('owner-default');
    expect(status()).not.toHaveTextContent('saved-route');
    noPicker();
    expect(writes).toEqual([]);
  });
  it.each([['PI_MODEL_REQUIRED', '/model'], ['PI_LOGIN_REQUIRED', '/login'],
    ['DISPATCHER_GITHUB_REQUIRED', 'Connect GitHub'], ['DISPATCHER_GITHUB_UNAVAILABLE', 'could not be verified'],
    ['DISPATCHER_DEFAULT_REQUIRED', 'Gateway'], ['DISPATCHER_INFERENCE_DENIED', 'restrictions'],
    ['DISPATCHER_SETUP_UNAVAILABLE', 'could not be verified']])('reports %s after one Activate without retry or private text', async (code, message) => {
    rejection = code;
    installations = [{ ...installation, enabled: false }];
    render(() => <OperatorManagement />);
    fireEvent.click(await screen.findByRole('button', { name: 'Activate' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent(/PRIVATE_|stale/);
    expect(writes).toEqual([{ enabled: true, revision: 2 }]);
    noPicker();
  });
  it('REQ-OPERATOR-075 AC3: a late profile response preserves Advanced drafts', async () => {
    let finish!: (value: ManualInference) => void;
    context = () => new Promise(resolve => { finish = resolve; });
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Loading'));
    fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }));
    const limit = screen.getByRole('spinbutton', { name: 'Inference limit (bytes)' });
    fireEvent.input(limit, { target: { value: '2048' } });
    finish(native);
    await waitFor(() => expect(status()).toHaveTextContent('Native selection'));
    expect(limit).toHaveValue(2048);
    noPicker();
    fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }));
    fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }));
    expect(screen.getByRole('spinbutton', { name: 'Inference limit (bytes)' })).toHaveValue(2048);
    expect(writes).toEqual([]);
  });
  it('saves an explicit Gateway restriction without choosing a model or editing the operator', async () => {
    context = async () => managed;
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Managed selection'));
    fireEvent.click(screen.getByText('Advanced settings', { selector: 'summary' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'default allow Gateway route Draft Gateway' }));
    expect(status()).toHaveTextContent('saved-route');
    fireEvent.click(screen.getByRole('button', { name: 'Save restrictions for default' }));
    await waitFor(() => expect(writes).toEqual([{ revision: 2, configuration: installation.configuration,
      policy: { ...policy, inference: { ...inference, routeIds: ['saved-route'] } } }]));
    noPicker();
  });
  it('ignores a previous installation response after the invoking context changes', async () => {
    let finishFirst!: (value: ManualInference) => void;
    installations = [installation, { ...installation, id: 'installation-2', name: 'second' }];
    context = id => id === installation.id ? new Promise(resolve => { finishFirst = resolve; }) : Promise.resolve(managed);
    render(() => <OperatorManagement />);
    const selected = await screen.findByRole('combobox', { name: 'Installed configuration' });
    fireEvent.change(selected, { target: { value: installation.id } });
    await waitFor(() => expect(status()).toHaveTextContent('Loading'));
    fireEvent.change(selected, { target: { value: 'installation-2' } });
    await waitFor(() => expect(status()).toHaveTextContent('Managed selection'));
    finishFirst(native);
    await waitFor(() => expect(status()).not.toHaveTextContent('saved-provider'));
    expect(status()).toHaveTextContent('saved-route');
    noPicker();
  });
  it.each([
    { value: { source: 'pi-native', status: 'blocked', reason: 'invocation-denied' }, copy: 'does not have invocation permission' },
    { value: { ...native, status: 'blocked', reason: 'policy-denied' }, copy: 'not approved by current restrictions' },
    { value: { source: 'managed', status: 'unconfigured' }, copy: 'Not configured' },
    { value: { source: 'pi-native', status: 'unconfigured' }, copy: '/model' },
    { value: { source: 'pi-native', status: 'unavailable' }, copy: 'Selection unavailable' },
    { value: { ...native, reasoningLevel: null }, copy: 'Reasoning: Provider default' },
  ])('shows truthful selection state: $copy', async ({ value, copy }) => {
    context = async () => value as ManualInference; render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent(copy)); expect(writes).toEqual([]);
  });
  it('does not invent selection or authentication success on status failure', async () => {
    context = async () => { throw new Error('Private transport failure'); };
    // A rejected network read is intentionally not an admission or an auth probe.
    render(() => <OperatorManagement />);
    await waitFor(() => expect(status()).toHaveTextContent('Selection unavailable'));
    expect(status()).not.toHaveTextContent('Private transport failure'); expect(writes).toEqual([]);
  });
});

describe('REQ-OPERATOR-096 AC1: inference options public decoding', () => {
  it('decodes contextual profile fields and rejects unsupported reasoning', async () => {
    context = async () => native;
    expect((await getManagementChoices('installation-1')).inference).toEqual(native);
    context = async () => ({ ...native, reasoningLevel: 'automatic' } as unknown as ManualInference);
    await expect(getManagementChoices('installation-1')).rejects.toThrow();
    context = async () => ({ source: 'pi-native', status: 'selected' });
    await expect(getManagementChoices('installation-1')).rejects.toThrow();
  });
});
