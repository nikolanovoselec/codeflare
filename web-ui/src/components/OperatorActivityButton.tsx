import { For, Show, createMemo, createSignal, createUniqueId, onSettled, type Component } from 'solid-js';
import { createRequest } from '../hooks/createRequest';
import { Portal } from '@solidjs/web';
import { mdiDeveloperBoard, mdiClose, mdiMagnify, mdiChevronLeft, mdiChevronRight, mdiRefresh, mdiStethoscope } from '@mdi/js';
import { OperatorMark } from './OperatorCardTitle';
import Icon from './Icon';
import OperatorInstalled from './OperatorInstalled';
import { createOperatorNotifications, notificationDescription, OperatorBadge } from './OperatorNotifications';
import OperatorCatalog from './OperatorCatalog';
import OperatorActivityPages from './OperatorActivityPages';
import OperatorActivityResult from './OperatorActivityResult';
import OperatorImpact from './OperatorImpact';
import { needsReview, reportedImpact, runOutcome, transientRunRead } from '../lib/operator-outcome';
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
  const notifications = createOperatorNotifications(() => props.enabled);
  const [locked, changeLock] = createSignal(false);
  const setLocked = (value: boolean) => {
    if (!value && locked()) notifications.refresh();
    changeLock(value);
  };
  const [cancelling, setCancelling] = createSignal<string>();
  const [actionMessage, setActionMessage] = createSignal('');
  const [loadedAt, setLoadedAt] = createSignal<number>();
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [search, setSearch] = createSignal('');
  const [operator, setOperator] = createSignal('');
  const filterHint = createUniqueId();
  const [detailAt, setDetailAt] = createSignal<number>();
  const { data: activities, loading: activitiesLoading, failed: loadError, refetch, invalidate: clearRuns } = createRequest(
    () => props.enabled ? { after: cursor() } : null,
    ({ after }) => listOperatorActivities(after),
    () => setLoadedAt(Date.now()), transientRunRead,
  );
  const [selected, setSelected] = createSignal<string | null>(null);
  const [directDiagnostics, setDirectDiagnostics] = createSignal<string | null>(null);
  const [diagnostics, setDiagnostics] = createSignal(false);
  const { data: detail, loading: detailLoading, failed: detailFailed, refetch: refetchDetail } = createRequest(
    selected, getOperatorActivity, () => setDetailAt(Date.now()), cause => {
      if (transientRunRead(cause)) return true;
      clearRuns();
      return false;
    });
  const impact = createMemo(() => { const run = detail(); return run && reportedImpact(run); });
  const lastRead = () => selected() ? detailAt() : loadedAt();
  const refreshing = () => selected() ? detailLoading() && !!detail() : activitiesLoading() && !!activities();
  const staleRead = () => selected() ? detailFailed() && !!detail() : loadError() && !!activities();
  let refreshDiagnosis: (() => void) | undefined;
  const refresh = async () => {
    if (refreshDiagnosis) { refreshDiagnosis(); return; }
    if (selected() && !await refetchDetail()) return;
    if (active) { notifications.refresh(); await refetch(); }
  };
  let backToRuns: HTMLButtonElement | undefined;
  let returnTo: 'view' | 'diagnosis' = 'view';
  const select = (id: string | null, diagnosis = false) => {
    const previousId = selected() ?? directDiagnostics();
    if (id) returnTo = diagnosis ? 'diagnosis' : 'view';
    setDetailAt(undefined);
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
    && [item.operatorName, item.operatorId, item.context, item.activityId].some(value => value?.toLowerCase().includes(search().trim().toLowerCase())))
    .sort((a, b) => Number(needsReview(b)) - Number(needsReview(a))));
  const operators = createMemo(() => [...new Map((activities()?.items ?? []).map(item => [item.operatorId, item.operatorName || item.operatorId])).entries()]);
  const filterDescription = () => search() || operator() || cursor() || activities()?.nextCursor ? filterHint : undefined;
  const working = createMemo(() => activities()?.workingCount ?? 0);
  const counts = notifications.counts;
  const runCount = () => counts()?.runs ?? activities()?.unreadCount ?? 0;
  const reviews = () => counts()?.submissions ?? 0;
  const updates = () => counts()?.updates ?? 0;
  const personal = () => updates() + (counts()?.changes ?? 0);
  const segmentCount = (tab: Segment) => tab === 'Catalog' ? updates() : tab === 'Installed' ? personal() : runCount();
  const total = () => runCount() + personal() + reviews();
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLElement | undefined;
  const [position, setPosition] = createSignal({ top: 0, right: 0, bottom: 0, width: window.innerWidth });
  // Consulted only by event handlers. A disappearing editor must be able to
  // unregister its draft during disposal without writing into a reactive scope.
  let dirty = false;
  const setDirty = (value: boolean) => { dirty = value; };
  const hasDraft = () => dirty || !!panel?.querySelector<HTMLTextAreaElement>('.operator-create textarea')?.value;
  const discardId = createUniqueId();
  let discard: HTMLDialogElement | undefined;
  let keep: HTMLButtonElement | undefined;
  let prior: HTMLElement | undefined;
  let discardAction: (() => void) | undefined;
  const [promptDraft, setPromptDraft] = createSignal(false);
  const askDiscard = (action: () => void) => {
    if (!discard || discard.open || locked()) return;
    prior = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    discardAction = action;
    setPromptDraft(!!panel?.querySelector<HTMLTextAreaElement>('.operator-create textarea')?.value);
    discard.showModal();
    keep?.focus();
  };
  const keepEditing = () => {
    discardAction = undefined; discard?.close();
    (prior?.isConnected && prior !== document.body ? prior : panel)?.focus();
    prior = undefined;
  };
  let panelSize: ResizeObserver | undefined;
  const dismiss = () => {
    panelSize?.disconnect();
    const held = document.activeElement === document.body || panel?.contains(document.activeElement);
    setDirty(false);
    setOpen(false); select(null); setCursor(null); setPrevious([]); setSearch(''); setOperator('');
    setSegment('Runs'); setInstalledVisited(false); setFocusCopy(undefined); setDirectRelease(undefined);
    if (held) {
      if (trigger?.isConnected) trigger.focus();
      else props.returnFocus?.();
    }
  };
  const close = () => {
    if (locked() || discard?.open) return;
    if (hasDraft()) askDiscard(dismiss); else dismiss();
  };
  const discardEdits = () => {
    if (locked() || !discard?.open) return;
    const action = discardAction;
    discardAction = undefined; discard.close(); prior = undefined;
    action?.();
  };
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !open() || event.isComposing) return;
    if (discard?.open) { event.preventDefault(); keepEditing(); } else close();
  };
  const positionPanel = () => {
    const view = window.visualViewport;
    const width = window.innerWidth;
    const bottom = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
    // Opening from Profile removes the menu item. Retain its last known anchor.
    const rect = trigger?.isConnected ? trigger.getBoundingClientRect() : undefined;
    const right = rect ? width - rect.right : position().right;
    const top = rect ? rect.bottom + 8 : position().top;
    setPosition({ width, bottom, top: Math.max(12, view?.offsetTop ?? 0, Math.min(top, window.innerHeight - bottom - 240)),
      right: Math.max(12, Math.min(right, width - (panel?.offsetWidth ?? 0) - 12)) });
  };
  const toggle = () => {
    if (open()) { close(); return; }
    positionPanel();
    setOpen(true);
    if (props.inProfile) props.onOpenFromProfile?.();
    queueMicrotask(() => {
      if (!open() || !panel) return;
      positionPanel(); panel.focus();
      // A settings editor can widen the popover without any window resize.
      if (typeof ResizeObserver !== 'undefined') {
        panelSize ??= new ResizeObserver(() => { if (open()) positionPanel(); });
        panelSize.observe(panel);
      }
    });
    if (directRelease()) return;
    void (async () => {
      const page = await refetch();
      if (!active || !page) return;
      if (page.unreadCount) {
        try { await acknowledgeOperatorActivities(page.latestSequence); if (active) await refetch(); }
        catch { /* Failed acknowledgment must leave unread visible. */ }
      }
      if (active) notifications.refresh();
    })();
  };
  const resize = () => {
    if (!open()) return;
    if (window.innerWidth !== position().width && !locked() && !hasDraft()) close();
    else positionPanel();
  };
  onSettled(() => {
    document.addEventListener('keydown', keydown);
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    const url = new URL(window.location.href);
    const linked = url.searchParams.getAll('operatorRelease');
    if (props.enabled && linked.length === 1 && /^[A-Za-z0-9_-]{1,128}$/.test(linked[0])) {
      setDirectRelease(linked[0]); setSegment('Catalog'); toggle();
      url.searchParams.delete('operatorRelease');
      window.history.replaceState(window.history.state, '', url);
    }
    return () => {
      active = false;
      panelSize?.disconnect();
      document.removeEventListener('keydown', keydown);
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
    };
  });
  const updatedDate = (value: string | number) => new Date(value);
  const stale = (value: string | number) => Date.now() - updatedDate(value).getTime() > 2 * 60_000;
  const cancel = async (id: string) => {
    setCancelling(id); setActionMessage('');
    try { await cancelOperatorActivity(id); if (active) { notifications.refresh(); await refetch(); } }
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
        aria-label="Operator activity" aria-description={notificationDescription(total())} aria-expanded={open() ? 'true' : 'false'} onClick={toggle}>
        <Icon path={mdiDeveloperBoard} size={props.inProfile ? 16 : 22} />
        <Show when={props.inProfile}><span>Operators</span></Show>
        <OperatorBadge count={total()} />
      </button>
  );
  return <Show when={props.enabled}>
    <div class="operator-activity-control">
      <Show when={props.inProfile && props.profileMount} fallback={renderTrigger()}>{mount =>
        <Show when={mount()()} keyed>{target => <Portal mount={target}>{renderTrigger()}</Portal>}</Show>}
      </Show>
      <Portal><Show when={open()}>
        {/* Keep the shade mounted until click: removing it on press can deliver the release to an iframe. */}
        <div class="operator-activity-backdrop" aria-hidden="true" onMouseDown={event => event.preventDefault()}
          onClick={event => { event.stopPropagation(); close(); }} />
        <section ref={panel} class={['operator-activity-panel operator-activity-panel--portal operator-dropdown', {
          'operator-activity-panel--active': segment() !== 'Runs' || working() > 0 || (activities()?.items.length ?? 0) > 1 || !!selected() || !!directDiagnostics(),
          'operator-activity-panel--compact': segment() === 'Runs' && working() === 0 && (activities()?.items.length ?? 0) <= 1 && !selected() && !directDiagnostics(),
          'operator-activity-panel--empty': !activitiesLoading() && !loadError() && !activities()?.items.length,
        }]} style={{ '--operator-bottom': `${position().bottom}px`,
          '--operator-top': position().width > 640 ? `${position().top}px` : '0px',
          top: position().width > 640 ? `${position().top}px` : undefined,
          right: position().width > 640 ? `${position().right}px` : undefined }}
          tabindex="-1" role="dialog" aria-label="Operator activity" aria-modal="false">
          <header><h2><Icon path={mdiDeveloperBoard} size={19} aria-hidden="true" />Operators</h2><button type="button" class="header-icon-button" aria-label="Close operators" disabled={locked()} onClick={close}><Icon path={mdiClose} size={20} /></button></header>
          <div class="operator-dropdown-segments" role="tablist" aria-label="Operator views">
            <For each={segments}>{name => <button type="button" role="tab" aria-description={notificationDescription(segmentCount(name))}
              aria-selected={segment() === name ? 'true' : 'false'}
              aria-controls={`operator-${name.toLowerCase()}-panel`} id={`operator-${name.toLowerCase()}-tab`}
              tabindex={segment() === name ? 0 : -1} disabled={locked()} onClick={() => { if (!locked()) showSegment(name); }}
              onKeyDown={event => { if (!locked() && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const next = segments.indexOf(name) + (event.key === 'ArrowRight' ? 1 : -1);
                const target = event.key === 'Home' ? segments[0] : event.key === 'End' ? segments[2]
                  : segments[(next + segments.length) % segments.length];
                showSegment(target); document.getElementById(`operator-${target.toLowerCase()}-tab`)?.focus();
              } }}>{name === 'Installed' ? 'My Operators' : name}<OperatorBadge count={segmentCount(name)} /></button>}</For>
          </div>
          <Show when={reviews() > 0}>
            <a class="operator-review-shortcut" href="/operators?view=submissions" aria-disabled={locked() ? 'true' : undefined}
              aria-description={notificationDescription(reviews())} onClick={event => {
                if (locked()) { event.preventDefault(); return; }
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0 || !hasDraft()) return;
                event.preventDefault(); askDiscard(() => window.location.assign('/operators?view=submissions'));
              }}>Submissions awaiting review <OperatorBadge count={reviews()} /><Icon path={mdiChevronRight} size={18} /></a>
          </Show>
          <div id="operator-catalog-panel" role="tabpanel" aria-labelledby="operator-catalog-tab" hidden={segment() !== 'Catalog'} class="operator-dropdown-view">
            <Show when={segment() === 'Catalog'}><OperatorCatalog initialRelease={directRelease()} locked={setLocked} configure={configureCopy}
              hasDraft={hasDraft} changed={() => { setInstalledVisited(false); setFocusCopy(undefined); }} /></Show>
          </div>
          <div id="operator-runs-panel" role="tabpanel" aria-labelledby="operator-runs-tab" hidden={segment() !== 'Runs'} class="operator-dropdown-view">
            <Show when={selected() || directDiagnostics()} fallback={<>
              <div class="operator-run-filters">
                <label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
                  <input type="search" aria-label="Find a run" aria-describedby={filterDescription()} placeholder="Find a run…"
                    value={search()} onInput={event => setSearch(event.currentTarget.value)} /></label>
                <div class="operator-dropdown-heading"><h3>Recent runs</h3>
                  <select aria-label="Filter runs by operator" aria-describedby={filterDescription()} value={operator()} onChange={event => setOperator(event.currentTarget.value)}>
                    <option value="">ALL OPERATORS</option><For each={operators()}>{entry => <option value={entry[0]}>{entry[1].toUpperCase()}</option>}</For>
                  </select>
                </div>
                <Show when={filterDescription()}><small id={filterHint} class="operator-dropdown-muted">Search and filter apply to the current page.</small></Show>
              </div>
              <Show when={!activitiesLoading() || !!activities()} fallback={<div class="operator-activity-state" role="status">Loading activity…</div>}>
                <Show when={!loadError() || !!activities()} fallback={<div class="operator-activity-state" role="alert"><strong>Activity unavailable</strong><span>Last known state cannot be treated as current.</span><button type="button" onClick={() => void refetch()}>Retry</button><Show when={cursor()}><button type="button" onClick={() => { setPrevious([]); setCursor(null); }}>Return to newest</button></Show></div>}>
                  <div class="operator-activity-list"><Show when={visible().length} fallback={<p class="operator-activity-state" role="status">{activities()?.items.length ? 'No matching runs' : 'No activity'}</p>}>
                    <For each={visible()}>{item => {
                      const id = createUniqueId();
                      const description = `${id}-name ${id}-status ${id}-context ${id}-updated`;
                      const label = `${id}-name ${id}-context ${id}-updated`;
                      return <article class="operator-activity-item" aria-labelledby={label}>
                        <header class="operator-card-title">
                          <OperatorMark kind="run" />
                          <div>
                            <h4 id={`${id}-name`}>{item.operatorName || item.operatorId}</h4>
                            <div id={`${id}-context`} class="operator-run-context">
                              <Show when={item.context || item.source}><span>{item.context || item.source}</span></Show>
                              <Show when={item.version}><span>{item.version}</span></Show>
                            </div>
                          </div>
                          <span id={`${id}-status`} class="operator-run-status" data-status={runOutcome(item)}>{runOutcome(item)}</span>
                        </header>
                        <Show when={item.resultSummary} fallback={<Show when={item.executionStatus === 'completed'}><small>Outcome details unavailable</small></Show>}>
                          <OperatorImpact counts={item.resultSummary} />
                        </Show>
                        <small id={`${id}-updated`}><time datetime={updatedDate(item.updatedAt).toJSON() ?? undefined}>Updated {formatOperatorTimestamp(updatedDate(item.updatedAt))}</time></small>
                        <Show when={item.authFailure}>{failure => <p>{piAuthFailureTitle(failure())}</p>}</Show>
                        <Show when={stale(item.updatedAt) && workingStates.has(item.executionStatus)}><small>Last observation may be stale</small></Show>
                        <Show when={item.progress}><p>{item.progress}</p></Show>
                        <Show when={item.attention && !item.authFailure}><span class="operator-activity-attention">Needs attention</span></Show>
                        <nav aria-labelledby={label}>
                          <button type="button" data-view={item.activityId} aria-label={`View ${item.activityId}`} aria-describedby={description}
                            onClick={() => select(item.activityId)}>{item.executionStatus === 'completed' ? 'View result' : 'View details'}<Icon path={mdiChevronRight} size={16} aria-hidden="true" /></button>
                          <button type="button" data-diagnosis={item.activityId} aria-label={`Diagnostics for ${item.activityId}`} aria-describedby={description}
                            onClick={() => select(item.activityId, true)}>
                            <Show when={item.executionStatus === 'failed'} fallback="Diagnostics"><Icon path={mdiStethoscope} size={16} aria-hidden="true" />Diagnose</Show>
                          </button>
                          <Show when={item.sessionId}>{sessionId =>
                            <a href={`/app?session=${encodeURIComponent(sessionId())}`} aria-describedby={description}>Open session</a>}
                          </Show>
                          <Show when={workingStates.has(item.executionStatus) && item.executionStatus !== 'unknown'
                            && !(item.executionStatus === 'cancel-requested' && ['stopped', 'released'].includes(item.cleanupStatus))}>
                            <button type="button" class="operator-cancel-run" disabled={loadError() || activitiesLoading() || cancelling() === item.activityId}
                              aria-label={`Cancel ${item.activityId}`} aria-describedby={description} onClick={() => void cancel(item.activityId)}>Cancel</button>
                          </Show>
                        </nav>
                      </article>;
                    }}</For>
                  </Show></div>
                  <OperatorActivityPages label="Run pages" hasNewer={previous().length > 0} hasNext={!!activities()?.nextCursor}
                    onNewer={newerPage} onNext={nextPage} />
                </Show>
              </Show>
            </>}>
              <div class="operator-dropdown-body"><button ref={backToRuns} type="button" class="operator-back-action" aria-label="Back to activities" onClick={() => select(null)}><Icon path={mdiChevronLeft} size={18} aria-hidden="true" />Recent runs</button>
                <Show when={directDiagnostics()}>{id => <div class="operator-activity-detail">
                  <OperatorActivityDiagnostics activityId={id()} openOnMount run={activities()?.items.find(item => item.activityId === id())}
                    registerRefresh={callback => { refreshDiagnosis = callback; }} />
                </div>}</Show>
                <Show when={selected()}><Show when={!detailLoading() || !!detail()} fallback={<p>Loading activity detail…</p>}><Show when={detail()} fallback={<div role="alert">Activity detail unavailable<button type="button" onClick={() => void refetchDetail()}>Retry detail</button></div>}>
                  {value => <div class="operator-activity-detail">
                    <div class="operator-catalog-title"><OperatorMark kind="run" />
                      <div><h3>{value().operatorName || value().operatorId}</h3><Show when={value().context || value().source}><p>{value().context || value().source}</p></Show></div>
                      <Show when={value().version}><span>{value().version}</span></Show></div>
                    <div class="operator-dropdown-heading">
                      <span class="operator-run-status" data-status={runOutcome(value(), impact())}>{runOutcome(value(), impact())}</span>
                      <Show when={value().attention && !value().authFailure}><span class="operator-activity-attention">Needs attention</span></Show>
                    </div>
                    <OperatorImpact counts={impact()} />
                    <Show when={value().executionStatus === 'cancel-requested' && runOutcome(value()) !== 'Stopped'}><p class="operator-effect-notice">Stop requested. Waiting for confirmation.</p></Show>
                    <Show when={value().progress}><p class="operator-run-progress">Progress: {value().progress}</p></Show>
                    <small>Updated {formatOperatorTimestamp(updatedDate(value().updatedAt))}<Show when={stale(value().updatedAt) && runOutcome(value()) === 'In progress'}> · Last observation may be stale</Show></small>
                    <Show when={nativeSelection(value().inferenceSelection)}>{selection => <p>Inference: Pi built-in providers · {selection().provider} / {selection().model} · {reasoningLabel(selection().reasoningLevel)}<Show when={selection().reasoningLevel !== null}> ({selection().reasoningSource === 'installation' ? 'installation override' : selection().reasoningSource === 'default' ? 'Medium default' : selection().reasoningSource ? 'inherited Pi default' : 'reasoning origin unavailable'})</Show></p>}</Show>
                    <Show when={value().authFailure}>{failure => <div role="alert"><p>{piAuthFailureTitle(failure())}</p><p>{piLoginRecoveryCopy}</p></div>}</Show>
                    <h4>Result</h4><Show when={value().result != null ? value() : undefined} keyed fallback={<p>{value().executionStatus === 'unknown' ? 'Outcome unknown'
                      : value().executionStatus === 'failed' ? 'Activity failed without a result' : value().executionStatus === 'completed' ? 'Result unavailable'
                        : runOutcome(value()) === 'Stopped' ? 'Stopped before a result was confirmed.' : 'Result pending'}</p>}>
                      {run => <OperatorActivityResult result={run.result} />}
                    </Show>
                    <details class="operator-run-metadata"><summary tabindex="0">Technical details</summary>
                      <p>Execution: {value().executionStatus}</p>
                      <p>Cleanup: {value().cleanupStatus === 'released' ? 'SDK release confirmed' : value().cleanupStatus}</p><p>Collection: {value().collectionStatus}</p>
                      <Show when={value().checkpoint != null}><p>Checkpoint saved.</p></Show>
                      <p>Activity ID: <span class="operator-full-id">{value().activityId}</span></p><button type="button" onClick={() => void copyId()}>Copy activity ID</button>
                    </details>
                    <button type="button" aria-expanded={diagnostics() ? 'true' : 'false'} onClick={() => setDiagnostics(value => !value)}>{diagnostics() ? 'Hide diagnostics' : 'View diagnostics'}</button>
                    <Show when={diagnostics()}><OperatorActivityDiagnostics activityId={value().activityId} openOnMount run={value()} embedded
                      registerRefresh={callback => { refreshDiagnosis = callback; }} /></Show>
                  </div>}
                </Show></Show></Show>
              </div>
            </Show>
          </div>
          <div id="operator-installed-panel" role="tabpanel" aria-labelledby="operator-installed-tab" hidden={segment() !== 'Installed'} class="operator-dropdown-view">
            <Show when={installedVisited()}>
              <Show when={focusCopy()} keyed fallback={<OperatorInstalled dirty={setDirty} confirmDiscard={askDiscard} locked={setLocked} configureCopy={configureCopy} opened={id => { select(id); setSegment('Runs'); void refetch(); }} />}>
                {copy => <OperatorInstalled dirty={setDirty} confirmDiscard={askDiscard} locked={setLocked} configureCopy={configureCopy} focusId={copy.id} back={() => setFocusCopy(undefined)}
                  opened={id => { select(id); setSegment('Runs'); void refetch(); }} />}
              </Show>
            </Show>
          </div>
          <Show when={segment() === 'Runs'}>
            <Show when={actionMessage()}><p class="operator-dropdown-notice" role="status">{actionMessage()}</p></Show>
            <Show when={!directDiagnostics() && !diagnostics()}>
              <Show when={refreshing()}><small role="status">Refreshing…</small></Show>
              <Show when={staleRead()}><p role="alert">Refresh failed. Showing the last verified information.</p></Show>
            </Show>
            <footer><small>{directDiagnostics() || diagnostics() ? 'Diagnostics' : (selected() ? !detail() : !activities()) ? 'Update unavailable'
              : lastRead() ? `Updated ${formatOperatorTime(lastRead()!)}` : 'Waiting for update'}</small>
              <button type="button" aria-label={directDiagnostics() || diagnostics() ? 'Refresh diagnostics' : 'Refresh runs'} disabled={locked()} onClick={() => void refresh()}><Icon path={mdiRefresh} size={16} aria-hidden="true" />Refresh</button></footer>
          </Show>
          <dialog ref={discard} class="operator-discard" role="alertdialog" aria-labelledby={`${discardId}-title`} aria-describedby={`${discardId}-reason`}
            onCancel={event => { event.preventDefault(); keepEditing(); }}>
            <h3 id={`${discardId}-title`}>Discard your changes?</h3>
            <p id={`${discardId}-reason`}>{promptDraft() ? 'Closing will discard your draft request. It won’t undo a request already sent to Codeflare.'
              : 'Closing now will keep the last saved settings. Your unsaved edits will be lost.'}</p>
            <div class="operator-dropdown-actions">
              <button ref={keep} type="button" class="operator-primary-action" onClick={keepEditing}>Keep editing</button>
              <button type="button" disabled={locked()} onClick={discardEdits}>Discard edits</button>
            </div>
          </dialog>
        </section>
      </Show></Portal>
    </div>
  </Show>;
};
export default OperatorActivityButton;
