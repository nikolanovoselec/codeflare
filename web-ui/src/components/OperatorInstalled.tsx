import { For, Show, createEffect, createSignal, createUniqueId, onCleanup, onSettled, type Component } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import OperatorImport from './OperatorImport';
import OperatorCreate from './OperatorCreate';
import OperatorActivityResult from './OperatorActivityResult';
import OperatorSubmission from './OperatorSubmission';
import { mdiChevronDown, mdiChevronLeft, mdiCogOutline, mdiMagnify, mdiPlay, mdiPlus, mdiRefresh, mdiSourceBranch, mdiTagOutline } from '@mdi/js';
import { formatOperatorTime } from '../lib/operator-time';
import Icon from './Icon';
import { formatRunInterval, runSettingsHelp, runSettingsSaved } from './OperatorRunSettings';
import { activateApplicationRuns, deactivateApplicationRuns, getOperatorActivity } from '../api/operator-activities';
import OperatorApplicationFields from './OperatorApplicationFields';
import OperatorRecovery from './OperatorRecovery';
import OperatorActivityPages from './OperatorActivityPages';
import { ApiError } from '../api/fetch-helper';
import { capabilityTitle, failure } from '../lib/operator-presentation';
import { configureInstallation, enablePersonalInstallation, getPersonalSettings, savePersonalSettings,
  getInstallationActivityPreview, getManagedOperator, getOwnedActivity,
  listOperatorInstallations, prepareInstallationActivity, startInstallationActivity, type InstalledOperator } from '../api/operator-management';

interface Props { locked: (value: boolean) => void; opened: (id: string) => void; focusId?: string; back?: () => void }

/** Explicit role disclosure, using the incumbent Vault click/tap interaction, not its timers. */
const RoleHelp: Component<{ profile: InstalledOperator['profile'] }> = props => {
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [position, setPosition] = createSignal({ left: 12, top: 12, width: Math.min(288, window.innerWidth - 24) });
  let wrap: HTMLDivElement | undefined;
  let button: HTMLButtonElement | undefined;
  let note: HTMLDivElement | undefined;
  const role = () => props.profile === 'dispatcher' ? 'Dispatcher' : 'Conductor';
  const place = () => {
    if (!button || !open()) return;
    const rect = button.getBoundingClientRect();
    const width = Math.min(288, window.innerWidth - 24);
    const height = note?.getBoundingClientRect().height ?? 0;
    const below = rect.bottom + 8;
    setPosition({ width, left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      top: Math.max(12, below + height <= window.innerHeight - 12 ? below : rect.top - height - 8) });
  };
  createEffect(open, visible => {
    if (!visible) return;
    queueMicrotask(place);
    const outside = (event: MouseEvent) => {
      if (event.target instanceof Node && !wrap?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Capture before the containing dropdown's document listener.
      event.preventDefault(); event.stopImmediatePropagation(); setOpen(false); button?.focus();
    };
    document.addEventListener('click', outside, true);
    document.addEventListener('keydown', escape, true);
    document.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('click', outside, true);
      document.removeEventListener('keydown', escape, true);
      document.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  });
  return <div ref={wrap} class="operator-role">
    <button ref={button} type="button" class="operator-role-button" aria-label={`About ${role()}`}
      aria-expanded={open() ? 'true' : 'false'} aria-controls={id} aria-describedby={open() ? id : undefined}
      onClick={() => { setOpen(value => !value); button?.focus(); }}>{props.profile === 'dispatcher' ? 'D' : 'C'}</button>
    <Show when={open()}><div ref={note} id={id} role="note" class="operator-role-help"
      style={{ left: `${position().left}px`, top: `${position().top}px`, width: `${position().width}px` }}>
      <strong>{role()}</strong>
      <p>{props.profile === 'dispatcher'
        ? 'Runs an installed workflow without a workspace container, using only its approved capabilities and the invoking person’s permissions.'
        : 'Coordinates an installed workflow that can use owned sessions and containers, within its approved capabilities and the invoking person’s permissions.'}</p>
    </div></Show>
  </div>;
};

/** REQ-OPERATOR-209: Administration owns explicit activation of shared installations. */
const Scheduling: Component<{ item: InstalledOperator; blocked: boolean; onPending: (pending: boolean) => void; saved: (message: string) => void }> = props => {
  const configId = createUniqueId();
  const [expanded, setExpanded] = createSignal(false);
  const { data: details, loading: detailsLoading, failed: detailsFailed } = createRequest(() => expanded() && props.item.canManage ? props.item.operatorId : null, getManagedOperator);
  const installation = () => details()?.installations.find(item => item.id === props.item.id);
  const definition = () => details()?.releases.find(release => release.id === installation()?.releaseId)?.application;
  const [configuration, setConfiguration] = createSignal<Record<string, unknown>>({});
  createEffect(installation, item => { setConfiguration(structuredClone(item?.configuration ?? {})); });
  const dirty = () => JSON.stringify(configuration()) !== JSON.stringify(installation()?.configuration ?? {});
  const [pending, setPending] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [saveUnconfirmed, setSaveUnconfirmed] = createSignal(false);
  let alive = true;
  onCleanup(() => { alive = false; });
  const save = async () => {
    if (props.blocked || pending() || saveUnconfirmed() || !props.item.canManage || !dirty()) return;
    const item = props.item;
    const currentScope = () => alive && props.item.id === item.id && props.item.revision === item.revision && props.item.canManage;
    setPending(true); props.onPending(true); setMessage('');
    try {
      const current = installation();
      if (!current || current.revision !== item.revision) throw new ApiError('Revision changed', 409, 'Conflict');
      await configureInstallation(current.id, { revision: current.revision, policy: current.policy, configuration: configuration() });
      if (currentScope()) props.saved(runSettingsSaved);
    } catch (error) {
      if (currentScope()) {
        setSaveUnconfirmed(true);
        setMessage(error instanceof ApiError && error.status === 409 ? 'Installation revision changed. Refresh before saving again.'
          : 'Run settings save not confirmed. Refresh before acting.');
      }
    } finally { if (alive) { setPending(false); props.onPending(false); } }
  };
  return <section class="operator-scheduling" aria-label="Automatic runs">
    <div class="operator-dropdown-heading"><span>Automatic runs: {props.item.automaticRuns ? 'saved on' : 'off'}</span>
      <Show when={props.item.canManage}><button type="button" disabled={props.blocked} aria-expanded={expanded() ? 'true' : 'false'} aria-controls={configId}
        onClick={() => setExpanded(value => !value)}><Icon path={mdiCogOutline} size={16} aria-hidden="true" />Configure</button></Show>
    </div>
    <Show when={!props.item.canManage}><p>Management permission required to change scheduling.</p></Show>
    <Show when={props.item.canManage && expanded()}><form id={configId} class="operator-scheduling-fields"
      onSubmit={event => { event.preventDefault(); if (event.currentTarget.checkValidity()) void save(); }}>
      <Show when={detailsLoading()}><p role="status">Loading run settings…</p></Show>
      <Show when={detailsFailed()}><p role="alert">Run settings unavailable. Refresh before saving.</p></Show>
      <Show when={definition()?.configurationSchema}>{schema => <fieldset disabled={props.blocked || pending() || saveUnconfirmed()}>
        <OperatorApplicationFields schema={schema()} value={configuration()} schedule={definition()?.schedule} onChange={setConfiguration} />
        <Show when={dirty()}><small>{runSettingsHelp}</small>
          <button type="submit">Save run settings</button>
        </Show>
      </fieldset>}</Show>
      <Show when={message()}><p role="status">{message()}</p></Show>
    </form></Show>
  </section>;
};

type SettingsProps = { item: InstalledOperator; blocked: boolean; onPending: (pending: boolean) => void; saved: (message: string) => void };
const PersonalSettings: Component<SettingsProps & { configure?: boolean }> = props => {
  const id = createUniqueId();
  const [expanded, setExpanded] = createSignal(!!props.configure && !!props.item.application?.configurationSchema);
  const [configuration, setConfiguration] = createSignal<Record<string, unknown>>({});
  const { data: settings, loading, failed } = createRequest(() => expanded() ? props.item.id : null, getPersonalSettings,
    value => setConfiguration(structuredClone(value.configuration)));
  const [error, setError] = createSignal('');
  const current = () => settings()?.revision === props.item.revision && !loading() && !failed();
  const locked = () => props.blocked || !!error();
  const status = () => props.item.automaticRunStatus ?? 'unconfirmed';
  const changeSchedule = async () => {
    const item = props.item;
    if (locked() || expanded() || !item.canActivateAutomaticRuns || status() === 'unconfirmed') return;
    const command = { installationId: item.id, revision: item.revision };
    props.onPending(true);
    try {
      if (status() === 'active') {
        const stopped = await deactivateApplicationRuns(command);
        if (stopped.revision !== item.revision + 1) throw new Error('Unconfirmed schedule change');
        props.saved('Schedule stopped. Manual runs are still enabled.');
      } else {
        await activateApplicationRuns(command);
        props.saved('Schedule request accepted. Check its current status below.');
      }
    } catch { setError('Schedule change not confirmed. Refresh installations before trying again.'); }
    finally { props.onPending(false); }
  };
  const mutate = async (action: 'save' | 'enable' | 'disable') => {
    if (locked() || action === 'save' && !current()) return;
    const item = props.item;
    props.onPending(true);
    try {
      const saved = action === 'save' ? await savePersonalSettings(item.id, item.revision, configuration())
        : await enablePersonalInstallation(item.id, item.revision, action === 'enable');
      if (saved.enabled !== (action === 'enable') || saved.revision !== item.revision + 1) throw new Error('Unconfirmed change');
      props.saved(action === 'save' ? 'Settings saved. This copy is disabled until you enable it.'
        : saved.enabled ? 'Enabled for manual runs. No run started.' : 'Disabled for future runs.');
    } catch (cause) { setError(failure(cause, true)); }
    finally { props.onPending(false); }
  };
  return <section class="operator-scheduling" aria-label="Personal settings">
    <div class="operator-dropdown-heading">
      <Show when={props.item.application?.configurationSchema}>
        <button type="button" aria-expanded={expanded() ? 'true' : 'false'} aria-controls={id} disabled={props.blocked}
          onClick={() => setExpanded(value => !value)}><Icon path={mdiCogOutline} size={16} aria-hidden="true" />Configure</button>
      </Show>
      <button type="button" disabled={locked() || !props.item.enabled && (!props.item.approved || !!props.item.restriction
        || !props.item.application || expanded())} onClick={() => void mutate(props.item.enabled ? 'disable' : 'enable')}>
        {props.item.enabled ? 'Disable' : 'Enable'}
      </button>
    </div>
    <div id={id} hidden={!expanded()}>
      <Show when={expanded()}>
        <Show when={!loading()} fallback={<p role="status">Loading settings…</p>}>
          <Show when={current()} fallback={<p role="alert">Settings unavailable or changed. Refresh installations.</p>}>
            <form class="operator-scheduling-fields" onSubmit={event => {
              event.preventDefault(); if (event.currentTarget.checkValidity()) void mutate('save');
            }}>
              <fieldset disabled={locked()}>
                <OperatorApplicationFields schema={props.item.application!.configurationSchema!} value={configuration()}
                  schedule={props.item.application?.schedule} onChange={setConfiguration} />
                <small class="operator-catalog-note">Saving disables this copy. It won’t start a run or schedule.</small>
                <button type="submit" class="operator-primary-action">Save settings</button>
              </fieldset>
            </form>
          </Show>
        </Show>
      </Show>
    </div>
    <Show when={!expanded() && props.item.application?.schedule}>
      <Show when={props.item.automaticRuns && props.item.repetitionIntervalSeconds}
        fallback={<small>Schedule off. Configure an interval to request automatic runs.</small>}>
        {seconds => <>
          <div class="operator-dropdown-heading">
            <span>Every {formatRunInterval(seconds())} · {status()}</span>
            <Show when={props.item.canActivateAutomaticRuns && status() !== 'unconfirmed'}>
              <button type="button" disabled={locked()} onClick={() => void changeSchedule()}>
                {status() === 'active' ? 'Stop schedule' : status() === 'expired' ? 'Reauthorize schedule' : 'Activate schedule'}
              </button>
            </Show>
          </div>
          <small>{status() === 'unconfirmed' ? 'Refresh installations to check the schedule.'
            : !props.item.enabled ? 'Enable manual runs before activating this schedule.'
            : !props.item.canActivateAutomaticRuns ? 'Scheduling requires permission and an approved automation policy.'
            : status() === 'expired' ? 'Your previous authorization expired. Reauthorize to resume automatic runs.'
            : status() === 'active' ? 'Runs without an open workspace until authorization expires.'
            : 'Activation starts the first run shortly and repeats until authorization expires.'}</small>
        </>}
      </Show>
    </Show>
    <Show when={error()}><p role="alert">{error()}</p></Show>
  </section>;
};

const InstalledSettings: Component<SettingsProps> = props =>
  <Show when={props.item.application?.controlVersion === 1 && props.item.automaticRuns !== null}
    fallback={<p>Automatic runs: <strong>Not configurable</strong></p>}>
    <Scheduling item={props.item} blocked={props.blocked} onPending={props.onPending} saved={props.saved} />
  </Show>;

/** Capabilities stay in this request's closure, never in markup or persistent UI state. */
const ManualRun: Component<Props & { item: InstalledOperator; back: () => void }> = props => {
  const { data: preview, loading: previewLoading, failed: previewFailed } = createRequest(() => props.item.id, getInstallationActivityPreview);
  const [invocation, setInvocation] = createSignal<Record<string, unknown>>({});
  let inputForm: HTMLFormElement | undefined;
  let back: HTMLButtonElement | undefined;
  onSettled(() => { back?.focus(); });
  const [attempted, setAttempted] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [preparedId, setPreparedId] = createSignal<string>();
  const [observed, setObserved] = createSignal<string>();
  const valid = () => preview()?.application?.controlVersion === 1
    && (props.item.origin !== 'private' && props.item.origin !== 'catalog' || preview()?.revision === props.item.revision);
  const inspect = async () => {
    const id = preparedId();
    if (!id || pending()) return;
    setPending(true);
    try {
      const detail = await getOwnedActivity(id);
      if (detail.activityId !== id) throw new Error('Foreign activity');
      if (detail.executionStatus === 'unknown') {
        setMessage(`Activity ${id}: outcome unknown. Keep inspecting this exact activity; no new run is authorized.`);
        return;
      }
      setObserved(detail.executionStatus); setMessage(`Activity ${id}: ${detail.executionStatus}. No new run was started.`);
      props.locked(false);
    } catch { setMessage('Prepared activity unavailable. Inspect this same activity again; do not start another run.'); }
    finally { setPending(false); }
  };
  const start = async () => {
    if (attempted() || pending() || !valid() || !inputForm?.reportValidity()) return;
    setAttempted(true); setPending(true); props.locked(true); setMessage('');
    try {
      const prepared = await prepareInstallationActivity(props.item.id, invocation(), preview()?.revision);
      setPreparedId(prepared.activityId);
      try {
        await startInstallationActivity(prepared.activityId, prepared.startCapability);
        props.locked(false); props.opened(prepared.activityId);
      } catch { setMessage('Start response uncertain. Inspect the prepared activity before any further action.'); }
    } catch {
      setMessage('Preparation not confirmed. No known activity can authorize a retry. Refresh installations before a new review.');
      props.locked(false);
    } finally { setPending(false); }
  };
  return <div class="operator-dropdown-body operator-manual-review">
    <button ref={back} type="button" class="operator-back-action" disabled={pending() || !!preparedId() && !observed()} onClick={props.back}><Icon path={mdiChevronLeft} size={18} aria-hidden="true" />Back to My Operators</button>
    <h3>Start a manual run</h3>
    <p>Review one invocation. Automatic scheduling is a separate setting.</p>
    <Show when={!previewLoading()} fallback={<p role="status">Loading invocation…</p>}>
      <Show when={!previewFailed() && valid()} fallback={<p role="alert">Installation changed or invocation unavailable. Return to My Operators and refresh.</p>}>
        <h4>{preview()?.name}</h4><p>{preview()?.version} · {props.item.installationName}</p>
        <form ref={inputForm} onSubmit={event => { event.preventDefault(); void start(); }}>
          <OperatorApplicationFields schema={preview()?.inputSchema ?? {}} value={invocation()}
            onChange={setInvocation} disabled={attempted()} />
        </form>
        <p class="operator-effect-notice">{preview()?.description}</p>
        <p>Automatic runs: {props.item.automaticRuns === true ? props.item.automaticRunStatus ?? 'unconfirmed' : props.item.automaticRuns === false ? 'off' : 'not configurable'} — unchanged by this run.</p>
        <p>The current installation permissions and revision are checked again at preparation and start.</p>
        <div class="operator-dropdown-actions"><button type="button" disabled={pending() || !!preparedId() && !observed()} onClick={props.back}>Cancel</button>
          <button type="button" class="operator-primary-action" disabled={attempted() || !valid()} onClick={() => void start()}>{pending() ? 'Starting…' : 'Start one run'}</button></div>
      </Show>
    </Show>
    <Show when={message()}><p role="status">{message()}</p></Show>
    <Show when={preparedId() && !observed() && !pending()}><button type="button" onClick={() => void inspect()}>Inspect prepared activity</button></Show>
    <Show when={observed()}><button type="button" onClick={() => props.opened(preparedId()!)}>View prepared activity</button></Show>
  </div>;
};

/** Inspect only on demand. A reserved ID alone never implies a start, result or absence of effects. */
const PrivateTest: Component<{ activityId: string; operatorId: string; blocked: boolean; opened: Props['opened'] }> = props => {
  const [expanded, setExpanded] = createSignal(false);
  const id = createUniqueId();
  const { data, loading, failed } = createRequest(() => expanded() ? props.activityId : null, getOperatorActivity);
  const result = () => {
    const item = data();
    return !failed() && item?.activityId === props.activityId && item.operatorId === props.operatorId ? item : undefined;
  };
  return <section class="operator-private-test" aria-label="Test run">
    <div class="operator-dropdown-heading"><span>Created with Codeflare</span>
      <button type="button" aria-controls={id} aria-expanded={expanded() ? 'true' : 'false'} disabled={props.blocked}
        onClick={() => setExpanded(value => !value)}>{expanded() ? 'Hide test' : 'Review test'}</button></div>
    <div hidden={!expanded()} id={id}>
      <Show when={expanded()}><Show when={!loading()} fallback={<p role="status">Checking test run…</p>}>
        <Show when={result()} fallback={<p role="alert">Test result unavailable for this version.</p>}>
          {run => <>
            <div class="operator-dropdown-heading"><h5>Test run</h5><span class="operator-run-status" data-status={run().executionStatus}>{run().executionStatus}</span></div>
            <Show when={run().result != null}><OperatorActivityResult result={run().result} /></Show>
            <button type="button" disabled={props.blocked} onClick={() => props.opened(run().activityId)}>View test run</button>
          </>}
        </Show>
      </Show></Show>
    </div>
  </section>;
};

const OperatorInstalled: Component<Props> = props => {
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [search, setSearch] = createSignal('');
  const [loadedAt, setLoadedAt] = createSignal<number>();
  const { data: current, loading, failed: error, refetch } = createRequest(() => ({ cursor: cursor(), focus: props.focusId }),
    value => listOperatorInstallations(value.cursor, value.focus), () => setLoadedAt(Date.now()));
  const visible = () => {
    const query = search().trim().toLowerCase();
    return (current()?.items ?? []).filter(item => [item.name, item.installationName, item.repository]
      .some(value => value?.toLowerCase().includes(query)));
  };
  const [pending, setPending] = createSignal(false);
  const changePending = (value: boolean) => { setPending(value); props.locked(value); };
  const refresh = () => { if (!pending()) void refetch(); };
  const [notice, setNotice] = createSignal('');
  const [selected, setSelected] = createSignal<InstalledOperator>();
  const [submitting, setSubmitting] = createSignal<InstalledOperator>();
  let inventory: HTMLDivElement | undefined;
  const [importing, setImporting] = createSignal<'create' | 'import'>();
  let importTrigger: HTMLButtonElement | undefined;
  let createTrigger: HTMLButtonElement | undefined;
  const closeImport = (message?: string) => {
    const creating = importing() === 'create';
    setImporting(undefined);
    if (message) {
      setNotice(message); setSearch(''); setPrevious([]);
      if (cursor()) setCursor(null); else void refetch();
    }
    queueMicrotask(() => (creating ? createTrigger : importTrigger)?.focus());
  };
  onSettled(() => () => { props.locked(false); });
  return <Show when={submitting()} fallback={<Show when={selected()} fallback={<Show when={!importing()} fallback={
    <Show when={importing() === 'create'} fallback={<OperatorImport github={!!current()?.canImportGithub && !error()}
      local={!!current()?.canImportLocal && !error()} pending={changePending} close={closeImport} />}>
      <OperatorCreate local={!!current()?.canImportLocal && !error()} github={!!current()?.canImportGithub && !error()} pending={changePending} close={closeImport} />
    </Show>}><>
    <Show when={!props.focusId} fallback={<button type="button" class="operator-back-action" disabled={pending()} onClick={props.back}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>}>
    <label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" /><input type="search" disabled={pending()} aria-label="Find an installed operator" placeholder="Find an installed operator…" value={search()}
      onInput={event => setSearch(event.currentTarget.value)} /></label>
    <Show when={search() || cursor() || current()?.cursor}><small class="operator-dropdown-muted">Search applies to the current page.</small></Show>
    <Show when={(current()?.canImportGithub || current()?.canImportLocal) && !error()}>
      <div class="operator-import-actions">
        <button type="button" class="operator-primary-action" ref={createTrigger} disabled={pending() || loading()}
          onClick={() => { setNotice(''); setImporting('create'); }}><Icon path={mdiPlus} size={16} aria-hidden="true" />Create with Codeflare</button>
        <button type="button" ref={importTrigger} disabled={pending() || loading()}
          onClick={() => { setNotice(''); setImporting('import'); }}><Icon path={mdiChevronDown} size={16} aria-hidden="true" />Import</button></div>
    </Show>
    <div class="operator-dropdown-heading"><h3 aria-label="My Operators">Installed</h3>
      <Show when={!loading() && !error()}><small>{visible().length} {visible().length === 1 ? 'operator' : 'operators'} on this page</small></Show>
    </div>
    </Show>
    <div ref={inventory} class="operator-dropdown-body">
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!loading()} fallback={<p role="status">Loading installations…</p>}>
      <Show when={!error()} fallback={<div role="alert"><strong>Installations unavailable</strong><p>Readiness cannot be treated as current.</p><button type="button" onClick={refresh}>Retry installations</button></div>}>
        <Show when={visible().length} fallback={<p>{current()?.items.length ? 'No matching installed operators on this page.' : 'No installed operators on this page.'}</p>}>
          <For each={visible()}>{item => <article class="operator-installed-item" aria-label={item.installationName}>
            <header class="operator-installed-header">
              <Icon path={item.trust === 'github-release' ? mdiSourceBranch : mdiTagOutline} class="operator-catalog-mark" size={17} aria-hidden="true" />
              <div class="operator-installed-identity"><div class="operator-dropdown-heading"><h4>{item.name}</h4><span>{item.version ?? 'Version unavailable'}</span></div>
                <div class="operator-copy-context"><Show when={item.origin}><span>{item.origin === 'catalog' ? 'Catalog' : item.origin === 'private' ? 'Private' : 'Shared'}</span></Show>
                  <Show when={item.installationName !== item.name}><span>{item.installationName}</span></Show><Show when={item.repository}><span>{item.repository}</span></Show></div>
                <p class="operator-copy-status" data-enabled={!!(item.approved && item.enabled && !item.restriction)}>{!item.approved ? 'Approval required' : !item.enabled ? 'Disabled' : 'Enabled'}</p>
                <Show when={item.trust === 'local-build'}><small>Local build · Publisher not verified</small></Show>
                <Show when={item.trust === 'github-release'}><small>Verified GitHub release · {item.repositoryUrl}</small></Show>
                <Show when={item.requestedCapabilities?.length}><small>Requests: {item.requestedCapabilities!.map(name => capabilityTitle[name] ?? name).join(', ')}</small></Show>
                <Show when={item.restriction}><small>Blocked by Capability Limits: {item.restriction}</small></Show>
              </div>
              <RoleHelp profile={item.profile} />
            </header>
            <Show when={item.origin === 'private' && item.testActivityId}>{id =>
              <PrivateTest activityId={id()} operatorId={item.operatorId} blocked={pending()} opened={props.opened} />}
            </Show>
            <Show when={item.origin === 'private' || item.origin === 'catalog'} fallback={<InstalledSettings item={item} blocked={pending()} onPending={changePending} saved={message => { setNotice(message); void refetch(); }} />}>
              <PersonalSettings item={item} configure={props.focusId === item.id && !notice()} blocked={pending()} onPending={changePending} saved={message => { setNotice(message); void refetch(); }} />
            </Show>
            <Show when={item.origin === 'private' && item.approved && !item.restriction
              && (item.trust === 'local-build' ? current()?.canImportLocal : current()?.canImportGithub)}>
              <button type="button" disabled={pending()} data-submit={item.id} onClick={() => { setNotice(''); setSubmitting(item); }}>Submit to Catalog</button>
            </Show>
            <footer class="operator-installed-manual" role="group" aria-label="Installed actions">
              <Show when={item.application?.controlVersion !== 1}><span>Install a compatible release before starting.</span></Show>
              <Show when={item.canManage && item.application?.recovery}><OperatorRecovery
                installationId={item.id} revision={item.revision} recovery={item.application!.recovery!}
                blocked={pending()} onPending={changePending} /></Show>
              <Show when={item.application?.controlVersion === 1}>
                <button type="button" data-run-once={item.id} class="operator-primary-action" disabled={pending() || !item.canInvoke || !item.enabled || !item.approved || !!item.restriction}
                  onClick={() => { if (!pending() && item.canInvoke && item.enabled && item.approved && !item.restriction && item.application?.controlVersion === 1) setSelected(item); }}><Icon path={mdiPlay} size={16} aria-hidden="true" />Run once</button>
              </Show>
            </footer>
            <Show when={!item.canInvoke}><small>Invocation permission required. Management access does not grant invocation.</small></Show>
            <Show when={item.origin !== 'private' && item.origin !== 'catalog' && !item.canManage && item.automaticRuns === null}><small>Management permission required to configure installations.</small></Show>
          </article>}</For>
        </Show>
        <OperatorActivityPages label="Installation pages" hasNewer={previous().length > 0} hasNext={!!current()?.cursor}
          onNewer={() => { if (pending()) return; const values = previous(); setCursor(values[values.length - 1]); setPrevious(values.slice(0, -1)); }}
          onNext={() => { if (pending()) return; setPrevious(values => [...values, cursor()]); setCursor(current()!.cursor); }} />
        <Show when={!props.focusId}><p class="operator-dropdown-muted">Run once when needed. Automatic runs are optional and configured separately.</p></Show>
        <Show when={current()?.items.some(item => item.canManage)}>
          <footer><a href="/operators">Manage installations</a></footer>
        </Show>
      </Show>
    </Show>
    </div>
    <div class="operator-dropdown-actions"><small>{error() ? 'Update unavailable' : loadedAt() ? `Updated ${formatOperatorTime(loadedAt()!)}` : 'Waiting for update'}</small>
      <button type="button" aria-label="Refresh installations" disabled={pending() || loading()} onClick={refresh}><Icon path={mdiRefresh} size={16} aria-hidden="true" />Refresh</button>
    </div></></Show>}>
    {item => <ManualRun {...props} item={item()} opened={id => { setSelected(undefined); props.opened(id); }} back={() => {
      const id = item().id;
      setSelected(undefined);
      queueMicrotask(() => inventory?.querySelector<HTMLButtonElement>(`[data-run-once="${id}"]`)?.focus());
    }} />}
  </Show>}>
    {item => <OperatorSubmission item={item()} pending={changePending} close={message => {
      const id = item().id;
      setSubmitting(undefined); setNotice(message ?? '');
      queueMicrotask(() => inventory?.querySelector<HTMLButtonElement>(`[data-submit="${id}"]`)?.focus());
    }} />}
  </Show>;
};
export default OperatorInstalled;
