import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EnvironmentAreaFields, { environmentValues } from '../../components/admin/EnvironmentAreaFields';

const { catalogMock, inventoryMock } = vi.hoisted(() => ({ catalogMock: vi.fn(), inventoryMock: vi.fn() }));
vi.mock('../../api/client', () => ({
  getReasoningCatalog: (...args: unknown[]) => catalogMock(...args),
  getReasoningRouteInventory: (...args: unknown[]) => inventoryMock(...args),
  discoverReasoningCompatibility: vi.fn(),
}));

const profileRef = { id: 'workers-ai-kimi-k-thinking', revision: 1, hash: 'a'.repeat(64) };
const verification = { schemaVersion: 1, profileRef, routeVersion: 'v1', inventoryDigest: 'digest', connectionFingerprint: 'gateway', canaryVersion: 'canary', supportedLevels: ['medium', 'high'], scope: 'single-model', checkedAt: '2026-09-06T12:00:00Z' };

beforeEach(() => {
  inventoryMock.mockResolvedValue({ routeVersion: 'v1', inventoryDigest: 'digest', verification, legs: [{ nodeId: 'primary', provider: 'workers-ai', declaredModel: 'Kimi' }] });
  catalogMock.mockResolvedValue({
    schemaVersion: 1,
    profiles: [{ id: 'workers-ai-kimi-k-thinking', revision: 1, hash: 'a'.repeat(64), name: 'Kimi thinking', supportedLevels: ['medium', 'high'] }],
    notices: [],
    usage: [],
    routes: ['development'],
    routeCatalogStatus: 'ready',
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Environment report fields', () => {
  describe.each(['default', 'onboarding', 'saas', 'enterprise'] as const)('REQ-SETUP-028: %s persistence form', mode => {
    it.each([undefined, 'include', 'exclude'])('Data governance copy contract: accessible persistence choice %s explains consequences and submits both directions', syncPolicyMode => {
      const { getByRole, queryByRole, getByText, container } = render(() => (
        <EnvironmentAreaFields section="dataGovernance" mode={mode} current={{
          ...(mode === 'enterprise' && { governedMode: true, viewOnlyStorage: false }), syncPolicyMode,
        }} />
      ));
      const toggle = getByRole('checkbox', { name: 'Save only approved locations' }) as HTMLInputElement;
      expect(toggle.checked).toBe(syncPolicyMode === 'include');
      if (mode === 'enterprise') {
        const encryption = getByRole('checkbox', { name: 'Disable customer-key encryption (SSE-C)' });
        expect(encryption).toBeChecked();
        expect(encryption).toHaveAccessibleDescription('Corporate security tools with authorized R2 access can scan converted files without the customer key. Existing SSE-C files still require the key until converted, and some files may be skipped. Cloudflare’s default encryption at rest stays enabled, and the bucket does not become public.');
        expect(getByRole('checkbox', { name: 'Disable storage downloads' })).not.toBeChecked();
      } else {
        expect(queryByRole('checkbox', { name: 'Disable customer-key encryption (SSE-C)' })).toBeNull();
        expect(queryByRole('checkbox', { name: 'Disable storage downloads' })).toBeNull();
      }
      expect(getByText('Exclude (default): save unless excluded')).toBeTruthy();
      expect(getByText('Include: save only approved locations')).toBeTruthy();
      expect(getByText(/Sync copies selected files to R2, the persistent storage bucket/)).toBeTruthy();
      expect(getByText(/including agent folders, Uploads and Temporary/)).toBeTruthy();
      expect(getByText(/Temporary downloads or caches may accidentally end up in the storage bucket/)).toBeTruthy();
      expect(getByText(/Files elsewhere are not backed up and are not restored/)).toBeTruthy();
      expect(getByText(/New nested files in approved agent folders still persist/)).toBeTruthy();
      expect(getByText(/Workspace sync stays off when disabled; Vault persistence still requires advanced mode/)).toBeTruthy();
      expect(getByText(/Applies to all users' new or restarted sessions; sessions already running are unchanged/)).toBeTruthy();
      expect(getByText(/Managed-resource protections are unchanged/)).toBeVisible();
      expect(getByText(/This change does not delete existing stored data/)).toBeVisible();
      expect(getByText(/it does not automatically restart sessions/)).toBeVisible();
      const form = document.createElement('form');
      form.append(container.firstElementChild!);
      for (const enabled of [true, false]) {
        toggle.checked = enabled;
        const data = new FormData(form);
        // Even unexpected DOM fields cannot widen the mode-applicable request contract.
        if (mode !== 'enterprise') {
          data.set('governedMode', 'on');
          data.set('viewOnlyStorage', 'on');
        }
        expect(environmentValues('dataGovernance', mode, data)).toEqual({
          ...(mode === 'enterprise' && { governedMode: true, viewOnlyStorage: false }),
          syncPolicyMode: enabled ? 'include' : 'exclude',
        });
      }
    });
  });

  it('REQ-OPERATOR-026: shows managed Webhook Endpoint Access bypass status only for enterprise Access', () => {
    const { getByText, unmount } = render(() => (
      <EnvironmentAreaFields section="access" mode="enterprise" current={{ adminUsers: [], userAccessGroups: [],
        adminAccessGroups: [], operatorWebhookBypassStatus: 'error' }} />
    ));
    expect(getByText('Webhook Endpoint Access bypass: Failed')).toBeTruthy();
    unmount();
    const ordinary = render(() => (
      <EnvironmentAreaFields section="access" mode="default" current={{ adminUsers: [], allowedUsers: [],
        operatorWebhookBypassStatus: 'configured' }} />
    ));
    expect(ordinary.queryByText(/Webhook Endpoint Access bypass/)).toBeNull();
  });

  it('REQ-SETUP-020 AC1: renders canonical IANA timezone choices as a select', () => {
    const { getByLabelText } = render(() => (
      <EnvironmentAreaFields
        section="usageReports"
        mode="enterprise"
        current={{ enabled: true, recipients: [], day: 1, hour: 9, timezone: 'Europe/Zurich' }}
      />
    ));

    const timezone = getByLabelText('IANA timezone') as HTMLSelectElement;
    expect(timezone.tagName).toBe('SELECT');
    expect(timezone.value).toBe('Europe/Zurich');
    expect(Array.from(timezone.options, (option) => option.value)).toContain('UTC');
  });

  it('REQ-ENTERPRISE-031 AC11: delegates AI routing to structured controls without JSON authoring', async () => {
    const current = {
      gatewayUrl: 'https://gateway.ai.cloudflare.com/v1/account/gateway',
      dynamicRoutes: ['development'],
      defaultRoute: { route: 'development', reasoning: 'high' },
      routeContextWindows: { development: 262144 },
      reasoningConfiguration: { schemaVersion: 1, customProfileRevisions: [], routeAssignments: { development: { activeProfile: profileRef, verification } } },
      groupRouting: [{ accessGroup: 'developers', routes: ['development'], defaultRoute: 'development', reasoning: 'medium' }],
    };
    const { getByLabelText, queryByLabelText, queryByRole, container } = render(() => (
      <EnvironmentAreaFields section="aiRouting" mode="enterprise" current={current} />
    ));
    const expectedProfile = `${profileRef.id}\u001f${profileRef.revision}\u001f${profileRef.hash}`;
    await waitFor(() => expect((getByLabelText('development Pi compatibility profile') as HTMLSelectElement).value).toBe(expectedProfile));

    await waitFor(() => expect(container.querySelectorAll('input[name=dynamicRoutes]')).toHaveLength(1));
    expect(queryByRole('button', { name: /add route/i })).toBeNull();
    expect((getByLabelText('development context window') as HTMLInputElement).value).toBe('262144');
    expect((getByLabelText('development Pi compatibility profile') as HTMLSelectElement).value).toBe(expectedProfile);
    expect(getByLabelText('developers allowed routes')).toBeTruthy();
    expect(queryByLabelText(/route context windows.*json/i)).toBeNull();
    expect(queryByLabelText(/per-group routing.*json/i)).toBeNull();
    expect(Array.from(container.querySelectorAll('textarea')).every((field) => field.readOnly)).toBe(true);

    const form = document.createElement('form');
    form.append(container.firstElementChild!);
    const values = environmentValues('aiRouting', 'enterprise', new FormData(form)) as Record<string, any>;
    expect(values.dynamicRoutes).toEqual(['development']);
    expect(values.defaultRoute).toEqual({ route: 'development', reasoning: 'medium' });
    expect(values.groupRouting[0]).toMatchObject({ accessGroup: 'developers', routes: ['development'], defaultRoute: 'development', reasoning: 'medium' });
    expect(values.reasoningConfiguration.routeAssignments.development.activeProfile.id).toBe('workers-ai-kimi-k-thinking');
  });

  it('REQ-OPERATOR-028: renders Off/list/All stamping controls and serializes canonical destination lines', () => {
    const { getByLabelText, getByText, container } = render(() => (
      <EnvironmentAreaFields section="securityEgress" mode="enterprise" current={{ strictGatewayEgress: false,
        jwtStamping: { mode: 'all', destinations: [] } }} />
    ));
    expect((getByLabelText('Automatic Access JWT stamping') as HTMLSelectElement).value).toBe('all');
    expect(getByText(/All sends the invoking human.*assertion/i)).toBeTruthy();
    const destination = getByLabelText('JWT destinations, one hostname per line') as HTMLTextAreaElement;
    destination.value = 'api.example.test\n*.services.example.test';
    const mode = getByLabelText('Automatic Access JWT stamping') as HTMLSelectElement;
    mode.value = 'list';
    const form = document.createElement('form');
    form.append(container.firstElementChild!);
    expect(environmentValues('securityEgress', 'enterprise', new FormData(form))).toEqual({
      strictGatewayEgress: false,
      jwtStamping: { mode: 'list', destinations: ['api.example.test', '*.services.example.test'] },
    });
  });

  it('REQ-SETUP-020 AC2: retains an accepted stored timezone outside bundled choices', () => {
    const { getByLabelText } = render(() => (
      <EnvironmentAreaFields
        section="usageReports"
        mode="enterprise"
        current={{ enabled: true, recipients: [], day: 1, hour: 9, timezone: 'Etc/GMT+1' }}
      />
    ));

    const timezone = getByLabelText('IANA timezone') as HTMLSelectElement;
    expect(timezone.value).toBe('Etc/GMT+1');
    expect(Array.from(timezone.options, (option) => option.value)[0]).toBe('Etc/GMT+1');
  });
});


it.each([
  ['cloudflareConnection', { clientId: 'cf-client' }, 'workers-scripts:admin'],
  ['github', { providerType: 'oauth', oauthClientId: 'gh-client' }, 'read:user'],
] as const)('REQ-SETUP-030: %s shows scope input only when enabled and submits the edited list', (section, current, scope) => {
  const { container } = render(() => <form><EnvironmentAreaFields section={section} mode="enterprise" current={current} /></form>);
  const read = () => environmentValues(section, 'enterprise', new FormData(container.querySelector('form')!));
  const toggle = screen.getByRole('checkbox', { name: 'Custom scope definition' });
  expect(screen.queryByLabelText('OAuth scopes, one per line')).not.toBeInTheDocument();
  fireEvent.click(toggle);
  fireEvent.input(screen.getByLabelText('OAuth scopes, one per line'), { target: { value: scope } });
  expect(read()).toMatchObject({ customScopes: scope });
  fireEvent.click(toggle);
  expect(screen.queryByLabelText('OAuth scopes, one per line')).not.toBeInTheDocument();
  expect(read()).toMatchObject({ customScopes: null });
});


it('REQ-SETUP-031: allowed account IDs are optional and independent of custom scopes', () => {
  const { container } = render(() => <form><EnvironmentAreaFields section="cloudflareConnection" mode="enterprise"
    current={{ clientId: 'cf-client', customScopes: 'zone.read' }} /></form>);
  const read = () => environmentValues('cloudflareConnection', 'enterprise', new FormData(container.querySelector('form')!));
  const toggle = screen.getByRole('checkbox', { name: 'Restrict accounts selectable in Cloudflare Connect' });
  expect(screen.queryByLabelText('Cloudflare account IDs, one per line')).not.toBeInTheDocument();
  fireEvent.click(toggle);
  const allow = 'a'.repeat(32);
  fireEvent.input(screen.getByLabelText('Cloudflare account IDs, one per line'), { target: { value: allow } });
  expect(read()).toMatchObject({ allowedAccountIds: allow, customScopes: 'zone.read' });
  fireEvent.click(toggle);
  expect(screen.queryByLabelText('Cloudflare account IDs, one per line')).not.toBeInTheDocument();
  expect(read()).toMatchObject({ allowedAccountIds: null, customScopes: 'zone.read' });
});

it.each([true, null])('REQ-SETUP-030: displays and resets saved scopes with GitHub App selected and active state %s', customScopesActive => {
  const current = { providerType: 'app', customScopes: 'public_repo', customScopesActive };
  const { container } = render(() => <form><EnvironmentAreaFields section="github" mode="enterprise" current={current} /></form>);
  const read = () => environmentValues('github', 'enterprise', new FormData(container.querySelector('form')!));
  expect(screen.getByText('public_repo')).toBeVisible();
  if (customScopesActive === null) {
    expect(screen.getByText(/could not verify which GitHub provider/)).toBeVisible();
    expect(screen.queryByText(/currently uses an OAuth App/)).not.toBeInTheDocument();
  }
  expect(read()).not.toHaveProperty('customScopes');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reset custom OAuth scopes' }));
  expect(read()).toHaveProperty('customScopes', null);
});

it('retains the exact company price when automatic reporting is disabled', () => {
  const rate = { amount: '0.000125', unit: 'second', currency: 'CHF' };
  const { container } = render(() => <form><EnvironmentAreaFields section="usageReports" mode="enterprise"
    current={{ enabled: true, recipients: ['accounts@example.com'], day: 2, hour: 9, timezone: 'UTC', rate }} /></form>);
  fireEvent.click(screen.getByLabelText(/enable monthly reports/i));
  expect(environmentValues('usageReports', 'enterprise', new FormData(container.querySelector('form')!))).toEqual({ enabled: false, rate });
});
