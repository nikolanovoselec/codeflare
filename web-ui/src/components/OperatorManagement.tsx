import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, createUniqueId, onCleanup, onSettled, untrack, type Component } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import { mdiAccountCheckOutline, mdiAccountMultipleOutline, mdiAutorenew, mdiCalendarClockOutline, mdiCheck, mdiChevronLeft,
  mdiChevronRight, mdiCogOutline, mdiDeleteOutline, mdiEarth, mdiLayersSearch, mdiLockOutline, mdiShieldAccountOutline, mdiTuneVariant } from '@mdi/js';
import Icon from './Icon';
import OperatorCardTitle, { OperatorMark } from './OperatorCardTitle';
import * as api from '../api/operator-management';
import { capabilityTitle, denied, failure, isCloudflareChallenge } from '../lib/operator-presentation';
import { ApiError } from '../api/fetch-helper';
import OperatorManagementActivity from './OperatorManagementActivity';
import { OperatorTourButton } from './tours/OperatorTours';
import OperatorPublication, { catalogStatus, type AudiencePicker } from './OperatorPublication';
import OperatorGrantPicker from './OperatorGrantPicker';
import OperatorSubmissions from './OperatorSubmissions';
import { createOperatorNotifications, notificationDescription, OperatorBadge } from './OperatorNotifications';
import { createOperatorDiscard } from './OperatorDiscard';
import OperatorCatalogUpdates, { CatalogUpdateChecks, CatalogUpdateStatus, catalogUpdateFailure, createCatalogUpdates } from './OperatorCatalogUpdates';
import { activateApplicationRuns } from '../api/operator-activities';
import { runSettingsHelp, runSettingsSaved } from './OperatorRunSettings';
import OperatorApplicationFields from './OperatorApplicationFields';
import OperatorRecovery from './OperatorRecovery';
import { applicationSchedule } from '../../../src/operators/application-configuration';
import '../styles/administration.css';
import '../styles/ai-routing-workspace.css';
import '../styles/settings-panel.css';
import '../styles/operator-management.css';

export interface OperatorManagementProps { userEmail?: string; isAdmin?: boolean; canUse?: boolean }
const emptyGrant = (): api.ManagementGrant => ({ users: [], groups: [] });
const emptyPolicy = (): api.ManagementPolicy => ({ capabilities: [], resourceProfileId: null });
const sourceBytes = (value?: number) => value ?? api.DEFAULT_SOURCE_RESPONSE_BYTES;
const inferenceBytes = (value?: number) => value ?? api.DEFAULT_INFERENCE_REQUEST_BYTES;
const validInferenceBytes = (value?: number) => Number.isSafeInteger(inferenceBytes(value)) && inferenceBytes(value) >= 1;
const operationLimit = (value?: number) => value ?? api.DEFAULT_DISPATCHER_OPERATION_LIMIT;
const validOperationLimit = (value?: number) => Number.isSafeInteger(operationLimit(value)) && operationLimit(value) >= 1;
const submissionAttemptLimit = (value?: number) => value ?? api.DEFAULT_SUBMISSION_ATTEMPT_LIMIT;
const validSubmissionAttemptLimit = (value?: number) => Number.isSafeInteger(submissionAttemptLimit(value)) && submissionAttemptLimit(value) >= 1;
const DefaultReset: Component<{ label: string; onReset: () => void }> = props =>
  <button type="button" class="operator-reset-default" aria-label={`Reset ${props.label} to default`} title={`Reset ${props.label} to default`} onClick={props.onReset}>
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d={mdiAutorenew} fill="currentColor" /></svg>
  </button>;
const validSourceBytes = (value: number | undefined, ceiling: number) => Number.isSafeInteger(sourceBytes(value)) && sourceBytes(value) >= 1 && sourceBytes(value) <= ceiling;
const sourceResponseHelp = 'Includes the HTTP envelope: response body and headers. Does not change request, inference, final-output or SDK history limits.';
const RECOMMENDED_INFERENCE_REQUEST_BYTES = 1_048_576;
const SourceResponseField: Component<{ label: string; value?: number; max: number; help?: string; recommended?: number;
  blockedRecommendationHelp?: string; onChange: (value: number) => void }> = props => {
  const id = createUniqueId();
  return <div class="admin-form-field"><label for={id}>{props.label}</label><div class="operator-value-input"><input id={id} aria-label={props.label} aria-describedby={id + '-help'} type="number" required min="1" step="1" max={props.max}
    value={Number.isFinite(sourceBytes(props.value)) ? sourceBytes(props.value) : ''} onInput={event => props.onChange(event.currentTarget.valueAsNumber)} />
    <DefaultReset label={props.label} onReset={() => props.onChange(api.DEFAULT_SOURCE_RESPONSE_BYTES)} /></div>
    <small class="admin-help-text" id={id + '-help'}>{props.help ?? sourceResponseHelp} Current ceiling: {props.max} bytes.
      <Show when={props.recommended !== undefined}> Recommended: {props.recommended} bytes (1 MiB).
        <Show when={props.recommended! > props.max}> {props.blockedRecommendationHelp}</Show>
      </Show>
    </small>
  </div>;
};
const lines = (value: string) => [...new Set(value.split('\n').map(line => line.trim()).filter(Boolean))];
const name = (operator: api.ManagementSummary) => {
  if (operator.displayName) return operator.displayName;
  if (operator.profile === 'conductor' && operator.name === 'Conductor Review' && operator.repositoryId === 1380652764
    && operator.repositoryUrl === 'https://github.com/nikolanovoselec/codeflare-operator-conductor') return 'Pull Request Reviewer';
  return operator.name ?? operator.repositoryUrl ?? operator.id;
};
const category = (operator: api.ManagementSummary) => operator.profile === 'conductor' ? 'Conductor' : 'Dispatcher';
const releaseLabel = (release: api.ManagementRelease) => release.tagName ?? release.version ?? `GitHub release #${release.githubReleaseId}`;
const published = (date: string) => new Date(date).toLocaleString(undefined, { timeZone: 'UTC', timeZoneName: 'short' });
const releaseDisplay = (release: api.ManagementRelease) => `${releaseLabel(release)}${release.publishedAt ? ` · Published ${published(release.publishedAt)}` : ''}`;
const catalogInstallation = (operator: Exclude<api.ManagementSummary, { catalogOnly: true }>) => ({
  count: operator.installationCount && operator.installationCount > 1 ? `${operator.installationCount} configurations` : '',
  pin: operator.installedTagName ?? 'version details unavailable',
  published: operator.installedGithubReleaseId
    ? operator.installedPublishedAt ? `Published ${published(operator.installedPublishedAt)}` : 'Publication time unavailable'
    : '',
});
const ReleaseChoices: Component<{ label: string; releases: api.ManagementRelease[]; selected: string; onSelect: (id: string) => void }> = props =>
  <fieldset class="admin-area-list-compact"><legend>{props.label}</legend><For each={props.releases}>{item =>
    <label class="admin-toggle-field"><input type="radio" name={props.label} value={item.id} checked={props.selected === item.id} onChange={() => props.onSelect(item.id)} />
      <span class="admin-form-field"><strong>{releaseLabel(item)}</strong><small class="admin-help-text">{!item.tagName && !item.version ? 'Version unavailable · ' : ''}{item.publishedAt ? `Published ${published(item.publishedAt)}` : 'Publication time unavailable'} · {item.approved ? 'Approved' : 'Requires approval'}</small><Show when={item.description}><small class="admin-help-text">{item.description}</small></Show></span>
    </label>
  }</For></fieldset>;
const CatalogDisplayName: Component<{ detail: api.CatalogDetail; locked: boolean; children?: JSX.Element;
  perform: (action: () => Promise<unknown>, message: string, section: string) => Promise<void> }> = props => {
  const [draft, setDraft] = createSignal('');
  const current = () => name(props.detail.operator);
  createEffect(() => props.detail, detail => { setDraft(name(detail.operator)); });
  const valid = () => !props.locked && !!props.detail.catalog && !!draft().trim() && draft().trim().length <= 256 && draft().trim() !== current();
  function save() {
    const { operator, catalog } = props.detail;
    if (!catalog || !valid()) return;
    const command = { revision: operator.revision, controlsRevision: catalog.controlsRevision, displayName: draft().trim() };
    void props.perform(async () => {
      const saved = await api.setCatalogDisplayName(operator.id, command);
      if (saved.revision !== command.revision + 1) throw new Error('Unconfirmed display name');
    }, 'Catalog display name saved for all versions.', 'display-name');
  }
  return <form onSubmit={event => { event.preventDefault(); save(); }}>
    <label class="admin-form-field"><span>Catalog display name</span>
      <input type="text" required maxlength="256" value={draft()} disabled={props.locked} onInput={event => setDraft(event.currentTarget.value)} />
    </label>
    <p class="admin-help-text">Applies to all versions. Package and installation names stay the same.</p>
    <Show when={props.detail.operator.displayName && props.detail.operator.name}>{original =>
      <p class="admin-help-text">Package name: {original()}</p>}</Show>
    <button type="submit" class="admin-secondary-button" disabled={!valid()}>Save display name</button>
    {props.children}
  </form>;
};

function catalogMetadata(operator: api.ManagementSummary) {
  if ('catalogOnly' in operator) return <>
    <span class="operator-release-status" data-published={operator.publication && operator.publication.audience.mode !== 'nobody' ? 'true' : 'false'}>
      <Icon path={mdiEarth} size={16} aria-hidden="true" />
      {operator.withdrawal && (!operator.publication || operator.publication.audience.mode === 'nobody')
        ? 'Latest version not published' : catalogStatus(operator.publication)}
    </span>
  </>;
  const installation = catalogInstallation(operator);
  return <>
    <Show when={installation.count}><span>{installation.count}</span></Show>
    <Show when={operator.installedGithubReleaseId} fallback={<span>{operator.installationCount ? 'Configuration registered' : 'No version installed'}</span>}>
      <span class="operator-catalog-version">Installed <b>{installation.pin}</b></span>
    </Show>
    <Show when={installation.published}><span>{installation.published}</span></Show>
    <span class={`admin-status ${operator.enabled ? 'admin-status-enabled' : 'admin-status-disabled'}`}>{operator.enabled ? 'Enabled' : 'Disabled'}</span>
    <Show when={operator.publication !== undefined}><span>{operator.approved ? 'Approved' : 'Requires approval'} · {catalogStatus(operator.publication ?? null)}</span></Show>
  </>;
}
/** Links and pressed buttons retain native Tab and activation. Moving focus must not discard a draft. */
function navigateSections(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
    || !(event.currentTarget instanceof HTMLElement) || !(event.target instanceof HTMLElement)) return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href]:not([aria-disabled="true"]), button:enabled'));
  const index = controls.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = index + (event.key === 'ArrowRight' ? 1 : -1);
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1 : (next + controls.length) % controls.length;
  controls[target].focus();
}

/** One bounded catalog/detail flow. Authorization is exclusively enforced by the server. */
type Listing = NonNullable<api.ManagementSummary['listing']>;
const CatalogListingAction: Component<{ operator: api.ManagementSummary; snapshot: Listing; locked: boolean; busy: boolean;
  confirm: (snapshot: Listing) => void }> = props => {
  const [confirming, setConfirming] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  const restore = () => props.snapshot.action === 'restore';
  const shared = () => 'catalogOnly' in props.operator ? undefined : props.operator;
  const versions = () => `${props.snapshot.count} published ${props.snapshot.count === 1 ? 'version' : 'versions'}`;
  const effects = createUniqueId();
  return <>
    <button ref={trigger} type="button" class={`admin-secondary-button ${restore() ? 'operator-card-restore' : 'operator-card-remove'}`}
      aria-expanded={confirming() ? 'true' : 'false'} disabled={props.locked || confirming()} onClick={() => setConfirming(true)}>
      <Show when={!restore()} fallback="Restore listing"><Icon path={mdiDeleteOutline} size={16} aria-hidden="true" />Remove from Catalog</Show>
    </button>
    <Show when={confirming()}>
      <fieldset class="operator-withdrawal" data-restore={restore() ? 'true' : undefined} disabled={props.busy}>
        <legend>{restore() ? `Restore ${name(props.operator)} to the Catalog?` : `Remove ${name(props.operator)} from Catalog?`}</legend>
        <div id={effects} class="operator-listing-effects">
          <Show when={!restore()} fallback={<p>This restores the administrator listing only. It does not republish versions, enable configurations or change access or installations.</p>}>
            <p>Move this {shared() ? 'shared registration' : 'approved submission'} to Removed. Choose Show removed to find it again.</p>
            <Show when={props.snapshot.count > 0} fallback={<Show when={props.operator.profile === 'dispatcher'}><p>No versions are published to the Catalog.</p></Show>}>
              <p>Withdraw {versions()}. Users can no longer activate them or start new runs of those Catalog copies.</p>
            </Show>
            <p>Approvals, run history and private copies stay intact.</p>
          </Show>
          <Show when={shared()}>{registration => <>
            <Show when={registration().enabled} fallback={<p>Disabled configurations stay disabled.</p>}>
              <strong>Enabled shared automation can still run.</strong>
            </Show>
            <p>Shared configurations, schedules and permissions stay the same. Choose Manage to change them separately.</p>
          </>}</Show>
        </div>
        <div class="operator-actions">
          <button type="button" class="admin-secondary-button" ref={el => queueMicrotask(() => el.focus())}
            onClick={() => { setConfirming(false); queueMicrotask(() => trigger?.focus()); }}>Cancel</button>
          <button type="button" class={restore() ? 'admin-primary-button' : 'admin-secondary-button operator-card-remove'}
            disabled={props.locked} aria-describedby={effects} onClick={() => props.confirm(props.snapshot)}>
            {restore() ? 'Confirm restore' : 'Confirm removal'}</button>
        </div>
      </fieldset>
    </Show>
  </>;
};

const OperatorManagement: Component<OperatorManagementProps> = (props) => {
  const initial = () => new URL(window.location.href);
  const params = initial().searchParams;
  const [selected, setSelected] = createSignal(params.get('operator') ?? '');
  const initialInvocation = params.get('invoke') ?? '';
  const [invocationId, setInvocationId] = createSignal(initialInvocation);
  const [activityView, setActivityView] = createSignal(props.canUse !== false && (params.get('view') === 'activity' || !!initialInvocation));
  const [accessOpen, setAccessOpen] = createSignal(!!props.isAdmin && params.get('view') === 'permissions');
  const [submissions, setSubmissions] = createSignal(props.isAdmin && params.get('view') === 'submissions');
  const catalogFilters = (search: URLSearchParams) => ({ query: search.get('query') ?? '', cursor: search.get('cursor') ?? '',
    profile: search.get('profile') ?? '', state: search.get('state') ?? '', removed: props.isAdmin && search.get('removed') === '1' ? '1' : '' });
  const initialQuery = catalogFilters(params);
  const [query, setQuery] = createSignal<api.CatalogQuery>(initialQuery);
  const removed = () => query().removed === '1';
  const [search, setSearch] = createSignal(initialQuery.query);
  const [searchOpen, setSearchOpen] = createSignal(!!(initialQuery.query || initialQuery.profile || initialQuery.state));
  const [items, setItems] = createSignal<api.ManagementSummary[]>([]);
  const updates = createCatalogUpdates();
  const rowAction = (operator: api.ManagementSummary) => {
    if (!('catalogOnly' in operator)) return 'Manage';
    return updates.checking() !== operator.id && updates.result(operator)?.status === 'available' ? 'Review update' : 'Inspect';
  };
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [slowCatalog, setSlowCatalog] = createSignal(false);
  let inventoryRequest: AbortController | undefined;
  const [catalogError, setCatalogError] = createSignal<unknown>();
  const [detail, setDetail] = createSignal<api.CatalogDetail>();
  const registration = () => { const item = detail(); return item && 'installations' in item ? item : undefined; };
  const submitted = () => { const item = detail(); return props.isAdmin && item && !('installations' in item) ? item : undefined; };
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [detailError, setDetailError] = createSignal<unknown>();
  const [choices, setChoices] = createSignal<api.ManagementChoices>();
  const [choicesError, setChoicesError] = createSignal(false);
  const [registering, setRegistering] = createSignal(false);
  const notifications = createOperatorNotifications(() => !!props.isAdmin || props.canUse === true);
  const reviewCount = () => notifications.counts()?.submissions ?? 0;
  const activityCount = () => notifications.counts()?.runs ?? 0;
  const [busy, changeBusy] = createSignal(false);
  const setBusy = (value: boolean) => {
    if (!value && busy()) notifications.refresh();
    changeBusy(value);
  };
  const [recoveryPending, setRecoveryPending] = createSignal(false);
  const [stale, setStale] = createSignal(false);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [feedbackSection, setFeedbackSection] = createSignal('');
  const [repositoryUrl, setRepositoryUrl] = createSignal('');
  const [pat, setPat] = createSignal('');
  const [profile, setProfile] = createSignal<'conductor' | 'dispatcher'>('conductor');
  const initialEmail = untrack(() => props.userEmail);
  const [registrationManagers, setRegistrationManagers] = createSignal<api.ManagementGrant>({ users: initialEmail ? [initialEmail] : [], groups: [] });
  const [registrationInvokers, setRegistrationInvokers] = createSignal(emptyGrant());
  const [registrationPolicy, setRegistrationPolicy] = createSignal(emptyPolicy());
  let active = true;
  let listRequest = 0;
  let detailRequest = 0;
  let choicesRequest = 0;
  let heading: HTMLHeadingElement | undefined;
  let registerButton: HTMLButtonElement | undefined;
  let sourceInput: HTMLInputElement | undefined;
  let searchButton: HTMLButtonElement | undefined;
  let listingToggle: HTMLButtonElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelSearch = () => { if (searchTimer) clearTimeout(searchTimer); searchTimer = undefined; };
  const locked = () => busy() || recoveryPending() || stale() || detailLoading();
  const canRegister = () => !!choices() && !locked() && registrationPolicy().capabilities.length > 0
    && (profile() === 'dispatcher' ? validSourceBytes(registrationPolicy().sourceResponseBytes, sourceBytes(choices()?.ceiling.sourceResponseBytes)) : !!registrationPolicy().resourceProfileId)
    && !hasUnavailablePolicy(registrationPolicy(), choices()!.ceiling.capabilities,
      profile() === 'dispatcher' ? [] : choices()!.ceiling.resourceProfileIds);

  let sectionDirty = false;
  const setSectionDirty = (value: boolean) => { sectionDirty = value; };
  const navigatingBlocked = () => busy() || recoveryPending();
  const discard = createOperatorDiscard(navigatingBlocked, () => heading);
  const confirmSection = (leave: () => void) => {
    if (!sectionDirty) { leave(); return; }
    discard.ask(submissions() ? 'Leaving will discard your unsent feedback. No review decision will be sent.'
      : 'Leaving will discard your unsaved permissions and limits. Saved access will not change.', leave, restoreLocation);
  };
  // Keep the position of entries created here, so cancelling Back or Forward can
  // return to the same entry without overwriting the destination or saving drafts.
  let position = window.history.state?.operatorPosition ?? 0;
  let currentUrl = initial().href;
  function writeUrl(url: URL, push = true) {
    if (push) position++;
    window.history[push ? 'pushState' : 'replaceState']({ ...window.history.state, operatorPosition: position }, '', url);
    currentUrl = url.href;
  }
  function syncUrl(id: string, filters: api.CatalogQuery, push = true) {
    const url = new URL(window.location.href);
    url.searchParams.delete('realm');
    for (const key of ['query', 'cursor', 'profile', 'state', 'removed']) {
      const value = filters[key as keyof api.CatalogQuery];
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    if (id) url.searchParams.set('operator', id); else url.searchParams.delete('operator');
    writeUrl(url, push);
  }
  function changeQuery(filters: api.CatalogQuery, push = true) {
    setQuery(filters);
    syncUrl(selected(), filters, push);
  }
  function navigate(id: string) {
    if (recoveryPending()) return;
    updates.stop();
    cancelSearch(); setRegistering(false); setPat(''); setError(''); setNotice(''); setStale(false);
    const previous = selected();
    setSelected(id); syncUrl(id, query());
    queueMicrotask(() => {
      if (!active) return;
      const row = id ? null : document.getElementById(`operator-catalog-action-${previous}`);
      (row ?? heading)?.focus();
    });
  }
  const readLocation = () => {
    const url = initial();
    currentUrl = url.href;
    position = window.history.state?.operatorPosition ?? 0;
    updates.reset();
    setSelected(url.searchParams.get('operator') ?? '');
    const invoke = url.searchParams.get('invoke') ?? '';
    setInvocationId(invoke);
    setAccessOpen(!!props.isAdmin && url.searchParams.get('view') === 'permissions');
    setSubmissions(props.isAdmin && url.searchParams.get('view') === 'submissions');
    setActivityView(props.canUse !== false && (url.searchParams.get('view') === 'activity' || !!invoke));
    const filters = catalogFilters(url.searchParams);
    setQuery(filters);
    cancelSearch(); setSearch(filters.query); setSearchOpen(!!(filters.query || filters.profile || filters.state));
    setRegistering(false); setPat(''); setError(''); setNotice(''); setStale(false);
  };
  function restoreLocation() {
    // Back or Forward may have moved the browser even during a link confirmation.
    if (initial().href === currentUrl) return;
    const delta = position - (window.history.state?.operatorPosition ?? 0);
    if (delta) window.history.go(delta);
    else writeUrl(new URL(currentUrl));
  }
  const popstate = () => {
    if (initial().href === currentUrl || discard.opened()) return;
    if (navigatingBlocked()) { restoreLocation(); return; }
    confirmSection(readLocation);
  };
  onSettled(() => {
    window.addEventListener('popstate', popstate);
    return () => { active = false; cancelSearch(); setPat(''); window.removeEventListener('popstate', popstate); };
  });
  const stopInventory = () => { ++listRequest; inventoryRequest?.abort(); inventoryRequest = undefined; };
  onCleanup(stopInventory);
  async function loadCatalog(filter: api.CatalogQuery, refreshedOperator?: string) {
    updates.reset(refreshedOperator);
    stopInventory();
    const sequence = listRequest;
    const request = new AbortController();
    inventoryRequest = request;
    setSlowCatalog(false); setLoading(true); setCatalogError(undefined); setItems([]); setCursor(null);
    const timer = setTimeout(() => { if (sequence === listRequest) setSlowCatalog(true); }, 1500);
    try {
      const result = await api.listManagedOperators(filter, request.signal);
      if (!active || sequence !== listRequest) return false;
      setItems(result.items); setCursor(result.cursor);
      return true;
    } catch (cause) { if (active && sequence === listRequest) setCatalogError(cause); return false; }
    finally {
      clearTimeout(timer);
      if (active && sequence === listRequest) { inventoryRequest = undefined; setLoading(false); }
    }
  }
  async function loadDetail(id: string, clear = false) {
    const sequence = ++detailRequest;
    if (!id) { setDetail(undefined); setDetailLoading(false); return true; }
    if (clear) setDetail(undefined);
    setDetailLoading(true); setDetailError(undefined);
    try {
      const getDetail = props.isAdmin ? api.getCatalogOperator : api.getManagedOperator;
      const result = await getDetail(id);
      if (active && sequence === detailRequest) setDetail(result);
      return true;
    } catch (cause) {
      if (active && sequence === detailRequest) { setDetail(undefined); setDetailError(cause); }
      return false;
    } finally { if (active && sequence === detailRequest) setDetailLoading(false); }
  }
  async function loadChoices() {
    const sequence = ++choicesRequest;
    try {
      const value = await api.getManagementChoices();
      if (active && sequence === choicesRequest) { setChoices(value); setChoicesError(false); }
    } catch { if (active && sequence === choicesRequest) { setChoices(undefined); setChoicesError(true); } }
  }
  // The inventory has its own authorization. Only an editor needs the directory and
  // setup preview. Non-admin managers also need choices for legacy registration rights.
  const catalogVisible = () => !activityView() && !submissions() && !accessOpen();
  const needsChoices = () => !!submissions() || catalogVisible() && (!props.isAdmin || !!selected() || registering());
  createEffect(needsChoices, needed => {
    if (!needed) { choicesRequest++; setChoices(undefined); setChoicesError(false); }
    else void loadChoices();
  });
  createEffect(() => catalogVisible() ? query() : null, filters => {
    if (filters) void loadCatalog({ ...filters }); else stopInventory();
  });
  createEffect(() => catalogVisible() ? selected() : null, id => { if (id !== null) void loadDetail(id, true); });
  async function refresh() {
    const [catalog, current] = await Promise.all([loadCatalog(query(), selected()), loadDetail(selected()), needsChoices() && loadChoices()]);
    if (active && catalog && current) { setStale(false); setError(''); }
  }
  async function perform(action: () => Promise<unknown>, message: string, section = '') {
    if (locked()) return;
    setFeedbackSection(section);
    setBusy(true); setError(''); setNotice('');
    try {
      await action();
      if (active) { setNotice(message); await refresh(); }
    } catch (cause) {
      if (active) {
        if (section === 'catalog-update') updates.reset(selected());
        setError(section === 'operator-capabilities' && cause instanceof ApiError && cause.status === 400
          ? 'Operator capabilities must fit current Environment limits. Refresh and review before trying again.'
          : section === 'catalog-update' ? catalogUpdateFailure(cause, true) : failure(cause, true)); setStale(true);
        if (denied(cause)) { setDetail(undefined); setDetailError(cause); setCatalogError(cause); setItems([]); setRegistering(false); }
      }
    } finally { if (active) { setPat(''); setBusy(false); } }
  }
  const feedback = (section: string): JSX.Element => <Show when={feedbackSection() === section}>
    <Show when={busy()}><p role="status" class="operator-message">Saving and reconciling current state…</p></Show>
    <Show when={error()}><div class="operator-message" role="alert" aria-atomic="true"><p class="admin-help-text">{error()}</p>
      <button class="admin-secondary-button" disabled={busy()} onClick={() => void refresh()}>Refresh current state</button></div></Show>
    <Show when={notice()}><p role="status" class="operator-message" data-state="saved">{notice()}</p></Show>
  </Show>;
  const filter = (key: keyof api.CatalogQuery, value: string) => { changeQuery({ ...query(), [key]: value, cursor: '' }, false); };
  const typeSearch = (value: string) => {
    setSearch(value); cancelSearch();
    searchTimer = setTimeout(() => { searchTimer = undefined; if (!selected() && !activityView()) filter('query', value.trim()); }, 250);
  };
  const toggleSearch = () => {
    cancelSearch();
    if (searchOpen()) {
      setSearchOpen(false); setSearch(''); changeQuery({ removed: query().removed }, false);
      searchButton?.focus();
    } else { setSearchOpen(true); queueMicrotask(() => searchInput?.focus()); }
  };
  const toggleRemoved = () => {
    if (!props.isAdmin || navigatingBlocked()) return;
    cancelSearch(); setNotice('');
    changeQuery({ ...query(), query: search().trim(), removed: removed() ? '' : '1', cursor: '' });
  };
  async function changeListing(operator: api.ManagementSummary, command: Listing) {
    if (!props.isAdmin || locked()) return;
    const message = command.action === 'remove' ? `${name(operator)} removed from the Catalog. Choose Show removed to manage or restore it.`
      : `${name(operator)} restored to the Catalog. Publication and installation settings are unchanged.`;
    await perform(() => api.setCatalogListing(operator.id, command), message);
    if (active && !stale()) queueMicrotask(() => listingToggle?.focus());
  }
  const register = () => { setRegistering(true); setPat(''); queueMicrotask(() => sourceInput?.focus()); };
  const closeRegistration = () => { setRegistering(false); setPat(''); queueMicrotask(() => registerButton?.focus()); };
  const showInvocation = (event: MouseEvent, id: string) => {
    if (recoveryPending()) { event.preventDefault(); return; }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const url = new URL((event.currentTarget as HTMLAnchorElement).href);
    writeUrl(url);
    setInvocationId(id); setActivityView(true); setSelected('');
  };
  const showSection = (event: MouseEvent, view: 'activity' | 'permissions' | 'submissions' | 'catalog') => {
    if (navigatingBlocked()) { event.preventDefault(); return; }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (view === 'permissions' && accessOpen() || view === 'submissions' && submissions()) return;
    confirmSection(() => {
      updates.reset();
      cancelSearch(); setActivityView(view === 'activity'); setSubmissions(view === 'submissions'); setAccessOpen(view === 'permissions');
      setSelected(''); setInvocationId(''); setRegistering(false); setPat('');
      if (view === 'catalog') {
        setQuery({ query: '', cursor: '', profile: '', state: '' });
        setSearch('');
      }
      const url = initial();
      url.search = view === 'catalog' ? '' : `?view=${view}`;
      writeUrl(url);
    });
  };

  const navigationLocked = (): 'true' | undefined => busy() || recoveryPending() ? 'true' : undefined;
  return <div class={['operator-management', { 'is-embedded': props.isAdmin }]} role={props.isAdmin ? undefined : 'main'}>
    <div class="admin-page">
      <header class="admin-page-header">
        <div class="operator-tour-heading"><h1 ref={heading} tabindex="-1">Operators</h1><OperatorTourButton disabled={busy()} /></div>
        <nav class="operator-sections" aria-label="Operators navigation" onKeyDown={navigateSections}><Show when={!props.isAdmin}><a href="/app">Back to workspace</a></Show>
          <Show when={props.isAdmin}><a href="/operators?view=permissions" aria-disabled={navigationLocked()}
            aria-current={accessOpen() ? 'page' : undefined} onClick={event => showSection(event, 'permissions')}>Access &amp; Permissions</a></Show>
          <a href="/operators" aria-disabled={navigationLocked()} aria-current={catalogVisible() ? 'page' : undefined} onClick={event => showSection(event, 'catalog')}>Catalog</a>
          <Show when={props.isAdmin}><a href="/operators?view=submissions" aria-disabled={navigationLocked()}
            aria-description={notificationDescription(reviewCount())} aria-current={submissions() ? 'page' : undefined}
            onClick={event => showSection(event, 'submissions')}>Submissions<OperatorBadge count={reviewCount()} /></a></Show>
          <Show when={props.canUse !== false}><a href="/operators?view=activity" aria-disabled={navigationLocked()}
            aria-description={notificationDescription(activityCount())} aria-current={activityView() && !accessOpen() && !submissions() ? 'page' : undefined}
            onClick={event => showSection(event, 'activity')}>My activity<OperatorBadge count={activityCount()} /></a></Show>
        </nav>
      </header>
      <discard.Dialog />
      <Show when={!props.isAdmin || !accessOpen()} fallback={<ManagementAccessPanel pending={setBusy} dirty={setSectionDirty} />}>
      <Show when={!props.isAdmin || !submissions()} fallback={<OperatorSubmissions Picker={GrantFields} choices={choices()} dirty={setSectionDirty}
        choicesError={choicesError()} retryChoices={loadChoices} busy={busy()} setBusy={setBusy} />}>
      <Show when={!activityView()} fallback={<OperatorManagementActivity notifications={notifications} installationId={invocationId() || undefined} onBackToCatalog={event => showSection(event, 'catalog')} />}>
      {feedback('')}
      <Show when={choicesError() && !catalogError()}><p role="alert" class="operator-message">Identity choices and limits are unavailable. <a href="/admin/environment/access">Manage identities in Environment</a> or <button type="button" class="admin-secondary-button" onClick={() => void loadChoices()}>Retry choices</button>.</p></Show>
      <Show when={!selected()} fallback={<>
        <button class="admin-secondary-button" disabled={busy() || recoveryPending()} onClick={() => navigate('')}>Back to catalog</button>
        <Show when={detailLoading()}><p class="admin-status-text" role="status">Loading operator details…</p></Show>
        <Show when={detailError()}><div role="alert" class="operator-message"><p class="admin-help-text">{failure(detailError())}</p>
          <button class="admin-secondary-button" disabled={busy()} onClick={() => void refresh()}>Retry details</button></div></Show>
        <Show when={props.isAdmin && detail()?.operator.catalogRemoved}>
          <p class="operator-message">Removed from the Catalog. To list it again, choose Show removed in the Catalog, then Restore listing.</p>
        </Show>
        <Show when={submitted()}>{value => <>
          <section class="admin-panel operator-panel" aria-label="Operator overview">
            <div class="operator-identity"><h2>{name(value().operator)}</h2><span class="settings-beta-badge operator-type-pill">Dispatcher</span></div>
            <p class="admin-help-text">{value().operator.catalogRemoved ? 'Restore the listing before choosing an audience.'
              : 'Approved submission. Choose an audience separately for each version.'}</p>
            <OperatorCatalogUpdates detail={value()} updates={updates} locked={locked()} perform={perform} refresh={refresh}>
              {feedback('catalog-update')}
            </OperatorCatalogUpdates>
            <CatalogDisplayName detail={value()} locked={locked()} perform={perform}>{feedback('display-name')}</CatalogDisplayName>
          </section>
          <OperatorPublication Picker={GrantFields} detail={value()} choices={value().operator.catalogRemoved ? undefined : choices()} locked={locked()} perform={perform}>
            {feedback('publication')}
          </OperatorPublication>
        </>}</Show>
        <Show when={registration()}>{value => <OperatorDetail detail={value()} choices={choices()} isAdmin={props.isAdmin} locked={locked()} recoveryPending={setRecoveryPending} perform={perform} feedback={feedback} onInvoke={showInvocation} />}</Show>
      </>}>
        <section class="admin-panel operator-panel" aria-label="Operator catalog">
          <div class="operator-section-heading"><h2>{removed() ? 'Removed operators' : 'Available operators'}</h2>
            <Show when={props.isAdmin}><button ref={listingToggle} data-tour="operator-listing" type="button" class="admin-secondary-button" disabled={navigatingBlocked()}
              onClick={toggleRemoved}>{removed() ? 'Show listed' : 'Show removed'}</button></Show>
            <div class="operator-actions">
              <button ref={searchButton} type="button" class="admin-icon-button" aria-label="Search operators" title="Search operators" aria-controls="operator-search" aria-expanded={searchOpen() ? 'true' : 'false'} onClick={toggleSearch}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={mdiLayersSearch} /></svg></button>
              <Show when={!removed() && !denied(catalogError()) && choices()?.canRegister !== false}><button ref={registerButton} data-tour="operator-register" class="admin-primary-button" disabled={busy()} onClick={register}>Register operator</button></Show>
            </div>
          </div>
          <p>{removed() ? 'Enabled shared automation can still run. Manage it here or restore the listing without republishing any version.'
            : props.isAdmin ? 'Manage shared registrations or inspect approved submissions. Each version has its own audience.'
            : 'Choose a verified operator. Installing a version does not enable new runs.'}</p>
          <Show when={searchOpen()}><div id="operator-search" class="admin-form-grid">
            <label class="admin-form-field"><span>Search operators</span><input ref={searchInput} type="search" maxlength="256" value={search()} onInput={event => typeSearch(event.currentTarget.value)}
              onKeyDown={event => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); toggleSearch(); } }} /></label>
            <label class="admin-form-field"><span>Category</span><select data-tour="operator-category" value={query().profile ?? ''} onChange={event => filter('profile', event.currentTarget.value)}>
              <option value="">All categories</option><option value="conductor">Conductor</option><option value="dispatcher">Dispatcher</option></select></label>
            <label class="admin-form-field"><span>Status</span><select data-tour="operator-state" value={query().state ?? ''} onChange={event => filter('state', event.currentTarget.value)}>
              <option value="">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select></label>
          </div></Show>
          <Show when={loading()}>
            <div class="operator-activity-state" role="status"><strong>Loading Operators…</strong>
              <Show when={slowCatalog()}><p>This is taking longer than usual. You can switch sections while the Catalog loads.</p></Show>
            </div>
            <Show when={slowCatalog()}><div class="operator-catalog-placeholders" aria-hidden="true"><div /><div /></div></Show>
          </Show>
          <Show when={catalogError()}><div role="alert" class="operator-activity-state operator-message"><p class="admin-help-text">{failure(catalogError())}</p>
            <button class="admin-secondary-button" onClick={() => void refresh()}>Retry catalog</button>
            <Show when={denied(catalogError()) && !isCloudflareChallenge(catalogError())}><a href="/auth/logout" rel="external">Sign in again</a></Show></div></Show>
          <Show when={!loading() && !catalogError()}>
            <Show when={items().length} fallback={<p role="status" class="operator-activity-state">No operators match this catalog view.</p>}>
              <Show when={props.isAdmin}><CatalogUpdateChecks items={items()} updates={updates} locked={locked()} refresh={refresh} /></Show>
              <ul class="operator-card-list"><For each={items()}>{operator => <li>
                <article class="operator-card" aria-label={name(operator)}>
                  <OperatorCardTitle name={name(operator)} profile={operator.profile}>
                    {'catalogOnly' in operator ? `Approved submission · ${operator.version}` : props.isAdmin ? 'Shared registration' : category(operator)}
                  </OperatorCardTitle>
                  <div class="operator-catalog-meta">
                    {catalogMetadata(operator)}
                    <Show when={props.isAdmin && operator.withdrawal}>{snapshot =>
                      <span>{snapshot().count} published {snapshot().count === 1 ? 'version' : 'versions'}</span>}
                    </Show>
                  </div>
                  <Show when={operator.description || !operator.name}>
                    <p>{operator.description || 'Open this operator to review its verified versions and purpose.'}</p>
                  </Show>
                  <Show when={props.isAdmin}><CatalogUpdateStatus operator={operator} updates={updates} /></Show>
                  <footer class="operator-card-actions">
                    <Show when={props.isAdmin && operator.listing}>{snapshot => <CatalogListingAction operator={operator}
                      snapshot={snapshot()} busy={busy()} locked={locked()} confirm={command => void changeListing(operator, command)} />}</Show>
                    <button id={`operator-catalog-action-${operator.id}`} class={rowAction(operator) === 'Review update' ? 'admin-primary-button' : 'admin-secondary-button operator-card-open'}
                      disabled={busy()} aria-label={`${rowAction(operator)} ${name(operator)}`} onClick={() => navigate(operator.id)}>
                      <Show when={rowAction(operator) === 'Manage'}><Icon path={mdiCogOutline} size={16} aria-hidden="true" /></Show>
                      {rowAction(operator)}
                      <Show when={rowAction(operator) !== 'Manage'}><Icon path={mdiChevronRight} size={16} aria-hidden="true" /></Show>
                    </button>
                  </footer>
                </article>
              </li>}</For></ul>
            </Show>
            <Show when={query().cursor || cursor()}><nav class="operator-actions" aria-label="Catalog pages"><Show when={query().cursor}>
              <button class="admin-secondary-button" onClick={() => { changeQuery({ ...query(), cursor: '' }); }}>First page</button></Show>
              <Show when={cursor()}><button class="admin-secondary-button" onClick={() => { changeQuery({ ...query(), cursor: cursor()! }); }}>Next page</button></Show>
              <span>Up to 50 permitted operators per page</span></nav></Show>
          </Show>
        </section>
        <Show when={registering() && !denied(catalogError())}>
          <section class="admin-panel operator-panel" aria-label="Register operator"><h2>Register an operator</h2>
            <p class="admin-help-text">Use a canonical GitHub repository URL and a repository-read PAT. The credential is acquisition-only and never returned. Registration does not approve or enable a release.</p>
            <form onSubmit={event => { event.preventDefault(); if (!canRegister()) return; void perform(async () => {
              const credential = pat(); setPat('');
              const created = await api.registerManagedOperator({ repositoryUrl: repositoryUrl().trim(), githubPat: credential,
                profile: profile(), managers: registrationManagers(), invokers: registrationInvokers(), policy: registrationPolicy() });
              if (active) { setRegistering(false); setSelected(created.id); syncUrl(created.id, query()); }
            }, 'Operator source registered. Discover a release to install.'); }}>
              <fieldset disabled={locked()}><div class="admin-form-grid">
                <label class="admin-form-field"><span>GitHub repository URL</span><input ref={sourceInput} type="url" required maxlength="2048" placeholder="https://github.com/owner/repository" value={repositoryUrl()} onInput={event => setRepositoryUrl(event.currentTarget.value)} /></label>
                <label class="admin-form-field"><span>Repository-read PAT</span><input type="password" required maxlength="16384" autocomplete="new-password" value={pat()} onInput={event => setPat(event.currentTarget.value)} /></label>
                <label class="admin-form-field"><span>Operator profile</span><select value={profile()} onChange={event => { setProfile(event.currentTarget.value as 'conductor' | 'dispatcher'); setRegistrationPolicy(emptyPolicy()); }}><option value="conductor">Conductor</option><option value="dispatcher">Dispatcher</option></select></label>
              </div>
              <Show when={choices()?.unresolvedGroups.length}><p class="admin-status-text" role="status">Unverified configured groups cannot be assigned: {choices()!.unresolvedGroups.join(', ')}. Saved assignments remain until removed.</p></Show>
              <GrantFields title="Initial manager" value={registrationManagers()} choices={choices()} onChange={setRegistrationManagers} />
              <GrantFields title="Initial invoker" value={registrationInvokers()} choices={choices()} onChange={setRegistrationInvokers} />
              <PolicyFields title="Operator" profile={profile()} routes={choices()?.managedRoutes} value={registrationPolicy()} sourceResponseMax={sourceBytes(choices()?.ceiling.sourceResponseBytes)} capabilities={choices()?.ceiling.capabilities ?? []} profiles={profile() === 'dispatcher' ? [] : choices()?.ceiling.resourceProfileIds ?? []} onChange={setRegistrationPolicy} />
              <p class="admin-help-text">Select initial capabilities and scope within Environment limits. Operator capabilities can be edited later; changing them disables enabled installations until explicitly re-enabled.</p>
              </fieldset>
              <div class="operator-actions">
                <button class="admin-primary-button" type="submit" disabled={!canRegister()}>Register source</button>
                <button class="admin-secondary-button" type="button" disabled={busy()} onClick={closeRegistration}>Cancel registration</button>
              </div>
            </form>
          </section>
        </Show>

      </Show>
      </Show>
      </Show>
      </Show>
    </div>
  </div>;
};

const LineField: Component<{ label: string; values: string[]; onChange: (values: string[]) => void; hint: string }> = props => {
  const [draft, setDraft] = createSignal('');
  createEffect(() => props.values.join('\n'), value => {
    if (lines(untrack(draft)).join('\n') !== value) setDraft(value);
  });
  return <label class="admin-form-field"><span>{props.label}</span><textarea aria-label={props.label} rows="3" maxlength="32768" value={draft()} onInput={event => {
    const value = event.currentTarget.value; setDraft(value);
    const entries = lines(value);
    props.onChange(entries);
  }} /><small class="admin-help-text">{props.hint}</small></label>;
};
function hasUnavailablePolicy(value: api.ManagementPolicy, capabilities: string[], profiles: string[]): boolean {
  return value.capabilities.some(capability => !capabilities.includes(capability))
    || (value.resourceProfileId !== null && !profiles.includes(value.resourceProfileId));
}
const capabilityHelp: Record<string, string> = {
  session: 'Use an authorized session within its selected scope.',
  pi: 'Run the installed coding-agent interface within an authorized session.',
  storage: 'Use authorized, scoped storage.',
  'catalog-review': 'Allow assigned managers to delegate approval or escalation on a personal Catalog schedule. No publication or installation.',
  inference: 'Use the invoking person’s permitted inference route.',
  fetch: 'Make parent-mediated requests allowed by the current human and operator policies; not unrestricted network access.',
};
const GrantFields: AudiencePicker = props => <fieldset class="operator-fields operator-audience-card"><legend>{props.title}</legend>
  <Show when={props.title === 'Managers'}><p class="admin-help-text">Can install versions and change settings. Cannot run the operator without a separate runner grant.</p></Show>
  <Show when={props.title === 'Runners'}><p class="admin-help-text">Can start this operator with their own authorization. Cannot change its settings.</p></Show>
  <OperatorGrantPicker value={props.value} choices={props.choices} onChange={props.onChange} />
</fieldset>;

const OperatorSwitch: Component<{ label: string; name?: string; help?: string; checked: boolean; disabled?: boolean;
  onChange: (checked: boolean) => void }> = props => {
  const helpId = createUniqueId();
  return <div class="operator-toggle-field operator-policy-switch">
    <label class="operator-automatic-field">
      <span>{props.label}</span>
      <input type="checkbox" role="switch" aria-label={props.name ?? props.label} aria-describedby={props.help ? helpId : undefined}
        checked={props.checked} disabled={props.disabled} onChange={event => {
          const input = event.currentTarget;
          props.onChange(input.checked);
          // Server-owned choices remain at the confirmed value while saving.
          if (input.checked !== props.checked) input.checked = props.checked;
        }} />
    </label>
    <Show when={props.help}><small id={helpId} class="admin-help-text">{props.help}</small></Show>
  </div>;
};

const ActionChoices: Component<{ choices: string[]; value: string[]; onChange: (value: string[]) => void }> = props => {
  const remove = (item: string) => props.onChange(props.value.filter(value => value !== item));
  return <div class="operator-switches">
    <For each={props.choices}>{item =>
      <OperatorSwitch label={capabilityTitle[item] ?? item} help={capabilityHelp[item] ?? 'Restricted operator action'}
        checked={props.value.includes(item)} onChange={checked => checked ? props.onChange([...props.value, item]) : remove(item)} />
    }</For>
    <For each={props.value.filter(item => !props.choices.includes(item))}>{item =>
      <OperatorSwitch label={`${item} · unavailable`} help="Remove before saving." checked onChange={() => remove(item)} />
    }</For>
  </div>;
};

const InferencePolicyFields: Component<{ title: string; value: api.ManagementPolicy['inference']; ceiling?: api.ManagementPolicy; dispatcher?: boolean;
  routes?: api.ManagementChoices['managedRoutes']; onChange: (value: NonNullable<api.ManagementPolicy['inference']>) => void }> = props => {
  const current = (): NonNullable<api.ManagementPolicy['inference']> => props.value ?? {
    allowedSources: ['managed'], routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null, inheritUserDefaults: false,
  };
  const sources = (): Array<'managed' | 'pi-native'> => current().allowedSources ?? ['managed'];
  const allowedSources = () => props.ceiling ? props.ceiling.inference?.allowedSources ?? ['managed'] : ['managed', 'pi-native'];
  return <fieldset class="operator-fields"><legend>{props.title} inference restrictions</legend>
    <p class="admin-help-text">Native Pi requires explicit approval in both the operator and installation policies, plus the execution owner's current personal-provider permission. A human default or reasoning override is not approval. Saving a change disables new runs until explicitly re-enabled.</p>
    <div class="operator-switches"><For each={['managed', 'pi-native'] as const}>{source =>
      <OperatorSwitch label={source === 'pi-native' ? 'Approve Pi-native owner profile' : 'Allow managed inference'}
        name={`${props.title} ${source === 'pi-native' ? 'approve Pi-native source' : 'allow managed source'}`}
        checked={sources().includes(source)} disabled={!allowedSources().includes(source) && !sources().includes(source)}
        onChange={checked => props.onChange({ ...current(), allowedSources: checked
          ? [...sources(), source] : sources().filter(value => value !== source) })} />
    }</For></div>
    <Show when={sources().includes('managed')}><div class="admin-form-field"><span>Allowed Gateway routes</span>
      <small class="admin-help-text">{props.dispatcher ? 'Without custom restrictions, managed inference uses the owner’s eligible default. With restrictions, an empty route list denies all Gateway routes. Approval never selects a model.' : 'Approve routes explicitly before choosing an installation default. Approval alone does not select a model or enable runs.'}</small>
      <div class="operator-switches"><For each={props.routes ?? []}>{route =>
        <OperatorSwitch label={route.label} name={`${props.title} allow Gateway route ${route.label}`} checked={current().routeIds.includes(route.id)}
          disabled={!!props.ceiling && (!props.dispatcher || !!props.ceiling.inference) && !props.ceiling.inference?.routeIds.includes(route.id) && !current().routeIds.includes(route.id)}
          onChange={checked => props.onChange({ ...current(), routeIds: checked
            ? [...current().routeIds, route.id] : current().routeIds.filter(id => id !== route.id),
            defaultRouteId: !checked && current().defaultRouteId === route.id ? null : current().defaultRouteId })} />
      }</For><For each={current().routeIds.filter(id => !props.routes?.some(route => route.id === id))}>{id =>
        <OperatorSwitch label={`${id} · unavailable, retained`} checked name={`${props.title} remove unavailable Gateway route ${id}`}
          onChange={() => props.onChange({ ...current(), routeIds: current().routeIds.filter(value => value !== id),
            defaultRouteId: current().defaultRouteId === id ? null : current().defaultRouteId })} />
      }</For></div>
    </div></Show>
    <Show when={props.value && (!props.dispatcher || sources().includes('managed'))}><div class="admin-form-field"><span>Allowed reasoning levels</span>
      <small class="admin-help-text">{props.dispatcher ? 'These restrictions apply only to explicit AI Gateway reasoning levels. Provider default is distinct from Off. Native Pi uses your synced reasoning.' : 'Choose explicitly; an empty list permits no native reasoning level. Provider/model support is checked before execution. Existing managed routes, defaults and inheritance are retained.'}</small>
      <div class="operator-switches"><For each={api.piReasoningLevels}>{level =>
        <OperatorSwitch label={level.charAt(0).toUpperCase() + level.slice(1)} name={`${props.title} allow ${level} reasoning`}
          checked={current().reasoningLevels.includes(level)}
          disabled={!!props.ceiling?.inference && !props.ceiling.inference.reasoningLevels.includes(level) && !current().reasoningLevels.includes(level)}
          onChange={checked => props.onChange({ ...current(), reasoningLevels: checked
            ? [...current().reasoningLevels, level] : current().reasoningLevels.filter(value => value !== level),
            defaultReasoningLevel: !checked && current().defaultReasoningLevel === level ? null : current().defaultReasoningLevel })} />
      }</For></div>
    </div></Show>
  </fieldset>;
};
const PolicyFields: Component<{ title: string; profile: 'conductor' | 'dispatcher'; value: api.ManagementPolicy; capabilities: string[]; profiles: string[]; sourceResponseMax: number;
  inferenceCeiling?: api.ManagementPolicy; routes?: api.ManagementChoices['managedRoutes']; onChange: (value: api.ManagementPolicy) => void }> = props => <fieldset class="operator-fields"><legend>{props.title === 'Operator' ? 'Operator actions and scope' : 'Installation restrictions'}</legend>
  <div class="admin-form-grid"><div class="admin-form-field"><span>Allowed actions</span>
    <ActionChoices choices={props.capabilities} value={props.value.capabilities} onChange={capabilities => props.onChange({ ...props.value, capabilities })} />
  </div>
    <Show when={props.profile === 'dispatcher'}><SourceResponseField label={props.title === 'Operator' ? 'Operator source-response ceiling (bytes)' : 'Installation source-response allowance (bytes)'}
      value={props.value.sourceResponseBytes} max={props.sourceResponseMax} recommended={api.DEFAULT_SOURCE_RESPONSE_BYTES}
      help={props.title === 'Operator'
        ? 'Maximum external response (body + headers) any installation may allow. Sets the operator-wide ceiling; installation allowances may be lower.'
        : 'Maximum external response (body + headers) this installation may read. Tune this first for a confirmed source-response size failure; it cannot exceed the operator ceiling.'}
      blockedRecommendationHelp={props.title === 'Operator'
        ? 'An administrator must first raise the Environment source-response ceiling to use 1 MiB.'
        : 'First raise and save the operator ceiling within the Environment maximum to use 1 MiB.'}
      onChange={value => props.onChange({ ...props.value, sourceResponseBytes: value })} /></Show>
    <Show when={props.profile === 'conductor'}>
      <label class="admin-form-field"><span>Session and storage scope</span><select aria-label={`${props.title} resource profile`} value={props.value.resourceProfileId ?? ''} onChange={event => props.onChange({ ...props.value, resourceProfileId: event.currentTarget.value || null })}>
        <option value="">None</option><For each={props.profiles}>{id => <option value={id}>{id}</option>}</For>
        <Show when={props.value.resourceProfileId && !props.profiles.includes(props.value.resourceProfileId)}><option value={props.value.resourceProfileId ?? ''} disabled>{props.value.resourceProfileId} · unavailable, retained</option></Show>
      </select><small class="admin-help-text">The <a href="/admin/environment/access">Environment allowlist</a> permits scope IDs; this installation narrows access to the selected ID. Runtime constructs the restricted session. Adding an ID does not provision a profile.</small>
      <Show when={!props.profiles.length}><small class="admin-help-text">No scope ID is eligible under current Environment and operator limits. A saved unavailable value is retained unless explicitly changed.</small></Show></label>
    </Show></div>
  <InferencePolicyFields title={props.title} value={props.value.inference} ceiling={props.inferenceCeiling} routes={props.routes} dispatcher={props.profile === 'dispatcher'}
    onChange={inference => props.onChange({ ...props.value, inference })} />
</fieldset>;

// Set up the effect in the select's owning JSX scope, not the unowned ref callback.
function syncSelection(value: () => string, options: () => readonly unknown[]) {
  let select: HTMLSelectElement | undefined;
  createEffect(() => ({ value: value(), options: options() }), next => {
    if (select?.isConnected) select.value = next.value;
  });
  return (element: HTMLSelectElement) => { select = element; };
}

const OperatorDetail: Component<{ detail: api.ManagementDetail; choices?: api.ManagementChoices; isAdmin?: boolean; locked: boolean;
  recoveryPending: (pending: boolean) => void;
  perform: (action: () => Promise<unknown>, message: string, section?: string) => Promise<void>;
  feedback: (section: string) => JSX.Element; onInvoke: (event: MouseEvent, id: string) => void }> = props => {
  const [section, setSection] = createSignal<'installed' | 'versions' | 'permissions'>('installed');
  const [managers, setManagers] = createSignal(emptyGrant());
  const [invokers, setInvokers] = createSignal(emptyGrant());
  const [installationId, setInstallationId] = createSignal('');
  const [releaseId, setReleaseId] = createSignal('');
  const [installOpen, setInstallOpen] = createSignal(false);
  const [policy, setPolicy] = createSignal(emptyPolicy());
  const [manualInference, setManualInference] = createSignal<api.ManualInference>();
  const [inferenceLoading, setInferenceLoading] = createSignal(false);
  let inferenceRequest = 0;
  let inferenceActive = true;
  onCleanup(() => { inferenceActive = false; });
  const [managedSelectionEdited, setManagedSelectionEdited] = createSignal(false);
  const [operatorCapabilities, setOperatorCapabilities] = createSignal<string[]>([]);
  const [operatorInference, setOperatorInference] = createSignal<api.ManagementPolicy['inference']>();
  const [operatorSourceResponseBytes, setOperatorSourceResponseBytes] = createSignal<number>();
  const [operatorInferenceRequestBytes, setOperatorInferenceRequestBytes] = createSignal<number>();
  const [operatorOperationLimit, setOperatorOperationLimit] = createSignal<number>();
  const [operatorSubmissionAttemptLimit, setOperatorSubmissionAttemptLimit] = createSignal<number>();
  const [operatorCapacities, setOperatorCapacities] = createSignal<api.DispatcherCapacityPolicy>({});
  const [operatorLoggingEnabled, setOperatorLoggingEnabled] = createSignal(true);
  const [piReasoningOverride, setPiReasoningOverride] = createSignal<api.PiReasoningLevel | undefined>();
  const inferenceFieldId = createUniqueId();
  const operationFieldId = createUniqueId();
  const submissionAttemptFieldId = createUniqueId();
  const [sourceUrl, setSourceUrl] = createSignal('');
  const [sourcePat, setSourcePat] = createSignal('');
  const assessmentUrl = () => `/operators?${new URLSearchParams({ invoke: installation()!.id })}`;
  createEffect(() => props.detail, detail => {
    setManagers(detail.grants.managers); setInvokers(detail.grants.invokers);
    setOperatorCapabilities(detail.operator.policy.capabilities);
    setOperatorInference(detail.operator.policy.inference);
    setOperatorSourceResponseBytes(detail.operator.policy.sourceResponseBytes);
    setOperatorInferenceRequestBytes(detail.operator.policy.inferenceRequestBytes);
    setOperatorOperationLimit(detail.operator.policy.operationLimit);
    setOperatorSubmissionAttemptLimit(detail.operator.policy.submissionAttemptLimit);
    setOperatorCapacities(api.pickDispatcherCapacities(detail.operator.policy));
    setOperatorLoggingEnabled(detail.operator.policy.loggingEnabled ?? true);
    setSourceUrl(detail.operator.repositoryUrl); setSourcePat('');
  });
  createEffect(() => props.detail.installations, installations => {
    const enabled = installations.filter(item => item.enabled);
    const initial = enabled.length === 1 ? enabled[0] : installations.length === 1 ? installations[0] : undefined;
    setInstallationId(id => installations.some(item => item.id === id) ? id : initial?.id ?? '');
  });
  const operator = () => props.detail.operator;
  const installation = () => props.detail.installations.find(item => item.id === installationId());
  const currentRelease = () => props.detail.releases.find(release => release.id === installation()?.releaseId);
  createEffect(() => ({ item: installation(), dispatcher: operator().profile === 'dispatcher' }), ({ item, dispatcher }) => {
    const request = ++inferenceRequest;
    setManualInference(undefined);
    setInferenceLoading(dispatcher && !!item);
    if (!dispatcher || !item) return;
    // Only saved detail/installation changes reload status. Options and local drafts are not dependencies.
    void api.getManagementChoices(item.id).then(value => {
      if (inferenceActive && request === inferenceRequest) setManualInference(value.inference);
    }, () => {}).finally(() => {
      if (inferenceActive && request === inferenceRequest) setInferenceLoading(false);
    });
  });
  const nativeInference = () => manualInference()?.source === 'pi-native';
  const inferenceStatus = () => {
    if (inferenceLoading()) return 'Loading your saved inference selection…';
    const value = manualInference();
    if (!value || value.status === 'unavailable') return 'Selection unavailable: no fallback assumed.';
    if (value.status === 'unconfigured') return value.source === 'pi-native'
      ? 'Not configured: use /model in a Pi session, then wait for sync.' : 'Not configured: ask an administrator to set an eligible AI Gateway default.';
    if (value.status === 'profile') return 'Saved profile only: next-run eligibility is not established.';
    if (value.status === 'blocked' && value.reason === 'policy-denied' && value.source === 'pi-native') {
      const policies = [operator().policy, installation()?.policy];
      if (policies.some(policy => !policy?.inference?.allowedSources?.includes('pi-native'))) {
        return 'Blocked: Native Pi is not approved in both operator and installation restrictions.';
      }
    }
    if (value.status === 'blocked') return value.reason === 'invocation-denied'
      ? 'Blocked: your account does not have invocation permission.'
      : value.reason === 'installation-disabled' ? 'Blocked: this installation is not enabled for new runs.'
      : value.reason === 'policy-denied' ? 'Blocked: the saved selection is not approved by current restrictions.'
      : 'Blocked: the installed configuration is unavailable for execution.';
    return nativeInference() ? 'Native selection' : 'Managed selection';
  };
  const application = () => currentRelease()?.application;
  const configuredRuns = () => !!application()?.configurationSchema;
  const [runConfiguration, setRunConfiguration] = createSignal<Record<string, unknown>>({});
  const validRunSettings = () => !application()?.schedule || applicationSchedule(application(), runConfiguration()) !== null;
  createEffect(installation, item => { setRunConfiguration(structuredClone(item?.configuration ?? {})); });
  // Management/admin access is not invocation. Read the existing server-verified invoker catalog.
  const { data: activationInstallation, loading: activationLoading, failed: activationFailed } = createRequest(() => props.isAdmin && configuredRuns() && installation()
    ? { id: installation()!.id, revision: installation()!.revision } : null, async selected => {
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const page = await api.listOperatorInstallations(cursor);
        const item = page.items.find(value => value.id === selected.id);
        if (item) return item.revision === selected.revision ? item : undefined;
        cursor = page.cursor;
        if (cursor && seen.has(cursor)) throw new Error('Installation catalog unavailable');
        if (cursor) seen.add(cursor);
      } while (cursor);
      return undefined;
    });
  const verifiedActivation = () => !activationLoading() && !activationFailed() ? activationInstallation() : undefined;
  const dirtyRunSettings = () => JSON.stringify(installation()?.configuration ?? {}) !== JSON.stringify(runConfiguration());
  const savedAutomatic = () => applicationSchedule(application(), installation()?.configuration)?.automaticRuns === true;
  const automaticStatus = () => verifiedActivation()?.automaticRunStatus ?? 'unconfirmed';
  const automaticConsentEligible = () => !!props.isAdmin && verifiedActivation()?.canInvoke === true
    && verifiedActivation()?.canActivateAutomaticRuns === true;
  const deactivate = () => !!installation()?.enabled
    && (!savedAutomatic() || automaticStatus() === 'active' || !automaticConsentEligible());
  const canChangeAvailability = () => !props.locked && !!installation()
    && (deactivate() || currentRelease()?.approved === true
      && (!savedAutomatic() || automaticConsentEligible() && validRunSettings() && !dirtyRunSettings()));
  const changePersistence = (persistent: boolean) => {
    const selected = installation();
    if (!props.isAdmin || !selected || props.locked) return;
    const command = { revision: selected.revision, operatorRevision: operator().revision,
      persistenceRevision: selected.persistenceRevision ?? 0, persistent };
    void props.perform(() => api.setSharedPersistence(selected.id, command), persistent
      ? 'Assigned runners cannot remove this configuration while it is active.'
      : 'Assigned runners can remove this configuration from My Operators.', 'installed-persistence');
  };
  const changeAvailability = () => {
    if (!canChangeAvailability()) return;
    const selected = installation()!;
    const disabling = deactivate(), automatic = savedAutomatic();
    const current = () => installation()?.id === selected.id && installation()?.revision === selected.revision;
    void props.perform(async () => {
      if (disabling) { await api.enableInstallation(selected.id, false, selected.revision); return; }
      // Single explicit consent. A lost Enable acknowledgement stops here; never automatically retry either command.
      const enabled = selected.enabled ? selected : await api.enableInstallation(selected.id, true, selected.revision);
      if (!current()) throw new Error('Activation scope changed');
      if (automatic) await activateApplicationRuns({ installationId: selected.id, revision: enabled.revision });
      if (!current()) throw new Error('Activation scope changed');
    }, disabling ? 'Installation deactivated. Future automatic observations are fenced.'
      : automatic ? 'Automatic runs delegated until the original Access expiry.' : 'Installation activated for manual runs only.', 'installed-enable');
  };
  const purpose = () => installation()?.releaseId
    ? currentRelease()?.description || 'Purpose unavailable for the selected installed version.'
    : props.detail.installations.length > 1 && !installation() ? 'Select an installed configuration to see its verified purpose.'
    : props.detail.releases.length === 1 ? props.detail.releases[0].description || 'Package description unavailable.'
    : 'Purpose available after selecting a verified version.';
  const environmentSourceMax = () => sourceBytes(props.choices?.ceiling.sourceResponseBytes);
  const installationSourceMax = () => Math.min(sourceBytes(operator().policy.sourceResponseBytes), environmentSourceMax());
  const validOperatorSource = () => operator().profile !== 'dispatcher'
    || (validSourceBytes(operatorSourceResponseBytes(), environmentSourceMax()) && validInferenceBytes(operatorInferenceRequestBytes())
      && validOperationLimit(operatorOperationLimit())
      && validSubmissionAttemptLimit(operatorSubmissionAttemptLimit()) && api.validDispatcherCapacities(operatorCapacities()));
  // Conductor keeps its own installation preferences. Dispatcher only shows restrictions.
  const managedRoutes = () => (props.choices?.managedRoutes ?? []).filter(route =>
    policy().inference?.routeIds.includes(route.id) && operator().policy.inference?.routeIds.includes(route.id));
  const managedRoute = () => managedRoutes().find(route => route.id === policy().inference?.defaultRouteId);
  const managedLevels = () => (managedRoute()?.reasoningLevels ?? []).filter(level =>
    policy().inference?.reasoningLevels.includes(level) && operator().policy.inference?.reasoningLevels.includes(level));
  const validManagedSelection = () => (!policy().inference?.defaultRouteId || !!managedRoute())
    && (policy().inference?.defaultReasoningLevel == null || managedLevels().includes(policy().inference!.defaultReasoningLevel!));
  const changeManagedSelection = (selection: { defaultRouteId?: string | null; defaultReasoningLevel?: api.PiReasoningLevel | null }) => {
    const current = policy();
    if (!current.inference || operator().profile !== 'conductor') return;
    setManagedSelectionEdited(true);
    setPolicy({ ...current, inference: { ...current.inference, ...selection, inheritUserDefaults: false } });
  };
  const validInstallationSource = () => operator().profile === 'dispatcher'
    ? validSourceBytes(policy().sourceResponseBytes, installationSourceMax())
    : !managedSelectionEdited() || validManagedSelection();
  const allowedCapabilities = () => operator().policy.capabilities.filter(item => props.choices?.ceiling.capabilities.includes(item));
  const allowedProfiles = () => operator().profile !== 'dispatcher' && operator().policy.resourceProfileId && props.choices?.ceiling.resourceProfileIds.includes(operator().policy.resourceProfileId!)
    ? [operator().policy.resourceProfileId!] : [];
  createEffect(installation, item => {
    setPolicy(item?.policy ?? emptyPolicy());
    setManagedSelectionEdited(false);
    setPiReasoningOverride(item?.piReasoningOverride);
  });
  onSettled(() => () => { setSourcePat(''); });
  const otherReleases = () => props.detail.releases.filter(item => item.id !== installation()?.releaseId);
  const selectedRelease = () => props.detail.releases.find(item => item.id === releaseId());
  const canChoose = () => !!props.choices && !props.locked;
  function openSection(next: 'installed' | 'versions' | 'permissions') {
    if (props.locked) return;
    setSection(next); setReleaseId(''); setInstallOpen(false);
    queueMicrotask(() => document.getElementById(`operator-${next}`)?.scrollIntoView?.({ block: 'start' }));
  }
  async function installSelected() {
    const chosen = selectedRelease();
    if (!chosen || !canChoose()) return;
    await props.perform(async () => {
      const existing = installation();
      if (existing) await api.promoteInstallation(existing.id, chosen.id, existing.revision);
      else {
        // Create once, then pin. A lost response requires a manual current-state refresh,
        // never an automatic second create.
        const created = await api.createInstallation(operator().id, {
          name: 'default', policy: { capabilities: operator().policy.capabilities, resourceProfileId: operator().policy.resourceProfileId,
            ...(operator().policy.sourceResponseBytes === undefined ? {} : { sourceResponseBytes: operator().policy.sourceResponseBytes }) }, revision: operator().revision,
        });
        await api.promoteInstallation(created.id, chosen.id, created.revision);
      }
      setReleaseId(''); setInstallOpen(false);
    }, 'Version installed — not enabled for new runs. Enable it separately when ready.', section() === 'versions' ? 'versions-install' : 'installed-install');
  }
  return <>
    <section class="admin-panel operator-panel operator-overview" aria-label="Operator overview">
      <div class="admin-panel-heading"><div><div class="operator-identity"><OperatorMark kind={operator().profile} /><h2>{name(operator())}</h2><span class="settings-beta-badge operator-type-pill">{category(operator())}</span></div>
        <p class="operator-state">{installation()?.enabled ? 'Enabled for new runs' : installation()?.releaseId ? 'Installed — not enabled' : props.detail.installations.length > 1 && !installation() ? 'Choose an installed configuration' : 'No version installed'}</p></div></div>
      <div class="admin-routing-intro"><p class="admin-help-text">{purpose()}</p></div>
      <Show when={props.isAdmin && props.detail.catalog}>
        <CatalogDisplayName detail={props.detail} locked={props.locked} perform={props.perform}>{props.feedback('display-name')}</CatalogDisplayName>
      </Show>
    </section>
    <Show when={props.isAdmin && props.detail.catalog && !operator().catalogRemoved && operator().profile === 'dispatcher'}>
      <OperatorPublication Picker={GrantFields} detail={{ operator: props.detail.operator, catalog: props.detail.catalog,
        releases: props.detail.releases.filter(release => release.approved).map(release => ({ ...release,
          valid: release.valid ?? props.detail.installations.some(pin => pin.enabled && pin.releaseId === release.id) })) }}
        choices={props.choices} locked={props.locked} perform={props.perform}>
        {props.feedback('publication')}
      </OperatorPublication>
    </Show>
    <nav class="admin-routing-nav operator-section-nav" aria-label="Operator sections" onKeyDown={navigateSections}>
      <button type="button" aria-controls="operator-installed" aria-pressed={section() === 'installed' ? 'true' : 'false'} onClick={() => openSection('installed')}>Installed version</button>
      <button type="button" aria-controls="operator-versions" aria-pressed={section() === 'versions' ? 'true' : 'false'} onClick={() => openSection('versions')}>Versions &amp; updates</button>
      <button type="button" aria-controls="operator-permissions" aria-pressed={section() === 'permissions' ? 'true' : 'false'} onClick={() => openSection('permissions')}>Permissions</button>
    </nav>
    <section id="operator-installed" hidden={section() !== 'installed'} class="admin-panel operator-panel admin-routing-pane" aria-label="Installed version">
      <h2>Installed version</h2>
      <Show when={props.detail.installations.length > 1}><label class="admin-form-field"><span>Installed configuration</span><select aria-label="Installed configuration" disabled={props.locked} value={installation()?.id ?? ''} onChange={event => setInstallationId(event.currentTarget.value)}>
        <option value="">Choose an installed configuration</option>
        <For each={props.detail.installations}>{item => <option value={item.id}>{item.name} · {item.enabled ? 'enabled for new runs' : item.releaseId ? 'installed, not enabled' : 'no version installed'}</option>}</For>
      </select><small class="admin-help-text">Each configuration has its own pinned release and enablement.</small></label></Show>
      <Show when={props.detail.installations.filter(item => item.enabled).length > 1}><p class="admin-help-text">Enabled configurations: {props.detail.installations.filter(item => item.enabled).map(item => item.name).join(', ')}. Choose one before changing it.</p></Show>
      <Show when={currentRelease()} fallback={<p class="admin-help-text">{installation()?.releaseId ? 'Installed version details unavailable' : props.detail.installations.length > 1 && !installation() ? 'Choose a configuration to view its pinned version.' : 'No version installed'}</p>}>{release => <>
        <div class="admin-connection-status" data-state={installation()?.enabled ? 'passed' : 'unclear'}>
          <div><strong>{releaseDisplay(release())}</strong><span role="status">{installation()?.enabled ? 'Enabled for new runs' : 'Installed — not enabled'}</span></div>
        </div>
        <Show when={!release().tagName || !release().publishedAt}><div class="operator-release-recovery"><p class="admin-help-text">{release().publishedAt ? 'Version label unavailable for this release.' : 'Publication time unavailable for this release.'} Refresh to check GitHub for verified version and publication details.</p>
          <button type="button" class="admin-secondary-button" disabled={props.locked} onClick={() => void props.perform(
            () => api.refreshManagedReleases(operator().id, operator().revision), 'Release details refreshed; the installed version and enablement are unchanged.', 'installed-metadata')}>Refresh release details</button>
          {props.feedback('installed-metadata')}</div></Show>
        <Show when={props.isAdmin && installation()}>{selected => <>
          <OperatorSwitch label="Persistent" checked={!!selected().persistent} disabled={props.locked} onChange={changePersistence}
            help="When active, this configuration stays in My Operators for all users and groups assigned under Runners. They can’t remove it. This doesn’t start runs." />
          {props.feedback('installed-persistence')}
        </>}</Show>
        <div class="operator-actions" role="group" aria-label="Installed actions"><button class="admin-primary-button" type="button" disabled={!canChangeAvailability()}
          onClick={changeAvailability}>{deactivate() ? 'Deactivate' : 'Activate'}</button>
          <Show when={installation() && application()?.recovery}><OperatorRecovery
            installationId={installation()!.id} revision={installation()!.revision} recovery={application()!.recovery!}
            blocked={props.locked} onPending={props.recoveryPending} /></Show>
        </div>
        <Show when={savedAutomatic()}><p class="admin-help-text" role="status">Automatic runs: {installation()?.enabled ? automaticStatus() : 'inactive'}.
          New activation delegates your verified permissions until the original Access expiry; no running workspace is required. Use Deactivate to revoke this delegation; Cloudflare sign-out does not revoke it.</p>
          <Show when={dirtyRunSettings()}><p class="admin-help-text">Save run settings before activating.</p></Show>
          <Show when={!verifiedActivation()?.canInvoke || !verifiedActivation()?.canActivateAutomaticRuns}><p class="admin-help-text">Invocation permission and admin activation eligibility must be verified separately from management access.</p></Show>
        </Show>
        <Show when={installation()?.enabled && application()}><p class="admin-help-text">Run this operator with its saved configuration and your invocation grant. Opening the form creates no activity.</p>
          <div class="operator-actions"><a href={assessmentUrl()} onClick={event => props.onInvoke(event, installation()!.id)}>Run operator</a></div></Show>
        <Show when={operator().profile === 'conductor' && operator().name === 'Conductor Review'}><p class="admin-help-text">Review preparation requires a protected pull request boundary. This package cannot start an ad hoc Review here; inspect your own work in My activity.</p></Show>
        {props.feedback('installed-enable')}
      </>}</Show>
      <Show when={!installation()?.releaseId && (!props.detail.installations.length || !!installation())}><button type="button" class="admin-primary-button" disabled={props.locked || !props.detail.releases.length} onClick={() => setInstallOpen(true)}>Install operator</button></Show>
      <Show when={installOpen() && !installation()?.releaseId}><div class="operator-install-setup"><h3 class="type-label">Choose an exact version</h3>
        <p class="admin-help-text">Installation pins this verified release but does not enable new runs. The operator’s existing limits apply; review them in Permissions.</p>
        <ReleaseChoices label="Version to install" releases={props.detail.releases} selected={releaseId()} onSelect={setReleaseId} />
        <Show when={selectedRelease()}>{item => <p class="admin-help-text">You selected {releaseDisplay(item())}. Existing activities keep their original version. Enabling new runs is a separate step.</p>}</Show>
        <div class="operator-actions"><button type="button" class="admin-primary-button" disabled={!canChoose() || !releaseId()} onClick={() => void installSelected()}>Install selected version</button>
          <button type="button" class="admin-secondary-button" onClick={() => { setInstallOpen(false); setReleaseId(''); }}>Cancel</button></div>
      </div></Show>
      {props.feedback('installed-install')}
<Show when={configuredRuns() && installation()}><form onSubmit={event => {
  event.preventDefault();
  const selected = installation();
  if (!selected || props.locked || !props.choices || !validRunSettings() || !event.currentTarget.checkValidity()) return;
  void props.perform(() => api.configureInstallation(selected.id, {
    revision: selected.revision, policy: selected.policy,
    ...(operator().profile === 'conductor' && selected.piReasoningOverride !== undefined ? { piReasoningOverride: selected.piReasoningOverride } : {}),
    configuration: runConfiguration(),
  }), runSettingsSaved, 'run-settings');
}}><fieldset disabled={props.locked}>
  <legend>Run settings</legend>
  <p class="admin-help-text">{runSettingsHelp}</p>
  <OperatorApplicationFields schema={application()!.configurationSchema!} value={runConfiguration()}
    schedule={application()?.schedule} onChange={setRunConfiguration} disabled={props.locked} />
  <button class="admin-secondary-button" type="submit" disabled={!props.choices || !validRunSettings()}>Save run settings</button>
</fieldset>{props.feedback('run-settings')}</form></Show>

      <Show when={operator().profile === 'dispatcher' && installation()}>
      <section class="operator-inference-status" aria-label="Your next manual run">
        <h3 class="type-label">Your next manual run</h3>
        <div class="admin-connection-status" data-state={manualInference()?.status === 'selected' ? 'passed' : 'unclear'}>
          <div class="operator-inference-card" role="status" aria-label="Effective inference" aria-atomic="true"
            data-state={manualInference()?.status === 'selected' ? nativeInference() ? 'native' : 'managed' : 'unclear'}>
            <div class="operator-inference-heading">
              <strong>{inferenceStatus()}</strong>
              <Show when={manualInference()?.status === 'selected'}>
                <span class="operator-selection-pill">{nativeInference() ? 'Saved in your R2 profile' : 'Codeflare default'}</span>
              </Show>
            </div>
            <Show when={manualInference()?.provider && manualInference()?.model}>
              <span class="operator-inference-model">{nativeInference() ? 'Native Pi' : 'Managed Gateway'} · {manualInference()!.provider} · {manualInference()!.model} · Reasoning: {manualInference()!.reasoningLevel ?? 'Provider default'}</span>
            </Show>
          </div>
        </div>
        <p class="admin-help-text">For you as the invoking execution owner, not the operator creator or another account. Saved settings only; this is not proof of OAuth, credentials or a successful model request. Execution rechecks authority and SDK model support.</p>
        <Show when={nativeInference()} fallback={<p class="admin-help-text">Each new run uses your Codeflare default. Operator and installation restrictions can block it, but cannot select a different model.</p>}>
          <p class="admin-help-text">Native Pi uses your synced provider, model, reasoning and login. Set these in a Pi session with /model and /login. The session can then close. AI Gateway is not an automatic fallback.</p>
        </Show>
      </section></Show>
      <details class="admin-route-details"><summary data-tour="operator-runtime">Advanced settings</summary>
      <section class="admin-profile-editor" aria-label="Runtime permissions">
        <h3 class="type-label">Runtime permissions</h3>
        <form onSubmit={event => { event.preventDefault(); if (!validOperatorSource()) return; void props.perform(() => api.saveOperatorCapabilities(operator().id, {
          revision: operator().revision, capabilities: operatorCapabilities(), loggingEnabled: operatorLoggingEnabled(),
          ...(operatorInference() === undefined ? {} : { inference: operatorInference() }),
          ...(operator().profile === 'dispatcher' && operatorSourceResponseBytes() !== undefined ? { sourceResponseBytes: operatorSourceResponseBytes() } : {}),
          ...(operator().profile === 'dispatcher' && operatorInferenceRequestBytes() !== undefined ? { inferenceRequestBytes: operatorInferenceRequestBytes() } : {}),
          ...(operator().profile === 'dispatcher' && operatorOperationLimit() !== undefined ? { operationLimit: operatorOperationLimit() } : {}),
          ...(operator().profile === 'dispatcher' && operatorSubmissionAttemptLimit() !== undefined ? { submissionAttemptLimit: operatorSubmissionAttemptLimit() } : {}),
          ...(operator().profile === 'dispatcher' ? api.pickDispatcherCapacities(operatorCapacities()) : {}),
        }), 'Operator capabilities saved. A change disables installed runs until you explicitly re-enable them.', 'operator-capabilities'); }}><fieldset disabled={props.locked}>
          <legend>Operator capabilities</legend><p class="admin-help-text">Allowed actions remain bounded by Environment. Changing these settings disables enabled installations; review each installation before re-enabling.</p>
          <Show when={operator().profile === 'dispatcher'}><p class="admin-help-text">Source-response limits form a hierarchy: Environment maximum → operator ceiling → installation allowance. Inference size is separate: the same operator limit applies to requests sent to the model and responses received. Final-output and parent-projection controls are separate below; SDK persistence limits remain independent.</p></Show>
          <ActionChoices choices={props.choices?.ceiling.capabilities ?? []} value={operatorCapabilities()} onChange={setOperatorCapabilities} />
          <Show when={operator().profile === 'dispatcher'}><div class="operator-runtime-fields"><SourceResponseField label="Operator source-response ceiling (bytes)" value={operatorSourceResponseBytes()} max={environmentSourceMax()}
            help="Maximum external response (body + headers) any installation may allow. Sets the operator-wide ceiling; installation allowances may be lower."
            recommended={api.DEFAULT_SOURCE_RESPONSE_BYTES} blockedRecommendationHelp="An administrator must first raise the Environment source-response ceiling to use 1 MiB." onChange={setOperatorSourceResponseBytes} />
            <div class="admin-form-field"><label for={inferenceFieldId}>Inference limit (bytes)</label><div class="operator-value-input"><input id={inferenceFieldId} aria-label="Inference limit (bytes)" aria-describedby={inferenceFieldId + '-help'} type="number" required min="1" step="1" max={api.MAX_INFERENCE_REQUEST_BYTES}
              value={Number.isFinite(inferenceBytes(operatorInferenceRequestBytes())) ? inferenceBytes(operatorInferenceRequestBytes()) : ''}
              onInput={event => setOperatorInferenceRequestBytes(event.currentTarget.valueAsNumber)} />
              <DefaultReset label="Inference limit (bytes)" onReset={() => setOperatorInferenceRequestBytes(api.DEFAULT_INFERENCE_REQUEST_BYTES)} /></div>
              <small class="admin-help-text" id={inferenceFieldId + '-help'}>Maximum request and response body size for model inference. Operator-wide; no installation override. Does not increase model context or SDK-history limits. Recommended: {RECOMMENDED_INFERENCE_REQUEST_BYTES} bytes (1 MiB). Platform limits still apply.</small>
            </div>
            <div class="admin-form-field"><label for={operationFieldId}>Operation limit per run</label><div class="operator-value-input">
              <input id={operationFieldId} data-tour="operator-operations" aria-describedby={operationFieldId + '-help'} type="number" required min="1" step="1" max={api.MAX_DISPATCHER_OPERATION_LIMIT}
                value={Number.isFinite(operationLimit(operatorOperationLimit())) ? operationLimit(operatorOperationLimit()) : ''}
                onInput={event => setOperatorOperationLimit(event.currentTarget.valueAsNumber)} />
              <DefaultReset label="Operation limit per run" onReset={() => setOperatorOperationLimit(api.DEFAULT_DISPATCHER_OPERATION_LIMIT)} /></div>
              <small class="admin-help-text" id={operationFieldId + '-help'}>Maximum charged operations per run, shared by discovery, research, inference attempts and repository effects. Cached responses and receipt checks add no charge. Default: 1,024. Exhaustion blocks new work; authority and deadlines still apply.</small>
            </div>
            <div class="admin-form-field"><label for={submissionAttemptFieldId}>Submission attempt limit</label><div class="operator-value-input">
              <input id={submissionAttemptFieldId} data-tour="operator-attempts" aria-describedby={submissionAttemptFieldId + '-help'} type="number" required min="1" step="1" max={Number.MAX_SAFE_INTEGER}
                value={Number.isFinite(submissionAttemptLimit(operatorSubmissionAttemptLimit())) ? submissionAttemptLimit(operatorSubmissionAttemptLimit()) : ''}
                onInput={event => setOperatorSubmissionAttemptLimit(event.currentTarget.valueAsNumber)} />
              <DefaultReset label="Submission attempt limit" onReset={() => setOperatorSubmissionAttemptLimit(api.DEFAULT_SUBMISSION_ATTEMPT_LIMIT)} /></div>
              <small class="admin-help-text" id={submissionAttemptFieldId + '-help'}>Maximum SDK submission attempts, including the initial submission. Default: 1,024; use 1 to disable retries. Separate from inference retries; the original operation budget and deadline still apply. Uncertain repository writes are not replayed.</small>
            </div>
            <For each={api.dispatcherCapacityKeys}>{key => {
              const field = api.dispatcherCapacityFields[key];
              const id = createUniqueId();
              const value = () => operatorCapacities()[key] ?? field.default;
              return <div class="admin-form-field"><label for={id}>{field.label}</label><div class="operator-value-input">
                <input id={id} data-tour={`operator-${key}`} aria-describedby={id + '-help'} type="number" required min="1" step="1"
                  max={Number.MAX_SAFE_INTEGER}
                  value={Number.isFinite(value()) ? value() : ''}
                  onInput={event => setOperatorCapacities(values => ({ ...values, [key]: event.currentTarget.valueAsNumber }))} />
                <DefaultReset label={field.label} onReset={() => setOperatorCapacities(values => ({ ...values, [key]: field.default }))} /></div>
                <small class="admin-help-text" id={id + '-help'}>{field.help} Default: {field.default}. Operator-wide; no installation override.</small>
              </div>;
            }}</For></div>
          </Show>
          <InferencePolicyFields title="Operator" value={operatorInference()} routes={props.choices?.managedRoutes} dispatcher={operator().profile === 'dispatcher'} onChange={setOperatorInference} />
          <div class="operator-logging-toggle"><OperatorSwitch label="Enable logging" checked={operatorLoggingEnabled()} onChange={setOperatorLoggingEnabled}
            help="Operator execution diagnostics only. Privacy and security audits remain unchanged." /></div>
          <button class="admin-secondary-button" type="submit" disabled={!props.choices || !validOperatorSource() || operatorCapabilities().some(value => !props.choices?.ceiling.capabilities.includes(value))}>Save operator capabilities</button>
        </fieldset>{props.feedback('operator-capabilities')}</form>
        <Show when={installation()}>{item => <form onSubmit={event => { event.preventDefault(); if (!validInstallationSource()) return; void props.perform(() => api.configureInstallation(item().id, {
          revision: item().revision, policy: policy(), configuration: item().configuration ?? {},
          ...(operator().profile === 'conductor' && piReasoningOverride() !== undefined ? { piReasoningOverride: piReasoningOverride() } : {}),
        }), 'Restrictions saved. Enable new runs separately when ready.', 'installed-restrictions'); }}><fieldset disabled={props.locked}>
          <PolicyFields title={item().name} profile={operator().profile} value={policy()} sourceResponseMax={installationSourceMax()} capabilities={allowedCapabilities()} profiles={allowedProfiles()} inferenceCeiling={operator().policy} routes={props.choices?.managedRoutes} onChange={setPolicy} />
          <Show when={operator().profile === 'conductor'}>
          <div class="admin-form-grid">
            <label class="admin-form-field"><span>Managed Gateway route</span>
              <select aria-label={`${item().name} Managed Gateway route`} value={policy().inference?.defaultRouteId ?? ''}
                ref={syncSelection(() => policy().inference?.defaultRouteId ?? '', managedRoutes)}
                disabled={!policy().inference} onChange={event => changeManagedSelection({ defaultRouteId: event.currentTarget.value || null })}>
                <option value="">Not configured</option><For each={managedRoutes()}>{route => <option value={route.id}>{route.label}</option>}</For>
                <Show when={policy().inference?.defaultRouteId && !managedRoute()}>
                  <option value={policy().inference?.defaultRouteId ?? ''} selected disabled>{policy().inference?.defaultRouteId} · unavailable, retained</option>
                </Show>
              </select>
              <small class="admin-help-text">Installation-only Gateway choice, not an account default. Choices intersect this manager's verified catalog and both policies; they do not guarantee eligibility for every execution owner. Missing choices never grant permission.</small>
            </label>
            <label class="admin-form-field"><span>Managed reasoning</span>
              <select aria-label={`${item().name} Managed reasoning`} value={policy().inference?.defaultReasoningLevel ?? ''}
                ref={syncSelection(() => policy().inference?.defaultReasoningLevel ?? '', managedLevels)}
                disabled={!policy().inference} onChange={event => changeManagedSelection({ defaultReasoningLevel: event.currentTarget.value ? event.currentTarget.value as api.PiReasoningLevel : null })}>
                <option value="">Provider default</option><For each={managedLevels()}>{level => <option value={level}>{level.charAt(0).toUpperCase() + level.slice(1)}</option>}</For>
                <Show when={policy().inference?.defaultReasoningLevel != null && !managedLevels().includes(policy().inference!.defaultReasoningLevel!)}>
                  <option value={policy().inference?.defaultReasoningLevel ?? ''} selected disabled>{policy().inference?.defaultReasoningLevel} · unavailable, retained</option>
                </Show>
              </select>
              <small class="admin-help-text">Provider default is distinct from Off. Changing the route never substitutes a reasoning level. Gateway choices are inactive when Native Pi is on; the separate Pi reasoning override below still applies.</small>
            </label>
          </div>
          <Show when={!validManagedSelection()}><p class="admin-status-text" role="status">The saved Gateway route or reasoning is unavailable under the current catalog and restrictions. Retained without substitution; {managedSelectionEdited() ? 'choose a compatible reasoning level and route, or clear them, before saving.' : 'unchanged choices can be retained when saving unrelated fields.'}</p></Show>
          <Show when={!policy().inference}><p class="admin-help-text">Gateway choices require explicit existing inference permissions. Saving Native settings does not require a managed default.</p></Show>
          <label class="admin-form-field"><span>Pi reasoning</span><select aria-label={`${item().name} Pi reasoning`} value={piReasoningOverride() ?? ''} onChange={event => setPiReasoningOverride(event.currentTarget.value ? event.currentTarget.value as api.PiReasoningLevel : undefined)}>
            <option value="">Inherit Pi default</option><For each={api.piReasoningLevels}>{level => <option value={level}>{level.charAt(0).toUpperCase() + level.slice(1)}</option>}</For>
          </select><small class="admin-help-text">Native Pi inference keeps the execution owner's saved provider and model. An override must be supported by that model and the approved operator restrictions; unsupported levels, including Off, are rejected before execution. Saving disables new runs until explicitly re-enabled.</small></label>
          </Show>
          <button class="admin-secondary-button" type="submit" aria-label={`Save restrictions for ${item().name}`} disabled={!props.choices || !validInstallationSource() || hasUnavailablePolicy(policy(), allowedCapabilities(), allowedProfiles())}>Save restrictions</button>
        </fieldset>{props.feedback('installed-restrictions')}</form>}</Show>
      </section>
      </details>
      <details class="admin-route-details"><summary data-tour="operator-technical">Technical details</summary>
        <p class="admin-help-text">Core, Intent and Interface are package compatibility contract versions, not the installed release version.</p>
        <dl class="operator-facts"><dt>Package name</dt><dd>{operator().name ?? operator().repositoryUrl ?? operator().id}</dd><dt>Source repository</dt><dd>{operator().repositoryUrl}</dd><dt>Repository ID</dt><dd>{operator().repositoryId}</dd>
          <dt>Source credential</dt><dd>{operator().source.credentialConfigured ? 'Configured (write-only)' : 'Not configured'}</dd>
          <dt>Approved workflow</dt><dd>{operator().source.approvedWorkflow ? `${operator().source.approvedWorkflow!.id} · ${operator().source.approvedWorkflow!.ref}` : 'Not selected'}</dd>
          <dt>Maximum allowed actions</dt><dd>{operator().policy.capabilities.join(', ') || 'None'}</dd>
          <dt>Scope ID</dt><dd>{operator().policy.resourceProfileId ?? 'None'}</dd>
          <Show when={currentRelease()}>{item => <><dt>Core contract version</dt><dd>{item().coreVersion ?? 'Not reported'}</dd><dt>Intent contract version</dt><dd>{item().intentVersion ?? 'Not reported'}</dd><dt>Interface version</dt><dd>{item().interfaceVersion}</dd><dt>GitHub release ID</dt><dd>{item().githubReleaseId}</dd><dt>Release record</dt><dd>{item().id}</dd><dt>Source commit</dt><dd>{item().sourceCommit}</dd><dt>Bundle SHA-256</dt><dd>{item().bundleDigest}</dd><dt>Manifest SHA-256</dt><dd>{item().manifestDigest}</dd></>}</Show>
        </dl>
      </details>
      <details class="admin-route-details"><summary data-tour="operator-source">Change source</summary><p class="admin-help-text">Replacing the repository invalidates approval and stops new runs. Discover and approve an exact release afterward. Existing activities retain their pinned release.</p>
        <form onSubmit={event => { event.preventDefault(); void props.perform(async () => {
          const credential = sourcePat(); setSourcePat('');
          await api.replaceOperatorSource(operator().id, { revision: operator().revision, repositoryUrl: sourceUrl().trim(), githubPat: credential });
        }, 'Source replaced. Discover and approve a release before enabling.', 'installed-source'); }}><fieldset disabled={props.locked}>
          <label class="admin-form-field"><span>Replacement repository URL</span><input type="url" required maxlength="2048" value={sourceUrl()} onInput={event => setSourceUrl(event.currentTarget.value)} /></label>
          <label class="admin-form-field"><span>Replacement repository-read PAT</span><input type="password" required maxlength="16384" autocomplete="new-password" value={sourcePat()} onInput={event => setSourcePat(event.currentTarget.value)} /></label>
          <button class="admin-secondary-button" type="submit">Replace source</button>
        </fieldset>{props.feedback('installed-source')}</form>
      </details>
    </section>
    <section id="operator-versions" hidden={section() !== 'versions'} class="admin-panel operator-panel admin-routing-pane" aria-label="Versions and updates">
      <div class="operator-section-heading"><h2>Versions &amp; updates</h2><button class="admin-secondary-button" disabled={props.locked} onClick={() => void props.perform(
        () => api.refreshManagedReleases(operator().id, operator().revision), 'Release discovery refreshed; no version changed.', 'versions-refresh')}>Refresh releases</button></div>
      {props.feedback('versions-refresh')}
      <p class="admin-help-text">Review the verified versions below. A lower or higher GitHub release number does not establish which version is newer; switching disables new runs until you re-enable them.</p>
      <h3 class="type-label">Other available versions</h3>
      <Show when={otherReleases().length} fallback={<p class="admin-help-text">No other verified versions are available.</p>}>
        <Show when={installation()?.releaseId} fallback={<ul class="operator-list"><For each={otherReleases()}>{item => <li><strong>{releaseDisplay(item)}</strong><p class="admin-help-text">{item.description || 'Package description unavailable.'}</p></li>}</For></ul>}>
          <div class="operator-install-setup">
            <ReleaseChoices label="Exact version" releases={otherReleases()} selected={releaseId()} onSelect={setReleaseId} />
            <Show when={selectedRelease()}>{item => <p class="admin-help-text">Switch {installation()?.name} to {releaseDisplay(item())}? New runs will remain disabled until you re-enable them; running activities keep their pinned version.</p>}</Show>
            <div class="operator-actions"><button type="button" class="admin-primary-button" disabled={!canChoose() || !releaseId()} onClick={() => void installSelected()}>Install selected version</button></div>
            {props.feedback('versions-install')}
          </div>
        </Show>
      </Show>
    </section>
    <section id="operator-permissions" hidden={section() !== 'permissions'} class="admin-panel operator-panel admin-routing-pane" aria-label="Access grants">
      <h2>Permissions</h2><p class="admin-help-text">Choose from identities configured in <a href="/admin/environment/access">Environment · Access &amp; Identity</a>. Management never grants execution or access to another person’s activity.</p>
      <Show when={props.choices?.unresolvedGroups.length}><p class="admin-status-text" role="status">Unverified configured groups cannot be assigned: {props.choices!.unresolvedGroups.join(', ')}. Saved assignments not listed below remain until you remove them.</p></Show>
      <form onSubmit={event => { event.preventDefault(); void props.perform(() => api.saveOperatorGrants(operator().id, {
        managers: managers(), invokers: invokers(), revision: operator().revision,
      }), 'Permissions saved. Management does not grant execution.', 'permissions'); }}><fieldset disabled={props.locked}>
        <GrantFields title="Managers" value={managers()} choices={props.choices} onChange={setManagers} />
        <GrantFields title="Runners" value={invokers()} choices={props.choices} onChange={setInvokers} />
        <button class="admin-primary-button" type="submit" disabled={!props.choices}>Save permissions</button>
      </fieldset>{props.feedback('permissions')}</form>
    </section>
  </>;
};

const emptySourceLimits = (): api.OperatorCapabilityLimits['private'] => ({ inference: false, githubRead: false,
  githubWrite: false, r2: false, automatic: false, httpHosts: [], portalTools: [] });
const limitActions = [
  ['inference', 'Inference'], ['githubRead', 'GitHub reads'], ['githubWrite', 'GitHub writes'],
  ['r2', 'R2 storage'], ['automatic', 'Automatic runs'],
] as const;
type SourceLimits = api.OperatorCapabilityLimits['private'];
function prerequisite(action: typeof limitActions[number][0], rule: SourceLimits, capabilities: string[]) {
  if (action === 'inference' && !capabilities.includes('inference')) return 'Inference under Maximum allowed actions';
  if (action === 'r2' && !capabilities.includes('storage')) return 'Scoped storage under Maximum allowed actions';
  if ((action === 'githubRead' || action === 'githubWrite') && !capabilities.includes('fetch')) return 'Mediated requests under Maximum allowed actions';
  if (action === 'githubWrite' && !rule.githubRead) return 'GitHub reads';
}
const CapabilityLimits: Component<{ source: keyof api.OperatorCapabilityLimits; value: api.OperatorCapabilityLimits; capabilities: string[];
  onChange: (limits: api.OperatorCapabilityLimits) => void }> = props => {
  const allowed = (name: string) => props.capabilities.includes(name);
  const rule = () => props.value[props.source];
  const patch = (change: Partial<SourceLimits>) =>
    props.onChange({ ...props.value, [props.source]: { ...rule(), ...change } });
  return <fieldset class="operator-fields operator-access-card"><legend>{props.source === 'private' ? 'Private operators' : 'Curated operators'}</legend>
    <div class="operator-switches"><For each={limitActions}>{([action, label]) => {
      const missing = () => prerequisite(action, rule(), props.capabilities);
      const help = () => {
        if (missing()) return rule()[action] ? `Turn this off or restore ${missing()} before saving.` : `Turn on ${missing()} first.`;
        if (action === 'r2') return 'Only within the owner’s approved storage scope. The package and installation must also allow it.';
        if (action === 'githubWrite') return 'Requires the owner’s connected account and repository permission.';
        if (action === 'automatic') return 'Requires Schedule permission and separate consent.';
      };
      return <OperatorSwitch label={label} help={help()} checked={rule()[action]} disabled={!!missing() && !rule()[action]}
        onChange={checked => patch({ [action]: checked, ...(action === 'githubRead' && !checked && { githubWrite: false }) })} />;
    }}</For></div>
    <fieldset disabled={!allowed('fetch') && !rule().httpHosts.length}>
      <LineField label="Allowed HTTPS hosts" values={rule().httpHosts} onChange={httpHosts => patch({ httpHosts })}
        hint={allowed('fetch') ? 'One hostname per line. *.example.com allows subdomains only. Leave empty to block general requests.'
          : 'Requires Mediated requests. Clear saved hosts before turning it off.'} />
    </fieldset>
    <For each={Array.from(new Set([...props.capabilities.filter(value => value.startsWith('mcp:')), ...rule().portalTools]))}>{tool =>
      <OperatorSwitch label={tool} checked={rule().portalTools.includes(tool)}
        help={!allowed(tool) ? 'Unavailable. Remove before saving.' : !allowed('fetch') ? 'Requires Mediated requests.' : undefined}
        disabled={!(allowed('fetch') && allowed(tool)) && !rule().portalTools.includes(tool)}
        onChange={checked => patch({ portalTools: checked ? [...rule().portalTools, tool] : rule().portalTools.filter(item => item !== tool) })} />
    }</For>
  </fieldset>;
};

const permissionFields = [
  ['use', 'Use operators', 'Activate and run permitted operators. Each shared operator still needs a runner grant.', mdiAccountCheckOutline],
  ['createPrivate', 'Create private operators', 'Create or import an operator for your own account. Running it also requires Use operators.', mdiAccountMultipleOutline],
  ['schedule', 'Schedule operators', 'Allow automatic runs with explicit consent and permission to run the operator.', mdiCalendarClockOutline],
  ['manageShared', 'Manage shared operators', 'Manage only assigned operators. This does not grant permission to run or publish them.', mdiShieldAccountOutline],
] as const;

type Permission = typeof permissionFields[number];
type Audience = api.OperatorPermissions['use'];
type LimitsView = 'limits' | 'source' | 'advanced';
function audienceSummary(rule: Audience) {
  if (rule.mode !== 'selected') return rule.mode === 'everyone' ? 'Everyone eligible' : 'Nobody';
  const { users, groups } = rule;
  if (users.length + groups.length === 1) return users[0] ?? groups[0].id;
  return [users.length && `${users.length} ${users.length === 1 ? 'person' : 'people'}`,
    groups.length && `${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`].filter(Boolean).join(' · ') || 'No accounts selected';
}
const AccessRow: Component<{ label: string; summary: string; icon: string; id?: string; tour?: string; locked?: boolean; open: (button: HTMLButtonElement) => void }> = props => {
  const id = createUniqueId();
  return <button type="button" id={props.id} data-tour={props.tour} class="operator-access-row" aria-labelledby={id} aria-describedby={`${id}-value`}
    disabled={props.locked} onClick={event => props.open(event.currentTarget)}>
    <Icon path={props.icon} size={21} aria-hidden="true" />
    <span><strong id={id}>{props.label}</strong><small id={`${id}-value`}>{props.summary}</small></span>
    <Icon path={props.locked ? mdiLockOutline : mdiChevronRight} size={18} aria-hidden="true" />
  </button>;
};

export const ManagementAccessPanel: Component<{ pending?: (saving: boolean) => void; dirty?: (value: boolean) => void }> = props => {
  const [choices, setChoices] = createSignal<api.ManagementChoices>();
  const [current, setCurrent] = createSignal<api.ManagementAccess>();
  const [permissions, setPermissions] = createSignal<api.OperatorPermissions>();
  const [managers, setManagers] = createSignal(emptyGrant());
  const [capabilities, setCapabilities] = createSignal<string[]>([]);
  const [limits, setLimits] = createSignal<api.OperatorCapabilityLimits>();
  const [allowLocalBuilds, setAllowLocalBuilds] = createSignal(false);
  const compilerChanged = () => allowLocalBuilds() !== (current()?.allowLocalBuilds ?? false);
  const limitsConflict = () => {
    const value = limits();
    return value && Object.values(value).some(rule =>
      limitActions.some(([action]) => rule[action] && prerequisite(action, rule, capabilities()))
      || (!capabilities().includes('fetch') && !!(rule.httpHosts.length || rule.portalTools.length))
      || rule.portalTools.some(tool => !capabilities().includes(tool)));
  };
  const portals = () => capabilities().filter(name => name.startsWith('mcp:'));
  const unavailable = (name: string) => !name.startsWith('mcp:') && !choices()?.capabilities.includes(name);
  const [resources, setResources] = createSignal('');
  const [sourceResponseBytes, setSourceResponseBytes] = createSignal<number>();
  const [loading, setLoading] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [stale, setStale] = createSignal(false);
  let active = true;
  onCleanup(() => { active = false; });
  const [view, setView] = createSignal<LimitsView | 'overview'>('overview');
  const [source, setSource] = createSignal<keyof api.OperatorCapabilityLimits>('private');
  const [editor, setEditor] = createSignal<Permission>();
  const [draft, setDraft] = createSignal<Audience>();
  const modeId = createUniqueId();
  let overviewTrigger: HTMLButtonElement | undefined;
  let limitsTrigger: HTMLButtonElement | undefined;
  let mode: HTMLSelectElement | undefined;
  let heading: HTMLHeadingElement | undefined;
  const restore = (trigger?: HTMLButtonElement) => queueMicrotask(() => trigger?.focus());
  const edit = (field: Permission) => {
    setNotice(''); setDraft(permissions()![field[0]]); setEditor(field);
    queueMicrotask(() => mode?.focus());
  };
  const finish = (apply: boolean) => {
    const key = editor()![0];
    if (apply) setPermissions(previous => ({ ...previous!, [key]: draft()! }));
    setEditor(undefined);
    queueMicrotask(() => document.getElementById(`${modeId}-${key}`)?.focus());
  };
  const navigate = (next: LimitsView, button: HTMLButtonElement) => {
    if (next === 'limits') overviewTrigger = button;
    else limitsTrigger = button;
    setSource('private'); setView(next); setNotice('');
    queueMicrotask(() => heading?.focus());
  };
  const back = () => {
    if (view() === 'limits') { setView('overview'); restore(overviewTrigger); }
    else { setView('limits'); restore(limitsTrigger); }
  };
  function populate(value: api.ManagementAccess) {
    setCurrent(value); setPermissions(value.permissions); setManagers(value.managers); resetLimits(value);
  }
  function resetLimits(value: api.ManagementAccess) {
    setCapabilities(value.ceiling.capabilities); setResources(value.ceiling.resourceProfileIds.join('\n'));
    setSourceResponseBytes(value.ceiling.sourceResponseBytes); setLimits(value.capabilityLimits);
    setAllowLocalBuilds(value.allowLocalBuilds ?? false);
  }
  async function load() {
    setLoading(true); setError(''); setCurrent(undefined); setChoices(undefined);
    const directory = api.getAccessChoices().then(value => ({ value }), () => null);
    try {
      const value = await api.getManagementAccess();
      if (!active) return;
      populate(value);
      const available = await directory;
      if (!active) return;
      if (available) { setChoices(available.value); setStale(false); }
      else setError('Permission choices unavailable. Saved rules are read-only.');
    } catch (cause) { if (active) setError(failure(cause)); }
    finally { if (active) setLoading(false); }
  }
  onSettled(() => { void load(); });
  const permissionsChanged = () => permissions() !== current()?.permissions || managers() !== current()?.managers;
  const limitsChanged = () => compilerChanged() || limits() !== current()?.capabilityLimits || capabilities() !== current()?.ceiling.capabilities
    || sourceResponseBytes() !== current()?.ceiling.sourceResponseBytes || resources() !== current()?.ceiling.resourceProfileIds.join('\n');
  createEffect(() => !!current() && (permissionsChanged() || limitsChanged()
    || !!editor() && draft() !== permissions()?.[editor()![0]]), changed => props.dirty?.(changed));
  onCleanup(() => props.dirty?.(false));
  const saveLabel = () => (view() === 'overview' ? limitsChanged() : permissionsChanged())
    ? 'Save permissions and limits' : view() !== 'overview' ? 'Save limits' : permissions() ? 'Save permissions' : 'Save management access';
  const canSave = () => !editor() && !!choices() && !!current() && !loading() && !busy() && !stale() && !limitsConflict()
    && validSourceBytes(sourceResponseBytes(), api.MAX_SOURCE_RESPONSE_BYTES) && !capabilities().some(unavailable)
    && portals().every(name => /^mcp:[a-z][a-z0-9_-]{0,63}:[A-Za-z0-9_.-]+$/.test(name));
  async function save() {
    if (!canSave()) return;
    setBusy(true); props.pending?.(true); setError(''); setNotice('');
    try {
      const shared = permissions()?.manageShared;
      const value = await api.saveManagementAccess({ revision: current()!.revision, permissions: permissions(), capabilityLimits: limits(),
        ...(compilerChanged() ? { allowLocalBuilds: allowLocalBuilds() } : {}),
        managers: shared ? { users: shared.users, groups: shared.groups } : managers(),
        ceiling: { ...current()!.ceiling, capabilities: capabilities(), resourceProfileIds: lines(resources()),
          ...(sourceResponseBytes() !== undefined ? { sourceResponseBytes: sourceResponseBytes() } : {}) } });
      if (active) { populate(value); setNotice('Management access saved. Operator ownership and invocation grants remain separate.'); }
    } catch (cause) { if (active) { setError(failure(cause, true)); setStale(true); } }
    finally { props.pending?.(false); if (active) setBusy(false); }
  }
  return <section class="admin-panel operator-panel operator-access-content" aria-label="Operator eligibility and limits">
    <div class="operator-section-heading"><h2>Access &amp; Permissions</h2></div>
    <Show when={loading() && !current()}><p class="operator-activity-state" role="status">Loading management access…</p></Show>
    <Show when={loading() && current()}><p class="admin-help-text" role="status">Loading permission choices… Saved rules are read-only.</p></Show>
    <Show when={current()}><form onSubmit={event => { event.preventDefault(); void save(); }}><fieldset disabled={busy() || !choices() || loading() || stale()}>
      <Show when={!editor()}><div hidden={view() !== 'overview'}>
        <h3>Operator permissions</h3>
        <p>Each permission is independent. Everyone means eligible signed-in users. Administrators can always manage shared Operators.</p>
        <Show when={permissions()} fallback={<GrantFields title="Eligible manager" value={managers()} choices={choices()} onChange={setManagers} />}>
          <div class="operator-access-list"><For each={permissionFields}>{field =>
            <AccessRow id={`${modeId}-${field[0]}`} label={field[1]} summary={audienceSummary(permissions()![field[0]])} icon={field[3]} locked={!choices()}
              open={() => edit(field)} />}
          </For></div>
        </Show>
        <Show when={choices()}><div class="operator-access-list">
          <AccessRow label="Capability limits" summary="Actions, builds and data access" icon={mdiTuneVariant} open={button => navigate('limits', button)} />
        </div></Show>
      </div></Show>
      <Show when={editor()}>{field => <>
        <button type="button" class="operator-access-back" onClick={() => finish(false)}>
          <Icon path={mdiChevronLeft} size={17} aria-hidden="true" />Operator permissions</button>
        <fieldset class="operator-fields operator-permission" aria-labelledby={modeId}>
          <div class="admin-form-field"><label id={modeId} for={`${modeId}-mode`}>{field()[1]}</label>
            <select ref={mode} id={`${modeId}-mode`} aria-describedby={`${modeId}-help`} value={draft()!.mode}
              onChange={event => setDraft({ ...emptyGrant(), mode: event.currentTarget.value as Audience['mode'] })}>
              <option value="nobody">Nobody</option><option value="everyone">Everyone eligible</option>
              <option value="selected">{choices()?.allowGroups === false ? 'Selected users' : 'Selected users or groups'}</option>
            </select>
          </div>
          <p class="admin-help-text" id={`${modeId}-help`}>{field()[2]}</p>
          <Show when={draft()!.mode === 'selected'}><OperatorGrantPicker value={draft()!} choices={choices()}
            onChange={grant => setDraft({ ...grant, mode: 'selected' })} /></Show>
        </fieldset>
        <div class="operator-actions">
          <button type="button" class="admin-secondary-button" onClick={() => finish(false)}>Cancel</button>
          <button type="button" class="admin-primary-button" onClick={() => finish(true)}>Apply selection</button>
        </div>
      </>}</Show>
      <Show when={choices() && view() !== 'overview'}>
        <button type="button" class="operator-access-back" onClick={back}>
          <Icon path={mdiChevronLeft} size={17} aria-hidden="true" />{view() === 'limits' ? 'Back to Operator permissions' : 'Back to capability limits'}</button>
        <h3 ref={heading} tabindex="-1">{view() === 'limits' ? 'Capability limits' : view() === 'source' ? 'Source-specific limits' : 'Advanced limits'}</h3>
        <div hidden={view() !== 'limits'}>
          <fieldset class="operator-fields operator-access-card" data-tour="operator-max-actions"><legend>Maximum allowed actions</legend><p class="admin-help-text">These are upper limits, not permission to run an operator. Each operator and installation may narrow them; the person starting a run must also be authorized.</p>
            <ActionChoices choices={choices()?.capabilities.filter(name => !name.startsWith('mcp:')) ?? []}
              value={capabilities().filter(name => !name.startsWith('mcp:'))} onChange={values => setCapabilities([...values, ...portals()])} />
          </fieldset>
          <div class="operator-access-list">
            <AccessRow tour="operator-source-limits" label="Source-specific limits" summary="Private and curated Operators" icon={mdiLayersSearch} open={button => navigate('source', button)} />
            <AccessRow tour="operator-advanced-limits" label="Advanced limits" summary="Response size, MCP tools and request IDs" icon={mdiTuneVariant} open={button => navigate('advanced', button)} />
          </div>
        </div>
        <Show when={view() === 'source'}>
          <div class="operator-source-tabs" role="group" aria-label="Operator source">
            <button type="button" aria-pressed={source() === 'private' ? 'true' : 'false'} onClick={() => setSource('private')}>Private copies</button>
            <button type="button" aria-pressed={source() === 'curated' ? 'true' : 'false'} onClick={() => setSource('curated')}>Curated Operators</button>
          </div>
          <p class="admin-help-text">Private installations start blocked. Separate limits also apply to existing shared operators. Saving a reduction can stop their next run. These rules cannot grant access beyond the environment, package or installation.</p>
          <Show when={limits()} fallback={<button type="button" data-tour="operator-separate-limits" class="admin-secondary-button" onClick={() => setLimits({ private: emptySourceLimits(), curated: emptySourceLimits() })}>Set separate capability limits</button>}>
            <CapabilityLimits source={source()} value={limits()!} capabilities={capabilities()} onChange={setLimits} />
          </Show>
          <Show when={permissions() && source() === 'private'}>
            <OperatorSwitch label="Allow local builds and ZIP imports" checked={allowLocalBuilds()} disabled={!limits()} onChange={setAllowLocalBuilds}
              help={(!limits() ? 'Set separate capability limits first. ' : '')
                + 'Codeflare reproduces the build to check compiler compatibility, not authorship. Private permissions and limits still apply. Verified GitHub imports are separate.'
                + (compilerChanged() && !allowLocalBuilds() ? ' Saving will block new runs and activation of existing local copies.' : '')} />
          </Show>
        </Show>
        <Show when={view() === 'advanced'}>
          <div class="operator-access-card">
            <SourceResponseField label="Largest Dispatcher source response (bytes)" value={sourceResponseBytes()} max={api.MAX_SOURCE_RESPONSE_BYTES} onChange={setSourceResponseBytes} />
            <LineField label="Allowed MCP Portal tools" values={portals()} onChange={values => setCapabilities(previous => [...previous.filter(item => !item.startsWith('mcp:')), ...values])}
              hint="One exact mcp:portal:tool per line. Requires mediated requests, package approval and the owner’s connection." />
            <Show when={choices()?.allowGroups !== false}><details class="operator-scope-details"><summary>Conductor request IDs (advanced)</summary>
              <p class="admin-help-text">These are allowed names for Conductor requests, not profiles you create. At installation, an administrator selects one allowed ID. On every run, the requested session and storage must both name that same allowed ID or the run is denied. This does not create a session or configure storage; Codeflare builds those resources under its existing permissions. Dispatcher does not use these IDs.</p>
              <LineField label="Allowed request IDs" values={lines(resources())} onChange={values => setResources(values.join('\n'))} hint="One ID per line. Keep review-profile unless the package contract requires a different name; removing an ID can prevent installed runs." />
            </details></Show>
          </div>
        </Show>
      </Show>
      <Show when={!editor()}>
        <Show when={limitsConflict()}><p role="alert">Review capability limits. Turn off conflicting choices or restore their required actions before saving.</p></Show>
        <Show when={!validSourceBytes(sourceResponseBytes(), api.MAX_SOURCE_RESPONSE_BYTES)}><p role="alert">Enter a valid source response size in Advanced limits.</p></Show>
        <div class="operator-actions">
          <Show when={view() !== 'overview'} fallback={<small>{!choices() || stale() ? 'Read-only' : permissionsChanged() || limitsChanged() ? 'Unsaved changes' : 'Environment access'}</small>}>
            <button type="button" class="admin-secondary-button" onClick={() => { resetLimits(current()!); setView('overview'); restore(overviewTrigger); }}>Cancel</button>
          </Show>
          <button type="submit" class="admin-primary-button" disabled={!canSave()}><Icon path={mdiCheck} size={16} aria-hidden="true" />{saveLabel()}</button>
        </div>
      </Show>
    </fieldset></form></Show>
    <Show when={busy()}><p class="operator-message" role="status">Saving management access…</p></Show>
    <Show when={error()}><div role="alert" class={['operator-message', { 'operator-activity-state': !current() }]}>
      <p class="admin-help-text">{error()}</p><button class="admin-secondary-button" disabled={busy()} onClick={() => void load()}>Refresh management access</button></div></Show>
    <Show when={notice()}><p class="operator-message" data-state="saved" role="status">{notice()}</p></Show>
  </section>;
};
export default OperatorManagement;
