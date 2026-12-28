/* v8 ignore start -- user-validated administration UI */
import { For, Match, Show, Switch, createSignal, untrack, type Component } from 'solid-js';
import type { AdministrationMode, ConfigurationSection } from '../../types';
import { isUsageRate } from '../../../../src/lib/usage-rate';
import { ianaTimezoneOptions } from '../../lib/iana-timezones';
import AiRoutingFields from './AiRoutingFields';

interface Props {
  section: ConfigurationSection;
  mode: AdministrationMode;
  current: unknown;
  baseRevision?: number;
  onRevisionChange?: (revision: number) => void;
  onReadyChange?: (ready: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string { return typeof value === 'string' ? value : ''; }
function list(value: unknown): string[] { return Array.isArray(value) ? value.map(String) : []; }
function lines(value: unknown): string { return list(value).join('\n'); }

const CustomScopeFields: Component<{ saved: string; cloudflare?: boolean }> = props => {
  const initial = untrack(() => props.saved);
  const [enabled, setEnabled] = createSignal(Boolean(initial));
  const [scopes, setScopes] = createSignal(initial);
  return <div class="admin-form-wide">
    <label class="admin-toggle-field">
      <input name="customScopesEnabled" type="checkbox" checked={enabled()} onChange={event => setEnabled(event.currentTarget.checked)} />
      <span>Custom scope definition</span>
    </label>
    <Show when={enabled()}>
      <label class="admin-form-field"><span>OAuth scopes, one per line</span>
        <textarea name="customScopes" rows="4" required maxlength={4096} value={scopes()}
          onInput={event => setScopes(event.currentTarget.value)} />
      </label>
      <p class="admin-help-text">New connections request only these scopes. {props.cloudflare
        ? 'Use Cloudflare scope IDs such as workers-scripts.admin (or workers-scripts:admin). Include offline_access if you need token refresh.'
        : 'Use GitHub OAuth App scopes such as repo or read:user.'}</p>
    </Show>
  </div>;
};

const EnvironmentAreaFields: Component<Props> = (props) => {
  const current = () => record(props.current);
  const savedRate = () => {
    const rate = current().rate;
    return isUsageRate(rate) ? rate : undefined;
  };
  const jwtCurrent = () => record(current().jwtStamping);
  const [jwtMode, setJwtMode] = createSignal(untrack(() => text(jwtCurrent().mode) || 'off'));
  const [githubProvider, setGithubProvider] = createSignal(untrack(() => text(current().providerType) || 'app'));
  const [restrictCloudflareAccounts, setRestrictCloudflareAccounts] = createSignal(untrack(() => Boolean(text(current().allowedAccountIds))));
  const [cloudflareClientId, setCloudflareClientId] = createSignal(untrack(() => text(current().clientId)));
  const field = (name: string, label: string, type = 'text', value: unknown = current()[name]) => (
    <label class="admin-form-field"><span>{label}</span><input name={name} type={type} value={value === null || value === undefined ? '' : String(value)} /></label>
  );
  const toggle = (name: string, label: string, checked = current()[name] === true) => (
    <label class="admin-toggle-field"><input name={name} type="checkbox" checked={checked} /><span>{label}</span></label>
  );
  const textarea = (name: string, label: string, value: string) => (
    <label class="admin-form-field admin-form-wide"><span>{label}</span><textarea name={name} rows="4">{value}</textarea></label>
  );

  return <div class="admin-form-grid"><Switch>
    <Match when={props.section === 'access'}>
      {textarea('adminUsers', 'Administrator emails, one per line', lines(current().adminUsers))}
      {props.mode === 'enterprise'
        ? <>{textarea('userAccessGroups', 'User Access groups, one per line', lines(current().userAccessGroups))}{textarea('adminAccessGroups', 'Administrator Access groups, one per line', lines(current().adminAccessGroups))}
          <p class="admin-status-text admin-form-wide" role="status">Webhook Endpoint Access bypass: {text(current().operatorWebhookBypassStatus) === 'configured' ? 'Configured' : text(current().operatorWebhookBypassStatus) === 'error' ? 'Failed' : 'Missing'}</p></>
        : textarea('allowedUsers', 'Allowed user emails, one per line', lines(current().allowedUsers))}
    </Match>
    <Match when={props.section === 'domain'}>{field('customDomain', 'Custom domain')}</Match>
    <Match when={props.section === 'aiRouting'}><AiRoutingFields current={props.current} baseRevision={props.baseRevision} onRevisionChange={props.onRevisionChange} onReadyChange={props.onReadyChange} onDirtyChange={props.onDirtyChange} /></Match>
    <Match when={props.section === 'codingAgents'}>
      <div class="admin-form-wide"><span class="admin-field-label">Active agents</span><div class="admin-checkbox-list"><For each={list(current().configurableAgents)}>{(agent) => <label class="admin-toggle-field"><input type="checkbox" name="activeAgents" value={agent} checked={list(current().activeAgents).includes(agent)} /><span>{agent}</span></label>}</For></div></div>
    </Match>
    <Match when={props.section === 'browserRendering'}>{field('accountId', 'Browser Rendering account ID')}{field('replacementToken', 'Replacement API token', 'password', '')}</Match>
    <Match when={props.section === 'securityEgress'}>
      {toggle('strictGatewayEgress', 'Route all other egress through strict Gateway')}
      <label class="admin-form-field"><span>Automatic Access JWT stamping</span><select name="jwtStampingMode"
        value={jwtMode()} onChange={event => setJwtMode(event.currentTarget.value)}>
        <option value="off">Off</option><option value="list">Destination list</option><option value="all">All HTTPS destinations</option>
      </select></label>
      {textarea('jwtStampingDestinations', 'JWT destinations, one hostname per line', lines(jwtCurrent().destinations))}
      <Show when={jwtMode() === 'all'}><p class="admin-form-wide" role="alert">All sends the invoking human Access assertion to every otherwise allowed HTTPS destination. Recipients may echo or disclose it.</p></Show>
    </Match>
    <Match when={props.section === 'dataGovernance'}>
      <Show when={props.mode === 'enterprise'}>
        <div class="admin-form-wide">
          <label class="admin-toggle-field">
            <input name="governedMode" type="checkbox" checked={current().governedMode === true} aria-describedby="governed-mode-help" />
            <span>Disable customer-key encryption (SSE-C)</span>
          </label>
          <p id="governed-mode-help" class="admin-help-text">Corporate security tools with authorized R2 access can scan converted files without the customer key. Existing SSE-C files still require the key until converted, and some files may be skipped. Cloudflare’s default encryption at rest stays enabled, and the bucket does not become public.</p>
        </div>
        {toggle('viewOnlyStorage', 'Disable storage downloads')}
      </Show>
      <div class="admin-form-wide">
        <label class="admin-toggle-field"><input name="syncPolicyMode" type="checkbox"
          checked={current().syncPolicyMode === 'include'} aria-describedby="sync-policy-help" /><span>Save only approved locations</span></label>
        <div id="sync-policy-help">
          <p class="admin-help-text">Sync copies selected files to R2, the persistent storage bucket used to restore them when a session container is recreated.</p>
          <h3 class="admin-help-text">Exclude (default): save unless excluded</h3>
          <p class="admin-help-text">With this switch off, files in locations in scope for sync are saved unless excluded. Temporary downloads or caches may accidentally end up in the storage bucket if a tool puts them in a synced location.</p>
          <h3 class="admin-help-text">Include: save only approved locations</h3>
          <p class="admin-help-text">With this switch on, only approved persistent locations are saved, including agent folders, Uploads and Temporary. Files elsewhere are not backed up and are not restored when the container is recreated. New nested files in approved agent folders still persist, subject to known temporary-file and cache exclusions.</p>
          <p class="admin-help-text">Workspace sync stays off when disabled; Vault persistence still requires advanced mode. Managed-resource protections are unchanged.</p>
          <p class="admin-help-text">Applies to all users' new or restarted sessions; sessions already running are unchanged. This change does not delete existing stored data. Review and apply below to save the policy; it does not automatically restart sessions.</p>
        </div>
      </div>
    </Match>
    <Match when={props.section === 'managedEnvironment'}>
      {toggle('enabled', 'Enable managed environment', current().enabled === true)}{field('repository', 'Curation repository')}{field('personalAccessToken', 'Replacement personal access token', 'password', '')}{field('publicKey', 'Ed25519 public key (hex)', 'text', '')}{toggle('immutableResources', 'Keep managed resources immutable')}{toggle('disableUserCreatedResources', 'Disable user-created resources')}
    </Match>
    <Match when={props.section === 'github'}>
      <label class="admin-form-field"><span>Provider</span><select name="providerType" value={githubProvider()} onChange={event => setGithubProvider(event.currentTarget.value)}><option value="app">GitHub App</option><option value="oauth">OAuth App</option></select></label>
      {field('signInUrl', 'Corporate GitHub sign-in URL (optional)', 'url')}
      {field('appClientId', 'GitHub App client ID')}{field('appReplacementSecret', 'Replacement App secret', 'password', '')}{field('oauthClientId', 'OAuth client ID')}{field('oauthReplacementSecret', 'Replacement OAuth secret', 'password', '')}
      <Show when={githubProvider() === 'oauth'}><CustomScopeFields saved={text(current().customScopes)} /></Show>
      <Show when={githubProvider() === 'app' && (current().customScopesActive === true || current().customScopesActive === null)}>
        <div class="admin-form-wide">
          <p class="admin-help-text">{current().customScopesActive === true
            ? 'GitHub Connect currently uses an OAuth App with these custom scopes:'
            : 'Codeflare could not verify which GitHub provider is active. Saved custom scopes:'} <code>{text(current().customScopes).split('\n').join(', ')}</code>.</p>
          {toggle('resetCustomScopes', 'Reset custom OAuth scopes')}
        </div>
      </Show>
    </Match>
    <Match when={props.section === 'cloudflareConnection'}>
      <label class="admin-form-field"><span>Cloudflare OAuth client ID</span>
        <input name="clientId" value={cloudflareClientId()} onInput={event => setCloudflareClientId(event.currentTarget.value)} />
      </label>
      {field('replacementSecret', 'Replacement client secret', 'password', '')}
      <Show when={cloudflareClientId().trim()}><CustomScopeFields cloudflare saved={text(current().customScopes)} /></Show>
      <div class="admin-form-wide">
        <label class="admin-toggle-field">
          <input name="allowedAccountIdsEnabled" type="checkbox" checked={restrictCloudflareAccounts()}
            onChange={event => setRestrictCloudflareAccounts(event.currentTarget.checked)} />
          <span>Restrict accounts selectable in Cloudflare Connect</span>
        </label>
        <Show when={restrictCloudflareAccounts()}>
          <label class="admin-form-field"><span>Cloudflare account IDs, one per line</span>
            <textarea name="allowedAccountIds" rows="4" required maxlength={4096}>{text(current().allowedAccountIds)}</textarea>
          </label>
          <p class="admin-help-text">Limits which accounts users can connect or select. API access still follows the permissions of the Cloudflare grant.</p>
        </Show>
      </div>
    </Match>
    <Match when={props.section === 'usageReports'}>
      <div class="admin-form-wide">
        {toggle('enabled', 'Enable monthly reports', current().enabled === true)}
        <p class="admin-help-text">Send a separate CSV to each recipient for the last closed UTC month. The schedule uses local time.</p>
        <Show when={savedRate()} fallback={<p class="admin-help-text">Usage only. Save a rate in Analytics to include spend.</p>}>
          {rate => <>
            <input type="hidden" name="rate" value={JSON.stringify(rate())} />
            <p class="admin-help-text">Includes per-user costs and company spend at {rate().currency} {rate().amount} per {rate().unit}.</p>
          </>}
        </Show>
      </div>
      {textarea('recipients', 'Recipients, one email per line', lines(current().recipients))}{field('day', 'Local delivery day (1–31)', 'number', current().day ?? 1)}{field('hour', 'Local delivery hour (0–23)', 'number', current().hour ?? 9)}
      <label class="admin-form-field"><span>IANA timezone</span><select name="timezone" value={text(current().timezone) || 'UTC'}><For each={ianaTimezoneOptions(text(current().timezone) || 'UTC')}>{(timezone) => <option value={timezone}>{timezone}</option>}</For></select></label>
    </Match>
  </Switch></div>;
};

function split(value: FormDataEntryValue | null): string[] {
  return String(value ?? '').split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
}
function value(data: FormData, key: string): string { return String(data.get(key) ?? '').trim(); }
function checked(data: FormData, key: string): boolean { return data.has(key); }
function parsed(data: FormData, key: string, fallback: unknown): unknown {
  const raw = value(data, key);
  return raw ? JSON.parse(raw) : fallback;
}
function routeContextWindows(data: FormData): Record<string, number> {
  const routes = data.getAll('routeContextRoute').map(String);
  const windows = data.getAll('routeContextWindow').map((item) => Number(item));
  return Object.fromEntries(routes.map((route, index) => [route, windows[index]]));
}

export function environmentValues(section: ConfigurationSection, mode: AdministrationMode, data: FormData): unknown {
  switch (section) {
    case 'access': return mode === 'enterprise'
      ? { adminUsers: split(data.get('adminUsers')), userAccessGroups: split(data.get('userAccessGroups')), adminAccessGroups: split(data.get('adminAccessGroups')) }
      : { adminUsers: split(data.get('adminUsers')), allowedUsers: split(data.get('allowedUsers')) };
    case 'domain': return { customDomain: value(data, 'customDomain') };
    case 'aiRouting': return {
      gatewayUrl: value(data, 'gatewayUrl'),
      ...(value(data, 'gatewayId') && { gatewayId: value(data, 'gatewayId') }),
      replacementToken: value(data, 'replacementToken'),
      dynamicRoutes: data.getAll('dynamicRoutes').map(String),
      defaultRoute: { route: value(data, 'defaultRoute'), reasoning: value(data, 'reasoning') },
      routeContextWindows: routeContextWindows(data),
      reasoningConfiguration: parsed(data, 'reasoningConfiguration', { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} }),
      groupRouting: parsed(data, 'groupRouting', []),
      ...(data.has('fallbackRouting') && { fallbackRouting: parsed(data, 'fallbackRouting', { enabled: false }) }),
      ...(data.has('routeChecks') && { routeChecks: parsed(data, 'routeChecks', {}) }),
      ...(data.has('nativeTargets') && { nativeTargets: parsed(data, 'nativeTargets', []) }),
      ...(data.has('nativeChecks') && { nativeChecks: parsed(data, 'nativeChecks', {}) }),
    };
    case 'codingAgents': return { activeAgents: data.getAll('activeAgents').map(String) };
    case 'browserRendering': return { accountId: value(data, 'accountId'), replacementToken: value(data, 'replacementToken') };
    case 'securityEgress': {
      const mode = value(data, 'jwtStampingMode') || 'off';
      return { strictGatewayEgress: checked(data, 'strictGatewayEgress'), jwtStamping: {
        mode, destinations: mode === 'list' ? split(data.get('jwtStampingDestinations')) : [],
      } };
    }
    case 'dataGovernance': return {
      ...(mode === 'enterprise' && { governedMode: checked(data, 'governedMode'), viewOnlyStorage: checked(data, 'viewOnlyStorage') }),
      syncPolicyMode: checked(data, 'syncPolicyMode') ? 'include' : 'exclude',
    };
    case 'managedEnvironment': return checked(data, 'enabled') ? { enabled: true, repository: value(data, 'repository'), personalAccessToken: value(data, 'personalAccessToken'), publicKey: value(data, 'publicKey'), immutableResources: checked(data, 'immutableResources'), disableUserCreatedResources: checked(data, 'disableUserCreatedResources') } : { enabled: false };
    case 'github': return { providerType: value(data, 'providerType'), appClientId: value(data, 'appClientId'), appReplacementSecret: value(data, 'appReplacementSecret'), oauthClientId: value(data, 'oauthClientId'), oauthReplacementSecret: value(data, 'oauthReplacementSecret'), signInUrl: value(data, 'signInUrl'),
      ...(value(data, 'providerType') === 'oauth'
        ? { customScopes: checked(data, 'customScopesEnabled') ? value(data, 'customScopes') : null }
        : checked(data, 'resetCustomScopes') ? { customScopes: null } : {}) };
    case 'cloudflareConnection': return { clientId: value(data, 'clientId'), replacementSecret: value(data, 'replacementSecret'),
      customScopes: checked(data, 'customScopesEnabled') ? value(data, 'customScopes') : null,
      allowedAccountIds: checked(data, 'allowedAccountIdsEnabled') ? value(data, 'allowedAccountIds') : null };
    case 'usageReports': {
      const pricing = data.has('rate') ? { rate: parsed(data, 'rate', null) } : {};
      return checked(data, 'enabled') ? { enabled: true, recipients: split(data.get('recipients')),
        day: Number(value(data, 'day')), hour: Number(value(data, 'hour')), timezone: value(data, 'timezone'), ...pricing }
        : { enabled: false, ...pricing };
    }
  }
}

export default EnvironmentAreaFields;
/* v8 ignore stop */
