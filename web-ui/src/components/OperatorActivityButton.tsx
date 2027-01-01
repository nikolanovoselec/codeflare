import { For, Show, createMemo, createSignal, onSettled, type Component } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import { Portal } from '@solidjs/web';
import { mdiDeveloperBoard, mdiClose, mdiMagnify, mdiChevronLeft, mdiChevronRight, mdiRefresh, mdiTagOutline } from '@mdi/js';
import Icon from './Icon';
import OperatorInstalled from './OperatorInstalled';
import OperatorCatalog from './OperatorCatalog';
import OperatorActivityPages from './OperatorActivityPages';
import OperatorActivityResult from './OperatorActivityResult';
import OperatorActivityDiagnostics from './OperatorActivityDiagnostics';
import { acknowledgeOperatorActivities, cancelOperatorActivity, getOperatorActivity, listOperatorActivities,
  piAuthFailureTitle, piLoginRecoveryCopy, type OperatorActivityDetail } from '../api/operator-activities';
import { formatOperatorTime, formatOperatorTimestamp } from '../lib/operator-time';
import '../styles/operator-dropdown.css';

interface Props {
  enabled: boolean;
  inProfile?: boolean;
  compact?: boolean;
  profileMount?: () => HTMLElement | undefined;
  onOpenFromProfile?: () => void;
  returnFocus?: () => void;
}
const workingStates = new Set(['queued', 'running', 'waiting', 'cancel-requested', 'unknown']);
const nativeSelection = (selection: OperatorActivityDetail['inferenceSelection']) => selection?.source === 'pi-native' ? selection : undefined;
const reasoningLabel = (level: string | null) => level === null ? 'Provider default' : level.charAt(0).toUpperCase() + level.slice(1);

const segments = ['Catalog', 'Installed', 'Runs'] as const;
type Segment = typeof segments[number];
/** REQ-OPERATOR-086: nested views inside the existing anchored, owner-scoped dropdown. */
const OperatorActivityButton: Component<Props> = props => {
  let active = true;
  const [open, setOpen] = createSignal(false);
  const [segment, setSegment] = createSignal<Segment>('Runs');
  // A new Catalog handoff must reload even when a version switch retains the copy ID.
  const [focusCopy, setFocusCopy] = createSignal<{ id: string }>();
  const [directRelease, setDirectRelease] = createSignal<string>();
  const [installedVisited, setInstalledVisited] = createSignal(false);
  const [locked, setLocked] = createSignal(false);
  const [cancelling, setCancelling] = createSignal<string>();
  const [actionMessage, setActionMessage] = createSignal('');
  const [loadedAt, setLoadedAt] = createSignal<number>();
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [search, setSearch] = createSignal('');
  const [operator, setOperator] = createSignal('');
  const { data: activities, loading: activitiesLoading, failed: loadError, refetch } = createRequest(
    () => props.enabled ? { after: cursor() } : null,
    ({ after }) => listOperatorActivities(after),
    () => setLoadedAt(Date.now()),
  );
  const [selected, setSelected] = createSignal<string | null>(null);
  const [directDiagnostics, setDirectDiagnostics] = createSignal<string | null>(null);
  const [diagnostics, setDiagnostics] = createSignal(false);
  const { data: detail, loading: detailLoading, failed: detailFailed, refetch: refetchDetail } = createRequest(selected, getOperatorActivity);
  let backToRuns: HTMLButtonElement | undefined;
  let returnTo: 'view' | 'diagnosis' = 'view';
  const select = (id: string | null, diagnosis = false) => {
    const previousId = selected() ?? directDiagnostics();
    if (id) returnTo = diagnosis ? 'diagnosis' : 'view';
    setDirectDiagnostics(diagnosis ? id : null); setDiagnostics(false); setActionMessage(''); setSelected(diagnosis ? null : id);
    queueMicrotask(() => {
      if (!open() || segment() !== 'Runs') return;
      if (id) backToRuns?.focus();
      else if (previousId) {
        const button = Array.from(panel?.querySelectorAll<HTMLButtonElement>(`[data-${returnTo}]`) ?? [])
          .find(item => item.dataset[returnTo] === previousId);
        (button ?? document.getElementById('operator-runs-tab'))?.focus();
      }
    });
  };
  const nextPage = () => {
    const next = activities()?.nextCursor;
    if (!next) return;
    setPrevious(values => [...values, cursor()]); setCursor(next);
  };
  const newerPage = () => {
    const values = previous();
    if (!values.length) return;
    setPrevious(values.slice(0, -1)); setCursor(values[values.length - 1]);
  };
  const visible = createMemo(() => (activities()?.items ?? []).filter(item => (!operator() || item.operatorId === operator())
    && [item.operatorName, item.operatorId, item.context, item.activityId].some(value => value?.toLowerCase().includes(search().trim().toLowerCase()))));
  const operators = createMemo(() => [...new Map((activities()?.items ?? []).map(item => [item.operatorId, item.operatorName || item.operatorId])).entries()]);
  const working = createMemo(() => activities()?.workingCount ?? 0);
  const unread = createMemo(() => activities()?.unreadCount ?? 0);
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  const [position, setPosition] = createSignal({ top: 0, right: 0 });
  const [viewportWidth, setViewportWidth] = createSignal(window.innerWidth);
  let openedWidth = 0;
  const close = () => {
    if (locked()) return;
    const held = !!panel && !!document.activeElement && panel.contains(document.activeElement);
    setOpen(false); select(null); setCursor(null); setPrevious([]); setSearch(''); setOperator('');
    setSegment('Runs'); setInstalledVisited(false); setFocusCopy(undefined); setDirectRelease(undefined);
    if (held) {
      if (trigger?.isConnected) trigger.focus();
      else props.returnFocus?.();
    }
  };
  const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && open()) close(); };
  const clickOutside = (event: MouseEvent) => {
    if (open() && event.target instanceof Node && !trigger?.contains(event.target) && !panel?.contains(event.target)) close();
  };
  const positionPanel = () => {
    const rect = trigger?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(400, window.innerWidth - 24);
    setPosition({ top: rect.bottom + 8, right: Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12)) });
  };
  const toggle = () => {
    if (open()) { close(); return; }
    positionPanel();
    openedWidth = window.innerWidth; setOpen(true);
    if (props.inProfile) props.onOpenFromProfile?.();
    queueMicrotask(() => panel?.focus());
    if (directRelease()) return;
    void (async () => {
      const page = await refetch();
      if (!active || !page?.unreadCount) return;
      try { await acknowledgeOperatorActivities(page.latestSequence); if (active) await refetch(); }
      catch { /* Failed acknowledgment must leave unread visible. */ }
    })();
  };
  const closeOnResize = () => {
    setViewportWidth(window.innerWidth);
    if (!open() || window.innerWidth === openedWidth) return;
    if (!locked()) close();
    else positionPanel();
  };
  onSettled(() => {
    document.addEventListener('keydown', keydown); document.addEventListener('mousedown', clickOutside);
    window.addEventListener('resize', closeOnResize);
    const url = new URL(window.location.href);
    const linked = url.searchParams.getAll('operatorRelease');
    if (props.enabled && linked.length === 1 && /^[A-Za-z0-9_-]{1,128}$/.test(linked[0])) {
      setDirectRelease(linked[0]); setSegment('Catalog'); toggle();
      url.searchParams.delete('operatorRelease');
      window.history.replaceState(window.history.state, '', url);
    }
    return () => {
      active = false;
      document.removeEventListener('keydown', keydown); document.removeEventListener('mousedown', clickOutside);
      window.removeEventListener('resize', closeOnResize);
    };
  });
  const updatedDate = (value: string | number) => new Date(value);
  const stale = (value: string | number) => Date.now() - updatedDate(value).getTime() > 2 * 60_000;
  const cancel = async (id: string) => {
    setCancelling(id); setActionMessage('');
    try { await cancelOperatorActivity(id); if (active) await refetch(); }
    catch { if (active) setActionMessage('Cancellation not confirmed. Refresh before acting.'); }
    finally { if (active) setCancelling(undefined); }
  };
  const showSegment = (value: Segment) => {
    if (value !== 'Catalog') setDirectRelease(undefined);
    setSegment(value); if (value === 'Installed') setInstalledVisited(true);
  };
  const configureCopy = (id: string) => {
    // The confirmed handoff and unlock commit together. Only user navigation checks the lock.
    setFocusCopy({ id }); showSegment('Installed');
    queueMicrotask(() => {
      if (open() && segment() === 'Installed') panel?.querySelector<HTMLButtonElement>('#operator-installed-tab')?.focus();
    });
  };
  const copyId = async () => {
    const id = selected(); if (!id) return;
    try { await navigator.clipboard.writeText(id); setActionMessage('Activity ID copied.'); }
    catch { setActionMessage('Copy unavailable. Select the full activity ID to copy it.'); }
  };
  const renderTrigger = () => (
      <button ref={trigger} type="button" class={[props.inProfile ? 'header-user-dropdown-item operator-activity-trigger' : 'header-icon-button operator-activity-trigger',
          { 'session-switcher--mobile': props.compact && !props.inProfile }]}
        aria-label="Operator activity" aria-expanded={open() ? 'true' : 'false'} onClick={toggle}>
        <Icon path={mdiDeveloperBoard} size={props.inProfile ? 16 : 22} />
        <Show when={props.inProfile}><span>Operators</span></Show>
        <Show when={unread() > 0}><span class="operator-activity-badge">{unread()}</span></Show>
      </button>
  );
  return <Show when={props.enabled}>
    <div class="operator-activity-control">
      <Show when={props.inProfile && props.profileMount} fallback={renderTrigger()}>{mount =>
        <Show when={mount()()} keyed>{target => <Portal mount={target}>{renderTrigger()}</Portal>}</Show>}
      </Show>
      <Portal><Show when={open()}>
        <div class="operator-activity-backdrop" aria-hidden="true" />
        <section ref={panel} class={['operator-activity-panel operator-activity-panel--portal operator-dropdown', {
          'operator-activity-panel--active': segment() !== 'Runs' || working() > 0 || (activities()?.items.length ?? 0) > 1 || !!selected() || !!directDiagnostics(),
          'operator-activity-panel--compact': segment() === 'Runs' && working() === 0 && (activities()?.items.length ?? 0) <= 1 && !selected() && !directDiagnostics(),
          'operator-activity-panel--empty': !activitiesLoading() && !loadError() && !activities()?.items.length,
        }]} style={viewportWidth() > 640 ? { top: `${position().top}px`, right: `${position().right}px` } : undefined}
          tabindex="-1" role="dialog" aria-label="Operator activity" aria-modal="false">
          <header><h2><Icon path={mdiDeveloperBoard} size={19} aria-hidden="true" />Operators</h2><button type="button" class="header-icon-button" aria-label="Close operators" disabled={locked()} onClick={close}><Icon path={mdiClose} size={20} /></button></header>
          <div class="operator-dropdown-segments" role="tablist" aria-label="Operator views">
            <For each={segments}>{name => <button type="button" role="tab" aria-selected={segment() === name ? 'true' : 'false'}
              aria-controls={`operator-${name.toLowerCase()}-panel`} id={`operator-${name.toLowerCase()}-tab`}
              tabindex={segment() === name ? 0 : -1} disabled={locked()} onClick={() => { if (!locked()) showSegment(name); }}
              onKeyDown={event => { if (!locked() && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const next = segments.indexOf(name) + (event.key === 'ArrowRight' ? 1 : -1);
                const target = event.key === 'Home' ? segments[0] : event.key === 'End' ? segments[2]
                  : segments[(next + segments.length) % segments.length];
                showSegment(target); document.getElementById(`operator-${target.toLowerCase()}-tab`)?.focus();
              } }}>{name === 'Installed' ? 'My Operators' : name}</button>}</For>
          </div>
          <div id="operator-catalog-panel" role="tabpanel" aria-labelledby="operator-catalog-tab" hidden={segment() !== 'Catalog'} class="operator-dropdown-view">
            <Show when={segment() === 'Catalog'}><OperatorCatalog initialRelease={directRelease()} locked={setLocked} configure={configureCopy} /></Show>
          </div>
          <div id="operator-runs-panel" role="tabpanel" aria-labelledby="operator-runs-tab" hidden={segment() !== 'Runs'} class="operator-dropdown-view">
            <Show when={selected() || directDiagnostics()} fallback={<>
              <div class="operator-run-filters"><label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" /><input type="search" aria-label="Find a run" placeholder="Find a run…" value={search()} onInput={event => setSearch(event.currentTarget.value)} /></label>
                <div class="operator-dropdown-heading"><h3>Recent runs</h3><select aria-label="Filter runs by operator" value={operator()} onChange={event => setOperator(event.currentTarget.value)}><option value="">ALL OPERATORS</option><For each={operators()}>{entry => <option value={entry[0]}>{entry[1].toUpperCase()}</option>}</For></select></div>
                <Show when={search() || operator() || cursor() || activities()?.nextCursor}><small class="operator-dropdown-muted">Search and filter apply to the current page.</small></Show></div>
              <Show when={!activitiesLoading()} fallback={<div class="operator-activity-state">Loading activity…</div>}>
                <Show when={!loadError()} fallback={<div class="operator-activity-state"><strong>Activity unavailable</strong><span>Last known state cannot be treated as current.</span><button type="button" onClick={() => void refetch()}>Retry</button><Show when={cursor()}><button type="button" onClick={() => { setPrevious([]); setCursor(null); }}>Return to newest</button></Show></div>}>
                  <div class="operator-activity-list"><Show when={visible().length} fallback={<p class="operator-activity-state">{activities()?.items.length ? 'No matching runs' : 'No activity'}</p>}>
                    <For each={visible()}>{item => <article class="operator-activity-item">
                      <div><strong>{item.operatorName || item.operatorId}</strong><span class="operator-run-status" data-status={item.executionStatus}>{item.executionStatus}</span></div>
                      <Show when={item.authFailure}>{failure => <p>{piAuthFailureTitle(failure())}</p>}</Show>
                      <div class="operator-run-context"><Show when={item.context || item.source}><span>{item.context || item.source}</span></Show><Show when={item.version}><span>{item.version}</span></Show>
                        <time datetime={updatedDate(item.updatedAt).toJSON() ?? undefined}>Updated {formatOperatorTimestamp(updatedDate(item.updatedAt))}</time></div>
                      <Show when={stale(item.updatedAt) && workingStates.has(item.executionStatus)}><small>Last observation may be stale</small></Show>
                      <Show when={item.resultSummary} fallback={<small>Outcome details unavailable</small>}>{counts => <div class="operator-run-outcomes"><span>{counts().merged} merged</span><span>{counts().notMerged} not merged</span><Show when={counts().deferred}><span>{counts().deferred} deferred</span></Show><Show when={counts().unknown}><span>{counts().unknown} unknown</span></Show></div>}</Show>
                      <Show when={item.progress}><p>{item.progress}</p></Show><Show when={item.attention && !item.authFailure}><span class="operator-activity-attention">Needs attention</span></Show>
                      <nav><button type="button" data-view={item.activityId} aria-label={`View ${item.activityId}`} onClick={() => select(item.activityId)}>View details<Icon path={mdiChevronRight} size={16} aria-hidden="true" /></button>
                        <button type="button" data-diagnosis={item.activityId} aria-label={`Diagnostics for ${item.activityId}`} onClick={() => select(item.activityId, true)}>Diagnostics</button><Show when={item.sessionId}>{id => <a href={`/app?session=${encodeURIComponent(id())}`}>Open session</a>}</Show>
                        <Show when={workingStates.has(item.executionStatus) && item.executionStatus !== 'unknown'
                          && !(item.executionStatus === 'cancel-requested' && ['stopped', 'released'].includes(item.cleanupStatus))}><button type="button" disabled={cancelling() === item.activityId} aria-label={`Cancel ${item.activityId}`} onClick={() => void cancel(item.activityId)}>Cancel</button></Show></nav>
                    </article>}</For>
                  </Show></div>
                  <OperatorActivityPages label="Run pages" hasNewer={previous().length > 0} hasNext={!!activities()?.nextCursor}
                    onNewer={newerPage} onNext={nextPage} />
                </Show>
              </Show>
            </>}>
              <div class="operator-dropdown-body"><button ref={backToRuns} type="button" class="operator-back-action" aria-label="Back to activities" onClick={() => select(null)}><Icon path={mdiChevronLeft} size={18} aria-hidden="true" />Recent runs</button>
                <Show when={directDiagnostics()}>{id => <div class="operator-activity-detail">
                  <p>Activity ID: <span class="operator-full-id">{id()}</span></p>
                  <OperatorActivityDiagnostics activityId={id()} openOnMount />
                </div>}</Show>
                <Show when={selected()}><Show when={!detailLoading()} fallback={<p>Loading activity detail…</p>}><Show when={!detailFailed() && detail()} fallback={<div role="alert">Activity detail unavailable<button type="button" onClick={() => void refetchDetail()}>Retry detail</button></div>}>
                  {value => <div class="operator-activity-detail">
                    <div class="operator-catalog-title"><Icon path={mdiTagOutline} class="operator-catalog-mark" size={21} aria-hidden="true" />
                      <div><h3>{value().operatorName || value().operatorId}</h3><Show when={value().context || value().source}><p>{value().context || value().source}</p></Show></div>
                      <Show when={value().version}><span>{value().version}</span></Show></div>
                    <div class="operator-dropdown-heading"><span>Run status</span><span class="operator-run-status" data-status={value().executionStatus}>Execution: {value().executionStatus}</span></div>
                    <Show when={nativeSelection(value().inferenceSelection)}>{selection => <p>Inference: Pi built-in providers · {selection().provider} / {selection().model} · {reasoningLabel(selection().reasoningLevel)}<Show when={selection().reasoningLevel !== null}> ({selection().reasoningSource === 'installation' ? 'installation override' : selection().reasoningSource === 'default' ? 'Medium default' : selection().reasoningSource ? 'inherited Pi default' : 'reasoning origin unavailable'})</Show></p>}</Show>
                    <Show when={value().authFailure}>{failure => <div role="alert"><p>{piAuthFailureTitle(failure())}</p><p>{piLoginRecoveryCopy}</p></div>}</Show>
                    <h4>Result</h4><Show when={value().result != null} fallback={<p>{value().executionStatus === 'unknown' ? 'Outcome unknown' : value().executionStatus === 'failed' ? 'Activity failed without a result' : value().executionStatus === 'completed' ? 'Result unavailable' : 'Result pending'}</p>}><OperatorActivityResult result={value().result} /></Show>
                    <div class="operator-run-metadata"><p>Cleanup: {value().cleanupStatus === 'released' ? 'SDK release confirmed' : value().cleanupStatus}</p><p>Collection: {value().collectionStatus}</p>
                      <Show when={value().attention && !value().authFailure}><p class="operator-activity-attention">Needs attention</p></Show><Show when={value().progress}><p>Progress: {value().progress}</p></Show><Show when={value().checkpoint != null}><p>Checkpoint saved. Work may still be in progress.</p></Show>
                      <p>Activity ID: <span class="operator-full-id">{value().activityId}</span></p><button type="button" onClick={() => void copyId()}>Copy activity ID</button>
                      <small>Updated {formatOperatorTimestamp(updatedDate(value().updatedAt))}<Show when={stale(value().updatedAt) && workingStates.has(value().executionStatus)}> · Last observation may be stale</Show></small></div>
                    <button type="button" aria-expanded={diagnostics() ? 'true' : 'false'} onClick={() => setDiagnostics(value => !value)}>{diagnostics() ? 'Hide diagnostics' : 'View diagnostics'}</button><Show when={diagnostics()}><OperatorActivityDiagnostics activityId={value().activityId} openOnMount /></Show>
                  </div>}
                </Show></Show></Show>
              </div>
            </Show>
          </div>
          <div id="operator-installed-panel" role="tabpanel" aria-labelledby="operator-installed-tab" hidden={segment() !== 'Installed'} class="operator-dropdown-view">
            <Show when={installedVisited()}>
              <Show when={focusCopy()} keyed fallback={<OperatorInstalled locked={setLocked} opened={id => { select(id); setSegment('Runs'); void refetch(); }} />}>
                {copy => <OperatorInstalled locked={setLocked} focusId={copy.id} back={() => setFocusCopy(undefined)}
                  opened={id => { select(id); setSegment('Runs'); void refetch(); }} />}
              </Show>
            </Show>
          </div>
          <Show when={segment() === 'Runs'}>
            <Show when={actionMessage()}><p class="operator-dropdown-notice" role="status">{actionMessage()}</p></Show>
            <footer><small>{loadError() ? 'Update unavailable' : loadedAt() ? `Updated ${formatOperatorTime(loadedAt()!)}` : 'Waiting for update'}</small>
              <button type="button" aria-label="Refresh runs" disabled={locked()} onClick={() => { void refetch(); if (selected()) void refetchDetail(); }}><Icon path={mdiRefresh} size={16} aria-hidden="true" />Refresh</button></footer>
          </Show>
        </section>
      </Show></Portal>
    </div>
  </Show>;
};
export default OperatorActivityButton;
