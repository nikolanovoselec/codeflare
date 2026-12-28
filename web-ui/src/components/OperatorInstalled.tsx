import { For, Show, createEffect, createSignal, createUniqueId, onCleanup, onSettled, type Component } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import { mdiChevronLeft, mdiMagnify } from '@mdi/js';
import Icon from './Icon';
import { runSettingsHelp, runSettingsSaved } from './OperatorRunSettings';
import OperatorApplicationFields from './OperatorApplicationFields';
import OperatorRecovery from './OperatorRecovery';
import OperatorActivityPages from './OperatorActivityPages';
import { ApiError } from '../api/fetch-helper';
import { sessionStore } from '../stores/session';
import { configureInstallation, getInstallationActivityPreview, getManagedOperator, getOwnedActivity,
  listOperatorInstallations, prepareInstallationActivity, startInstallationActivity, type InstalledOperator } from '../api/operator-management';

interface Props { locked: (value: boolean) => void; opened: (id: string) => void }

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

/** REQ-OPERATOR-209: Installed edits only saved settings; Administration owns explicit activation. */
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
        onClick={() => setExpanded(value => !value)}>Configure</button></Show>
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

const InstalledSettings: Component<{ item: InstalledOperator; blocked: boolean; onPending: (pending: boolean) => void; saved: (message: string) => void }> = props =>
  <Show when={props.item.application?.controlVersion === 1 && props.item.automaticRuns !== null}
    fallback={<p>Automatic runs: <strong>Not configurable</strong></p>}>
    <Scheduling item={props.item} blocked={props.blocked} onPending={props.onPending} saved={props.saved} />
  </Show>;

/** Capabilities stay in this request's closure, never in markup or persistent UI state. */
const ManualRun: Component<Props & { item: InstalledOperator; back: () => void }> = props => {
  const { data: preview, loading: previewLoading, failed: previewFailed } = createRequest(() => props.item.id, getInstallationActivityPreview);
  const [invocation, setInvocation] = createSignal<Record<string, unknown>>({});
  let inputForm: HTMLFormElement | undefined;
  const [attempted, setAttempted] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [preparedId, setPreparedId] = createSignal<string>();
  const [observed, setObserved] = createSignal<string>();
  const valid = () => preview()?.application?.controlVersion === 1;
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
      const value = preview()!;
      const source = value.requiresSourceHost ? sessionStore.getActiveSession() : undefined;
      const prepared = source?.generation && source.status === 'running'
        ? await prepareInstallationActivity(props.item.id, invocation(), { sessionId: source.id, sessionGeneration: source.generation })
        : await prepareInstallationActivity(props.item.id, invocation());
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
    <button type="button" class="operator-back-action" disabled={pending() || !!preparedId() && !observed()} onClick={props.back}><Icon path={mdiChevronLeft} size={18} aria-hidden="true" />Back to installed operators</button>
    <h3>Start a manual run</h3>
    <p>Review one invocation. Automatic scheduling is a separate setting.</p>
    <Show when={!previewLoading()} fallback={<p role="status">Loading invocation…</p>}>
      <Show when={!previewFailed() && preview()?.application?.controlVersion === 1} fallback={<p role="alert">Installation invocation unavailable. Return to Installed and refresh.</p>}>
        <h4>{preview()?.name}</h4><p>{preview()?.version} · {props.item.installationName}</p>
        <form ref={inputForm} onSubmit={event => { event.preventDefault(); void start(); }}>
          <OperatorApplicationFields schema={preview()?.inputSchema ?? {}} value={invocation()}
            onChange={setInvocation} disabled={attempted()} />
        </form>
        <p class="operator-effect-notice">{preview()?.description}</p>
        <p>Automatic runs: {props.item.automaticRuns === true ? 'on' : props.item.automaticRuns === false ? 'off' : 'not configurable'} — unchanged by this run.</p>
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

const OperatorInstalled: Component<Props> = props => {
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [search, setSearch] = createSignal('');
  const { data: current, loading, failed: error, refetch } = createRequest(() => ({ cursor: cursor() }), value => listOperatorInstallations(value.cursor));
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
  onSettled(() => () => { props.locked(false); });
  return <Show when={selected()} fallback={<div class="operator-dropdown-body">
    <div class="operator-dropdown-heading"><h3>Installed operators</h3><button type="button" disabled={pending()} onClick={refresh}>Refresh installations</button></div>
    <p class="operator-dropdown-muted">Run once when needed. Automatic runs are optional and configured separately.</p>
    <label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" /><input type="search" disabled={pending()} aria-label="Find an installed operator" placeholder="Find an installed operator…" value={search()}
      onInput={event => setSearch(event.currentTarget.value)} /></label>
    <small class="operator-dropdown-muted">Search applies to the current page.</small>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!loading()} fallback={<p role="status">Loading installations…</p>}>
      <Show when={!error()} fallback={<div role="alert"><strong>Installations unavailable</strong><p>Readiness cannot be treated as current.</p><button type="button" onClick={refresh}>Retry installations</button></div>}>
        <Show when={visible().length} fallback={<p>{current()?.items.length ? 'No matching installed operators on this page.' : 'No installed operators on this page.'}</p>}>
          <For each={visible()}>{item => <article class="operator-installed-item" aria-label={item.installationName}>
            <header class="operator-installed-header">
              <div class="operator-installed-identity"><div class="operator-dropdown-heading"><h4>{item.name}</h4><span>{item.version ?? 'Version unavailable'}</span></div>
                <p>{item.installationName}</p><Show when={item.repository}><p>{item.repository}</p></Show>
                <p>{!item.approved ? 'Approval required' : !item.enabled ? 'Disabled' : 'Enabled'}</p>
              </div>
              <RoleHelp profile={item.profile} />
            </header>
            <InstalledSettings item={item} blocked={pending()} onPending={changePending} saved={message => { setNotice(message); void refetch(); }} />
            <footer class="operator-installed-manual" role="group" aria-label="Installed actions">
              <span>{item.application?.controlVersion === 1 ? 'Review one invocation' : 'Install a compatible release before starting.'}</span>
              <Show when={item.canManage && item.application?.recovery}><OperatorRecovery
                installationId={item.id} revision={item.revision} recovery={item.application!.recovery!}
                blocked={pending()} onPending={changePending} /></Show>
              <Show when={item.application?.controlVersion === 1}>
                <button type="button" class="operator-primary-action" disabled={pending() || !item.canInvoke || !item.enabled || !item.approved}
                  onClick={() => { if (!pending() && item.canInvoke && item.enabled && item.approved && item.application?.controlVersion === 1) setSelected(item); }}>Run once</button>
              </Show>
            </footer>
            <Show when={!item.canInvoke}><small>Invocation permission required. Management access does not grant invocation.</small></Show>
            <Show when={!item.canManage && item.automaticRuns === null}><small>Management permission required to configure installations.</small></Show>
          </article>}</For>
        </Show>
        <OperatorActivityPages label="Installation pages" hasNewer={previous().length > 0} hasNext={!!current()?.cursor}
          onNewer={() => { if (pending()) return; const values = previous(); setCursor(values[values.length - 1]); setPrevious(values.slice(0, -1)); }}
          onNext={() => { if (pending()) return; setPrevious(values => [...values, cursor()]); setCursor(current()!.cursor); }} />
        <Show when={current()?.items.some(item => item.canManage)}>
          <footer><a href="/operators">Manage installations</a></footer>
        </Show>
      </Show>
    </Show>
  </div>}>
    {item => <ManualRun {...props} item={item()} opened={id => { setSelected(undefined); props.opened(id); }} back={() => setSelected(undefined)} />}
  </Show>;
};
export default OperatorInstalled;
