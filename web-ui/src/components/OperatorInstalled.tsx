import { For, Show, createEffect, createMemo, createSignal, createUniqueId, onCleanup, onSettled, untrack, type Component, type ParentComponent } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import OperatorImport from './OperatorImport';
import OperatorCreate from './OperatorCreate';
import OperatorActivityResult from './OperatorActivityResult';
import OperatorSubmission from './OperatorSubmission';
import OperatorUpdates, { UpdateSummary, type UpdateScope } from './OperatorUpdates';
import { mdiChevronLeft, mdiCogOutline, mdiDeleteOutline, mdiMagnify, mdiMinusCircleOutline, mdiPlay,
  mdiPlus, mdiRefresh, mdiUpload } from '@mdi/js';
import { OperatorMark } from './OperatorCardTitle';
import { formatOperatorTime } from '../lib/operator-time';
import Icon from './Icon';
import { formatRunInterval, runSettingsHelp, runSettingsSaved } from './OperatorRunSettings';
import { activateApplicationRuns, deactivateApplicationRuns, getOperatorActivity } from '../api/operator-activities';
import OperatorApplicationFields from './OperatorApplicationFields';
import OperatorInvocationFields, { invocationReview } from './OperatorInvocationFields';
import OperatorRecovery from './OperatorRecovery';
import OperatorActivityPages from './OperatorActivityPages';
import { ApiError } from '../api/fetch-helper';
import { capabilityTitle, failure } from '../lib/operator-presentation';
import { configureInstallation, enablePersonalInstallation, getPersonalSettings, savePersonalSettings,
  getInstallationActivityPreview, getManagedOperator, getOwnedActivity, dismissSharedInstallation, removePersonalInstallation, renamePersonalInstallation,
  listOperatorInstallations, prepareInstallationActivity, startInstallationActivity, type InstalledOperator } from '../api/operator-management';

interface Props { dirty?: (value: boolean) => void; locked: (value: boolean) => void; opened: (id: string) => void;
  configureCopy?: (id: string) => void; focusId?: string; back?: () => void; confirmDiscard?: (action: () => void) => void }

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
      if (event.target instanceof Node && !wrap?.contains(event.target)) {
        setOpen(false);
        if (event.target instanceof Element && event.target.classList.contains('operator-activity-backdrop')) {
          event.stopPropagation(); button?.focus();
        }
      }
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
const Scheduling: Component<SettingsProps> = props => {
  const configId = props.settingsId;
  const expanded = () => props.expanded;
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
  createEffect(() => expanded() && !!installation() && dirty(), props.dirty);
  onCleanup(() => { alive = false; props.dirty(false); });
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
    <div class="operator-dropdown-heading"><span>Automatic runs: {props.item.automaticRuns ? 'saved on' : 'off'}</span></div>
    <Show when={!props.item.canManage}><p>Management permission required to change scheduling.</p></Show>
    <Show when={props.item.canManage && expanded()}><form id={configId} class="operator-scheduling-fields"
      onSubmit={event => { event.preventDefault(); if (event.currentTarget.checkValidity()) void save(); }}>
      <Show when={detailsLoading()}><p role="status">Loading run settings…</p></Show>
      <Show when={detailsFailed()}><p role="alert">Run settings unavailable. Refresh before saving.</p></Show>
      <Show when={definition()?.configurationSchema}>{schema => <fieldset disabled={props.blocked || pending() || saveUnconfirmed()}>
        <OperatorApplicationFields schema={schema()} value={configuration()} schedule={definition()?.schedule} onChange={setConfiguration} />
        <Show when={dirty()}><small id={`${configId}-help`}>{runSettingsHelp}</small>
          <div class="operator-dropdown-actions">
            <button type="button" aria-label="Cancel configuration" onClick={props.cancel}>Cancel</button>
            <button type="submit" class="operator-primary-action" aria-describedby={`${configId}-help`}>Save run settings</button>
          </div>
        </Show>
      </fieldset>}</Show>
      <Show when={message()}><p role="status">{message()}</p></Show>
    </form></Show>
  </section>;
};

type SettingsProps = { item: InstalledOperator; expanded: boolean; settingsId: string; cancel: () => void;
  blocked: boolean; onPending: (pending: boolean) => void;
  saved: (message: string, options?: { removed?: boolean; focusSwitch?: string }) => void; dirty: (value: boolean) => void };
const PersonalSettings: ParentComponent<SettingsProps & { error?: string;
  onError: (message: string) => void; renamed: (name: string) => void }> = props => {
  const id = props.settingsId;
  const expanded = () => props.expanded;
  const [configuration, setConfiguration] = createSignal<Record<string, unknown>>({});
  const [name, setName] = createSignal(untrack(() => props.item.installationName));
  createEffect(expanded, open => { if (!open) setName(untrack(() => props.item.installationName)); });
  let writing = false;
  const hasSettings = () => !!props.item.application?.configurationSchema;
  const { data: settings, loading, failed } = createRequest(() => expanded() && hasSettings() ? props.item.id : null, getPersonalSettings,
    value => setConfiguration(structuredClone(value.configuration)));
  const current = () => settings()?.revision === props.item.revision && !loading() && !failed();
  const locked = () => props.blocked || !!props.error;
  const changedName = () => props.item.origin === 'private' && name().trim() !== props.item.installationName;
  const canRename = () => changedName() && !!name().trim() && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name());
  createEffect(() => expanded() && (changedName() || current() && JSON.stringify(configuration()) !== JSON.stringify(settings()?.configuration)), props.dirty);
  onCleanup(() => props.dirty(false));
  const status = () => props.item.automaticRunStatus ?? 'unconfirmed';
  const interval = () => props.item.application?.schedule && props.item.automaticRuns && props.item.repetitionIntervalSeconds;
  const canEnable = () => props.item.approved && !props.item.restriction && !!props.item.application && !expanded();
  const review = () => props.item.requestedCapabilities?.includes('catalog-review') === true;
  const [consenting, setConsenting] = createSignal(false);
  let consentTrigger: HTMLButtonElement | undefined;
  let cancelConsent: HTMLButtonElement | undefined;
  const changeSchedule = async () => {
    const item = props.item;
    if (writing || locked() || !item.canActivateAutomaticRuns || status() === 'unconfirmed' || expanded() && status() !== 'active') return;
    writing = true;
    const command = { installationId: item.id, revision: item.revision };
    props.onPending(true);
    try {
      if (status() === 'active') {
        const stopped = await deactivateApplicationRuns(command);
        if (stopped.revision !== item.revision + 1) throw new Error('Unconfirmed schedule change');
        props.saved('Schedule stopped. Manual runs are still enabled.');
      } else {
        await activateApplicationRuns(review() ? { ...command, catalogReview: true } : command);
        props.saved('Schedule request accepted. Check its current status below.');
      }
    } catch { props.onError('Schedule change not confirmed. Refresh installations before trying again.'); }
    finally { writing = false; props.onPending(false); }
  };
  const mutate = async (action: 'save' | 'enable' | 'disable' | 'rename') => {
    if (writing || locked() || action === 'enable' && !canEnable()
      || action === 'save' && (!current() || changedName()) || action === 'rename' && !canRename()) return;
    const item = props.item;
    writing = true;
    props.onPending(true);
    try {
      if (action === 'rename') {
        const saved = await renamePersonalInstallation(item, name().trim());
        setName(saved.installationName);
        props.renamed(saved.installationName);
        return;
      }
      const saved = action === 'save' ? await savePersonalSettings(item.id, item.revision, configuration())
        : await enablePersonalInstallation(item.id, item.revision, action === 'enable');
      if (saved.enabled !== (action === 'enable') || saved.revision !== item.revision + 1) throw new Error('Unconfirmed change');
      if (action === 'save') props.saved('Settings saved. This copy is disabled until you enable it.');
      else props.saved(saved.enabled ? 'Enabled for manual runs. No run started. Activate the schedule separately.'
        : 'Disabled for future runs. Check Runs for work already started.', { focusSwitch: item.id });
    } catch (cause) {
      props.onError(failure(cause, true));
    } finally { writing = false; props.onPending(false); }
  };
  return <>
    <div class="operator-personal-status">
      <div class="operator-dropdown-heading">
        <button type="button" role="switch" class="operator-enable-switch" data-enable-copy={props.item.id}
          aria-label={`Enabled for ${props.item.installationName}`} aria-checked={props.item.enabled ? 'true' : 'false'}
          aria-describedby={`${id}-effects${props.item.application?.schedule ? ` ${id}-schedule-status` : ''}`}
          disabled={locked() || !props.item.enabled && !canEnable()} onClick={() => void mutate(props.item.enabled ? 'disable' : 'enable')}>
          <span class={`toggle${props.item.enabled ? ' toggle-on' : ''}`} aria-hidden="true"><span class="toggle-thumb" /></span>
          <span id={`${id}-state`} data-enabled={props.item.approved && props.item.enabled && !props.item.restriction ? 'true' : undefined}>
            {props.item.enabled ? 'Enabled' : 'Disabled'}
          </span>
        </button>
        <Show when={props.item.application?.schedule}>
          <small id={`${id}-schedule-status`}>Schedule {interval() ? status() : 'off'}</small>
        </Show>
      </div>
      <small id={`${id}-effects`}>{props.item.enabled ? 'Off blocks new manual and scheduled runs. Active runs may finish.'
        : 'Turning on allows manual runs only.'}</small>
    </div>
    <section class="operator-copy-editor" id={id} aria-label="Personal settings" hidden={!expanded()}>
      <Show when={expanded()}>
        {props.children}
        <Show when={props.item.origin === 'private'}>
          <form class="operator-scheduling-fields" onSubmit={event => { event.preventDefault(); void mutate('rename'); }}>
            <label>Copy name<input type="text" autocomplete="off" required maxlength="256" disabled={locked()}
              value={name()} onInput={event => setName(event.currentTarget.value)} /></label>
            <button type="submit" disabled={locked() || !canRename()}>Save name</button>
          </form>
        </Show>
        <Show when={hasSettings()}>
          <Show when={!loading()} fallback={<p role="status">Loading settings…</p>}>
            <Show when={current()} fallback={<p role="alert">Settings unavailable or changed. Refresh installations.</p>}>
              <form class="operator-scheduling-fields" onSubmit={event => {
                event.preventDefault(); if (event.currentTarget.checkValidity()) void mutate('save');
              }}>
                <fieldset disabled={locked()}>
                  <OperatorApplicationFields schema={props.item.application!.configurationSchema!} value={configuration()}
                    schedule={props.item.application?.schedule} onChange={setConfiguration} />
                  <small id={`${id}-save`}>Saving disables this copy. It won’t start a run or schedule.</small>
                  <Show when={changedName()}><small id={`${id}-rename`} role="status">Save or revert the copy name before saving settings.</small></Show>
                  <div class="operator-dropdown-actions">
                    <button type="button" aria-label="Cancel configuration" onClick={props.cancel}>Cancel</button>
                    <button type="submit" class="operator-primary-action" disabled={changedName()}
                      aria-describedby={changedName() ? `${id}-rename ${id}-save` : `${id}-save`}>Save settings</button>
                  </div>
                </fieldset>
              </form>
            </Show>
          </Show>
        </Show>
      </Show>
    </section>
    <Show when={(!expanded() || status() === 'active') && interval()}>
        {seconds => <div class="operator-scheduling">
          <div class="operator-dropdown-heading">
            <span>Every {formatRunInterval(seconds())}</span>
            <Show when={props.item.canActivateAutomaticRuns && status() !== 'unconfirmed'}>
              <button type="button" ref={consentTrigger} data-tour={review() ? 'operator-delegate' : 'operator-schedule'} disabled={locked() || consenting()} aria-describedby={`${id}-schedule`}
                onClick={() => {
                  if (status() === 'active') { void changeSchedule(); return; }
                  setConsenting(true); queueMicrotask(() => cancelConsent?.focus());
                }}>{status() === 'active' ? 'Stop schedule' : review() ? 'Review delegation' : 'Review schedule'}</button>
            </Show>
          </div>
          <Show when={consenting() && props.item.canActivateAutomaticRuns && status() !== 'active' && status() !== 'unconfirmed'}>
            <fieldset class="operator-consent-card">
              <legend>{review() ? 'Delegate review' : 'Automatic runs'}</legend>
              <strong>{props.item.installationName} · {props.item.version}</strong>
              <p id={`${id}-interval`}>Every {formatRunInterval(seconds())} · Runs with your saved settings and current permissions, even when your workspace is closed.</p>
              <Show when={review()}><p id={`${id}-delegation`}>Delegation lets this Operator approve submitted versions or flag concerns for an administrator. It cannot publish or install. Stop the schedule to revoke review access.</p></Show>
              <div class="operator-dropdown-actions">
                <button type="button" ref={cancelConsent} disabled={locked()} onClick={() => {
                  setConsenting(false); queueMicrotask(() => consentTrigger?.focus());
                }}>Cancel</button>
                <button type="button" class="operator-primary-action" disabled={locked() || !props.item.enabled}
                  aria-describedby={`${id}-interval ${id}-schedule${review() ? ` ${id}-delegation` : ''}`} onClick={() => void changeSchedule()}>
                  {review() ? 'Delegate review and activate' : status() === 'expired' ? 'Reauthorize schedule' : 'Activate schedule'}</button>
              </div>
            </fieldset>
          </Show>
          <small id={`${id}-schedule`}>{status() === 'unconfirmed' ? 'Refresh installations to check the schedule.'
            : !props.item.enabled ? 'Enable manual runs before activating this schedule.'
            : !props.item.canActivateAutomaticRuns ? 'Scheduling requires permission and an approved automation policy.'
            : status() === 'expired' ? 'Your previous authorization expired. Reauthorize to resume automatic runs.'
            : status() === 'active' ? 'Runs without an open workspace until authorization expires.'
            : 'Activation starts the first run shortly and repeats until authorization expires.'}</small>
        </div>}
    </Show>
  </>;
};

const InstalledSettings: Component<SettingsProps> = props =>
  <Show when={props.item.application?.controlVersion === 1 && props.item.automaticRuns !== null}
    fallback={<p>Automatic runs: <strong>Not configurable</strong></p>}>
    <Scheduling {...props} />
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
  const effects = createUniqueId();
  const schedule = createUniqueId();
  const review = createMemo(() => invocationReview(preview()));
  const valid = () => !!review() && preview()?.revision === props.item.revision;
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
      const prepared = await prepareInstallationActivity(props.item.id, invocation(), props.item.revision);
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
        <div class="operator-manual-target operator-card-title">
          <OperatorMark kind={props.item.trust === 'local-build' ? 'local' : props.item.profile} />
          <div><h4>{preview()?.name}</h4><p>{preview()?.version} · {props.item.installationName}</p></div>
          <Show when={props.item.origin}><small>{props.item.origin === 'catalog' ? 'Catalog' : props.item.origin === 'private' ? 'Private' : 'Shared'}</small></Show>
        </div>
        <form ref={inputForm} class="operator-scheduling-fields operator-entry-card" onSubmit={event => { event.preventDefault(); void start(); }}>
          <OperatorInvocationFields review={review()!} value={invocation()}
            onChange={setInvocation} disabled={attempted()} />
        </form>
        <p id={effects} class="operator-effect-notice">{preview()?.description}</p>
        <p id={schedule}>Automatic runs: {props.item.automaticRuns === true ? props.item.automaticRunStatus ?? 'unconfirmed' : props.item.automaticRuns === false ? 'off' : 'not configurable'} — unchanged by this run.</p>
        <small>The current installation permissions and revision are checked again at preparation and start.</small>
        <div class="operator-dropdown-actions"><button type="button" disabled={pending() || !!preparedId() && !observed()} onClick={props.back}>Cancel</button>
          <button type="button" class="operator-primary-action" aria-describedby={`${effects} ${schedule}`} disabled={attempted() || !valid()}
            onClick={() => void start()}><Icon path={mdiPlay} size={16} aria-hidden="true" />{pending() ? 'Starting…' : 'Start one run'}</button></div>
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
        <Show when={result()} keyed fallback={<p role="alert">Test result unavailable for this version.</p>}>
          {run => <>
            <div class="operator-dropdown-heading"><h5>Test run</h5><span class="operator-run-status" data-status={run.executionStatus}>{run.executionStatus}</span></div>
            <Show when={run.result != null}><OperatorActivityResult result={run.result} /></Show>
            <button type="button" disabled={props.blocked} onClick={() => props.opened(run.activityId)}>View test run</button>
          </>}
        </Show>
      </Show></Show>
    </div>
  </section>;
};

const RemoveInstallation: Component<{ item: InstalledOperator; blocked: boolean; onPending: (value: boolean) => void;
  onConfirming: (value: boolean) => void; onError: (message: string) => void; removed: (message: string) => void }> = props => {
  const [target, setTarget] = createSignal<InstalledOperator>();
  const id = createUniqueId();
  const shared = () => props.item.origin !== 'private' && props.item.origin !== 'catalog';
  let trigger: HTMLButtonElement | undefined;
  let writing = false;
  const close = () => {
    setTarget(undefined);
    props.onConfirming(false);
    queueMicrotask(() => trigger?.focus());
  };
  const confirm = async () => {
    const item = target();
    if (!item || writing || props.blocked) return;
    writing = true;
    props.onPending(true);
    try {
      if (shared()) await dismissSharedInstallation(item);
      else await removePersonalInstallation(item);
      props.removed(shared() ? `${item.installationName} removed from My Operators. Shared access is unchanged.`
        : `${item.installationName} removed. Run history is still available in Runs.`);
    } catch (cause) {
      close();
      props.onError(cause instanceof ApiError && cause.code === 'OPERATOR_WORK_OUTSTANDING'
        ? 'This copy has unresolved work. Check Runs, then refresh installations before removing it.' : failure(cause, true));
    } finally { writing = false; props.onPending(false); }
  };
  return <>
    <button type="button" class="operator-remove" ref={trigger} disabled={props.blocked || !!target()}
      aria-label={shared() ? 'Remove from My Operators' : 'Remove copy'} aria-expanded={target() ? 'true' : 'false'} aria-controls={target() ? id : undefined}
      onClick={() => { setTarget(props.item); props.onConfirming(true); }}>
      <Icon path={shared() ? mdiMinusCircleOutline : mdiDeleteOutline} size={16} aria-hidden="true" />Remove
    </button>
    <Show when={target()}>{item => <fieldset id={id} class="operator-scheduling-fields operator-remove-confirm" disabled={props.blocked}>
      <legend>Remove {item().installationName}?</legend>
      <p id={`${id}-source`}>{shared() ? 'Shared' : item().origin === 'catalog' ? 'Catalog' : 'Private'} · {item().name} · {item().version ?? 'Version unavailable'}
        {item().trust === 'local-build' ? ' · Local build' : item().repositoryUrl ? ` · ${item().repositoryUrl}` : ''}</p>
      <p id={`${id}-effects`}>{shared() ? 'This changes only your list. Shared schedules, access for others and run history stay unchanged.'
        : 'This stops the schedule and removes this copy and its settings. Run history, other copies and Catalog releases stay intact.'}</p>
      <Show when={!shared()} fallback={<strong>Only your account is affected.</strong>}>
        <strong>Settings cannot be restored</strong>
        <p>A new installation starts disabled with empty settings.</p>
      </Show>
      <div class="operator-dropdown-actions">
        <button type="button" ref={el => queueMicrotask(() => el.focus())} onClick={close}>Cancel</button>
        <button type="button" class="operator-confirm-removal" aria-describedby={`${id}-source ${id}-effects`}
          aria-label={shared() ? 'Remove from my list' : 'Remove copy and settings'}
          onClick={() => void confirm()}>{shared() ? 'Remove from my list' : 'Remove copy'}</button>
      </div>
    </fieldset>}</Show>
  </>;
};

const OperatorInstalled: Component<Props> = props => {
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [search, setSearch] = createSignal('');
  const [loadedAt, setLoadedAt] = createSignal<number>();
  const searchHint = createUniqueId();
  const drafts = new Set<string>();
  const dirty = (id: string, value: boolean) => {
    if (value) drafts.add(id); else drafts.delete(id);
    props.dirty?.(drafts.size > 0);
  };
  onCleanup(() => { drafts.clear(); props.dirty?.(false); });
  // Keep the configuration editor mounted on a label-only change. An uncertain write is
  // fenced by ID even if a search temporarily removes the affected card from the DOM.
  const [names, setNames] = createSignal(new Map<string, string>());
  const [errors, setErrors] = createSignal(new Map<string, string>());
  const label = (item: InstalledOperator) => names().get(item.id) ?? item.installationName;
  const named = (item: InstalledOperator) => ({ ...item, installationName: label(item) });
  const { data: current, loading, failed: error, refetch } = createRequest(() => ({ cursor: cursor(), focus: props.focusId }),
    value => listOperatorInstallations(value.cursor, value.focus), () => {
      setLoadedAt(Date.now()); setNames(new Map()); setErrors(new Map());
    });
  const matchesSearch = (item: InstalledOperator, name: string) => {
    const query = search().trim().toLowerCase();
    return [item.name, name, item.repository].some(value => value?.toLowerCase().includes(query));
  };
  const visible = () => (current()?.items ?? []).filter(item => matchesSearch(item, label(item)));
  const searchDescription = () => search() || cursor() || current()?.cursor ? searchHint : undefined;
  const [pending, setPending] = createSignal(false);
  const changePending = (value: boolean) => { setPending(value); props.locked(value); };
  const refresh = () => { if (!pending()) void refetch(); };
  const [notice, setNotice] = createSignal('');
  const saved: SettingsProps['saved'] = (message, { removed, focusSwitch } = {}) => {
    if (removed && props.focusId && props.back) { props.back(); return; }
    setNotice(message);
    if (removed && cursor() && current()?.items.length === 1) { setPrevious([]); setCursor(null); return; }
    void refetch().then(() => {
      if (focusSwitch) queueMicrotask(() => {
        if (document.activeElement === document.body) inventory?.querySelector<HTMLButtonElement>(`[data-enable-copy="${focusSwitch}"]`)?.focus();
      });
    });
  };
  const [selected, setSelected] = createSignal<InstalledOperator>();
  const [submitting, setSubmitting] = createSignal<InstalledOperator>();
  let inventory: HTMLDivElement | undefined;
  const [updateScope, setUpdateScope] = createSignal<UpdateScope>();
  const reviewUpdate = (scope: UpdateScope) => {
    if (pending() || loading() || error()) return;
    if (drafts.size) { setNotice('Save or discard your changes before updating.'); return; }
    setNotice(''); setUpdateScope(scope);
  };
  const closeUpdates = (reload: boolean) => {
    const scope = updateScope();
    const selector = scope && 'item' in scope && 'id' in scope.item ? `[data-update="${scope.item.id}"]` : '[data-update-all]';
    setUpdateScope(undefined);
    const focus = () => queueMicrotask(() => (inventory?.querySelector<HTMLButtonElement>(selector)
      ?? document.getElementById('operator-installed-tab'))?.focus());
    if (reload) void refetch().then(focus); else focus();
  };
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
  return <Show when={updateScope()} fallback={<Show when={submitting()} fallback={<Show when={selected()} fallback={<Show when={!importing()} fallback={
    <Show when={importing() === 'create'} fallback={<OperatorImport github={!!current()?.canImportGithub && !error()}
      local={!!current()?.canImportLocal && !error()} pending={changePending} dirty={value => dirty('import', value)} close={closeImport} />}>
      <OperatorCreate local={!!current()?.canImportLocal && !error()} github={!!current()?.canImportGithub && !error()} pending={changePending} close={closeImport} />
    </Show>}><>
    <Show when={!props.focusId} fallback={<button type="button" class="operator-back-action" disabled={pending()} onClick={() => {
      if (drafts.size && props.confirmDiscard) props.confirmDiscard(() => props.back?.()); else props.back?.();
    }}><Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>}>
    <Show when={(current()?.canImportGithub || current()?.canImportLocal) && !error()}>
      <div class="operator-import-actions">
        <button type="button" ref={createTrigger} data-tour="operator-create" disabled={pending() || loading()}
          onClick={() => { setNotice(''); setImporting('create'); }}><Icon path={mdiPlus} size={16} aria-hidden="true" />Create with Codeflare</button>
        <button type="button" ref={importTrigger} data-tour="operator-import" disabled={pending() || loading()}
          onClick={() => { setNotice(''); setImporting('import'); }}><Icon path={mdiUpload} size={16} aria-hidden="true" />Import</button></div>
    </Show>
    <label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
      <input type="search" disabled={pending()} aria-label="Find an installed operator" aria-describedby={searchDescription()}
        placeholder="Find your Operators…" value={search()} onInput={event => setSearch(event.currentTarget.value)} /></label>
    <Show when={searchDescription()}><small id={searchHint} class="operator-dropdown-muted">Search applies to the current page.</small></Show>
    <div class="operator-dropdown-heading"><h3>My Operators</h3>
      <Show when={!loading() && !error()}><small>{visible().length} {visible().length === 1 ? 'operator' : 'operators'} on this page</small></Show>
    </div>
    </Show>
    <div ref={inventory} class="operator-dropdown-body">
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!loading()} fallback={<p class="operator-activity-state" role="status">Loading installations…</p>}>
      <Show when={!error()} fallback={<div class="operator-activity-state" role="alert"><strong>Installations unavailable</strong><p>Readiness cannot be treated as current.</p><button type="button" onClick={refresh}>Retry installations</button></div>}>
        <Show when={!props.focusId && current()?.updateCount}>{count => <UpdateSummary count={count()}
          disabled={pending() || !!errors().size} review={() => reviewUpdate({ count: count() })} />}</Show>
        <Show when={visible().length} fallback={<p class="operator-activity-state" role="status">{current()?.items.length ? 'No matching installed operators on this page.' : 'No installed operators on this page.'}</p>}>
          <For each={visible()}>{item => {
            const id = createUniqueId();
            const personal = item.origin === 'private' || item.origin === 'catalog';
            const settingsId = `${id}-settings`;
            const runDescription = [`${id}-title`, `${id}-copy`, personal && item.approved ? `${settingsId}-state` : `${id}-status`,
              item.restriction && `${id}-restriction`, !item.canInvoke && `${id}-permission`].filter(Boolean).join(' ');
            const [confirming, setConfirming] = createSignal(false);
            const configurable = personal ? item.origin === 'private' || !!item.application?.configurationSchema
              : item.canManage && item.application?.controlVersion === 1 && item.automaticRuns !== null;
            const [expanded, setExpanded] = createSignal(untrack(() => props.focusId === item.id && !notice() && !!item.application?.configurationSchema));
            let editor: HTMLHeadingElement | undefined;
            let configure: HTMLButtonElement | undefined;
            const editorHeading = () => <h4 ref={editor} tabindex="-1">Configure {label(item)}</h4>;
            const toggleEditor = () => {
              const next = !expanded();
              const change = () => {
                setExpanded(next);
                queueMicrotask(() => (next ? editor : configure)?.focus());
              };
              if (!next && drafts.has(item.id) && props.confirmDiscard) props.confirmDiscard(change);
              else change();
            };
            const blocked = () => pending() || confirming() || errors().has(item.id);
            const canReview = () => !blocked() && item.canInvoke && item.enabled && item.approved && !item.restriction
              && item.application?.controlVersion === 1;
            const reviewRun = () => {
              if (!canReview()) return;
              const open = () => { if (canReview() && visible().includes(item)) setSelected(named(item)); };
              if (drafts.size && props.confirmDiscard) props.confirmDiscard(open); else open();
            };
            const onError = (message: string) => setErrors(previous => new Map(previous).set(item.id, message));
            return <article class="operator-installed-item" aria-label={label(item)} data-editing={String(expanded())}>
            <header class="operator-installed-header">
              <OperatorMark kind={item.trust === 'local-build' ? 'local' : item.profile} />
              <div class="operator-installed-identity"><div id={`${id}-title`} class="operator-dropdown-heading"><h4>{item.name}</h4><span>{item.version ?? 'Version unavailable'}</span></div>
                <div id={`${id}-copy`} class="operator-copy-context">
                  <Show when={item.origin}><span>{item.origin === 'catalog' ? 'Catalog' : item.origin === 'private' ? 'Private' : 'Shared'}</span></Show>
                  <Show when={label(item) !== item.name}><span class="operator-copy-name">{label(item)}</span></Show>
                  <Show when={item.repository}><span>{item.repository}</span></Show>
                </div>
                <Show when={!personal || !item.approved}>
                  <p id={`${id}-status`} class="operator-copy-status" data-enabled={item.approved && item.enabled && !item.restriction ? 'true' : undefined}>{!item.approved ? 'Approval required' : !item.enabled ? 'Disabled' : 'Enabled'}</p>
                </Show>
                <Show when={item.trust === 'local-build'}><small>Local build · Publisher not verified</small></Show>
                <Show when={item.trust === 'github-release'}><small>Verified GitHub release · {item.repositoryUrl}</small></Show>
                <Show when={item.requestedCapabilities?.length}><small>Requests: {item.requestedCapabilities!.map(name => capabilityTitle[name] ?? name).join(', ')}</small></Show>
                <Show when={item.restriction}><small id={`${id}-restriction`} class="operator-copy-restriction">Blocked by Capability Limits: {item.restriction}</small></Show>
              </div>
              <RoleHelp profile={item.profile} />
            </header>
            <Show when={item.origin === 'catalog' && item.approved && item.canInvoke && !item.restriction && item.update}>{update =>
              <div class="operator-update-summary">
                <span id={`${id}-update`}><strong class="operator-update-badge">Update Available</strong> {update().version}</span>
                <button type="button" data-update={item.id} disabled={blocked()} aria-label={`Review update for ${label(item)}`} aria-describedby={`${id}-update`}
                  onClick={() => { if (!blocked()) reviewUpdate({ item }); }}>Review update</button>
              </div>}
            </Show>
            <Show when={item.origin === 'private' && item.testActivityId}>{id =>
              <PrivateTest activityId={id()} operatorId={item.operatorId} blocked={blocked()} opened={props.opened} />}
            </Show>
            <Show when={personal} fallback={<div class="operator-copy-editor">
              <Show when={expanded()}>{editorHeading()}</Show>
              <InstalledSettings item={item} blocked={blocked()} expanded={expanded()} settingsId={settingsId}
                cancel={toggleEditor} onPending={changePending} dirty={value => dirty(item.id, value)} saved={saved} />
            </div>}>
              <PersonalSettings item={named(item)} expanded={expanded()} settingsId={settingsId} blocked={blocked()} cancel={toggleEditor} onPending={changePending}
                dirty={value => dirty(item.id, value)} saved={saved} error={errors().get(item.id)}
                onError={onError}
                renamed={name => {
                  if (!matchesSearch(item, name)) setSearch('');
                  setNames(previous => new Map(previous).set(item.id, name));
                  setNotice('Copy name saved.');
                }}>{editorHeading()}</PersonalSettings>
            </Show>
            <Show when={item.origin === 'private' && item.submissionStatus && item.approved && !item.restriction
              && (item.trust === 'local-build' ? current()?.canImportLocal : item.trust === 'github-release' && current()?.canImportGithub)}>
              <button type="button" disabled={blocked()} data-submit={item.id} onClick={() => { setNotice(''); setSubmitting(named(item)); }}>
                {item.submissionStatus === 'draft' || item.submissionStatus === 'changes' ? 'Submit to Catalog' : 'Catalog status'}
              </button>
            </Show>
            <footer class="operator-installed-manual" role="group" aria-label={`Actions for ${label(item)}` }>
              <Show when={!item.persistent} fallback={<small class="operator-required">Required by administrator</small>}>
                <RemoveInstallation item={named(item)} blocked={pending() || errors().has(item.id)} onPending={changePending}
                  onConfirming={setConfirming} onError={onError} removed={message => saved(message, { removed: true })} />
              </Show>
              <Show when={configurable}>
                <button type="button" ref={configure} data-tour="operator-configure" disabled={blocked()} aria-expanded={expanded() ? 'true' : 'false'}
                  aria-controls={personal || expanded() ? settingsId : undefined} onClick={toggleEditor}>
                  <Icon path={mdiCogOutline} size={16} aria-hidden="true" />Configure
                </button>
              </Show>
              <div class="operator-installed-actions" role="group" aria-label="Installed actions">
              <Show when={item.application?.controlVersion !== 1}><span>Install a compatible release before starting.</span></Show>
              <Show when={item.canManage && item.application?.recovery}><OperatorRecovery
                installationId={item.id} revision={item.revision} recovery={item.application!.recovery!}
                blocked={blocked()} onPending={changePending} /></Show>
              <Show when={item.application?.controlVersion === 1}>
                <button type="button" data-run-once={item.id} class="operator-primary-action" aria-describedby={runDescription}
                  disabled={!canReview()} onClick={reviewRun}><Icon path={mdiPlay} size={16} aria-hidden="true" />Run once</button>
              </Show>
              </div>
            </footer>
            <Show when={errors().get(item.id)}>{message => <p role="alert">{message()}</p>}</Show>
            <Show when={!item.canInvoke}><small id={`${id}-permission`}>Invocation permission required. Management access does not grant invocation.</small></Show>
            <Show when={item.origin !== 'private' && item.origin !== 'catalog' && !item.canManage && item.automaticRuns === null}><small>Management permission required to configure installations.</small></Show>
          </article>;
          }}</For>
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
      const focus = () => queueMicrotask(() => inventory?.querySelector<HTMLButtonElement>(`[data-submit="${id}"]`)?.focus());
      if (message) void refetch().then(focus); else focus();
    }} />}
  </Show>}>
    {scope => <OperatorUpdates scope={scope()} source="installations" locked={changePending} close={closeUpdates}
      configure={id => props.configureCopy ? props.configureCopy(id) : closeUpdates(true)} />}
  </Show>;
};
export default OperatorInstalled;
