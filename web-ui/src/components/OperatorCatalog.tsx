import { For, Show, createEffect, createMemo, createSignal, createUniqueId, flush, onCleanup, untrack, type Component } from 'solid-js';
import { mdiArrowRight, mdiCheckCircleOutline, mdiChevronLeft, mdiChevronRight, mdiCogOutline, mdiLockOutline, mdiMagnify,
  mdiPlus, mdiRefresh, mdiShieldCheckOutline, mdiTagOutline } from '@mdi/js';
import { ApiError } from '../api/fetch-helper';
import { activateCatalogRelease, listPublishedReleases, updateCatalogRelease, type CatalogCard } from '../api/operator-management';
import OperatorUpdates, { CatalogAccess, PermissionChanges, UpdateSummary, type UpdateScope } from './OperatorUpdates';
import { createRequest } from '../hooks/createRequest';
import { formatOperatorTime } from '../lib/operator-time';
import OperatorActivityPages from './OperatorActivityPages';
import Icon from './Icon';
import { OperatorMark } from './OperatorCardTitle';

const OperatorCatalog: Component<{ initialRelease?: string; locked: (value: boolean) => void; configure: (id: string) => void;
  hasDraft: () => boolean; changed: () => void }> = props => {
  const [updateScope, setUpdateScope] = createSignal<UpdateScope>();
  const [draftWarning, setDraftWarning] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [search, setSearch] = createSignal('');
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [selected, setSelected] = createSignal<string | null>(untrack(() => props.initialRelease ?? null));
  const [updated, setUpdated] = createSignal<number>();
  const [pending, setPending] = createSignal(false);
  const [conflict, setConflict] = createSignal(false);
  const [reviewed, setReviewed] = createSignal(false);
  const activationNotice = createUniqueId();
  const changes = createUniqueId();
  let alive = true;
  let heading: HTMLHeadingElement | undefined;
  let input: HTMLInputElement | undefined;
  let lastRelease: string | null = null;
  let recoveryButton: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  createEffect(query, value => {
    if (!value && !untrack(search)) return;
    const timer = setTimeout(() => { setPrevious([]); setCursor(null); setSearch(value.trim()); }, 220);
    return () => clearTimeout(timer);
  });
  onCleanup(() => { alive = false; });
  const { data: page, failed, loading, refetch } = createRequest(
    () => ({ search: search(), cursor: cursor(), release: selected() }),
    value => listPublishedReleases(value.search, value.cursor, value.release).catch((error: unknown) => {
      // A 404 deliberately does not distinguish an absent release from a denied one.
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }),
    result => { if (result) setUpdated(Date.now()); setReviewed(false); },
  );
  const detail = () => page()?.items.find(item => item.releaseId === selected());
  createEffect(() => !loading() && page(), data => {
    if (!data) return;
    if (untrack(selected)) heading?.focus();
    else if (lastRelease) {
      const button = list?.querySelector<HTMLButtonElement>(`[data-release="${lastRelease}"]`);
      (button ?? input)?.focus(); lastRelease = null;
    }
  });
  const back = () => {
    if (pending()) return;
    lastRelease = selected(); setSelected(null); setConflict(false); setReviewed(false);
  };
  const refresh = () => {
    if (pending()) return;
    const reset = !!selected() || !!cursor();
    back(); setPrevious([]); setCursor(null);
    if (!reset) void refetch();
  };
  const retry = () => {
    if (pending() || loading()) return;
    if (!selected()) input?.focus();
    void refetch();
  };
  const recovery = createMemo(() => {
    if (loading() || query().trim() !== search()) return;
    if (failed()) {
      const message = selected() ? 'Couldn’t load this release' : search() ? 'Couldn’t load search results' : 'Couldn’t load the Catalog';
      return { message, label: 'Try again', action: retry, icon: mdiRefresh };
    }
    if (selected() && !detail()) return { message: 'This release is unavailable', label: 'Back to Catalog', action: back, icon: mdiChevronLeft };
    if (page() !== null) return;
    if (cursor()) return { message: 'This page is unavailable', label: 'Back to first page', action: () => { input?.focus(); refresh(); }, icon: mdiChevronLeft };
    return { message: 'Catalog unavailable', hint: 'Ask your administrator about Catalog access.', label: 'Check again', action: retry, icon: mdiRefresh };
  });
  createEffect(recovery, state => {
    // Restore focus after a page or release button disappears, not while typing or switching tabs.
    if (state && document.activeElement === document.body) recoveryButton?.focus();
  });
  const reviewUpdate = (scope: UpdateScope) => {
    if (props.hasDraft()) { setDraftWarning(true); return; }
    setDraftWarning(false); setUpdateScope(scope);
  };
  const closeUpdates = (reload: boolean) => {
    const scope = updateScope();
    setUpdateScope(undefined);
    if (reload) { refresh(); queueMicrotask(() => input?.focus()); return; }
    const selector = scope && 'item' in scope ? `[data-release="${scope.item.update?.releaseId}"]` : '[data-update-all]';
    queueMicrotask(() => (list?.querySelector<HTMLButtonElement>(selector) ?? input)?.focus());
  };
  const replacing = (item: CatalogCard) => !!item.installed && item.installed.releaseId !== item.releaseId;
  const activate = async (item: CatalogCard) => {
    if (pending() || conflict() || loading() || item !== detail()) return;
    const { installed, revision, publicationRevision, controlsRevision, operatorId } = item;
    if (installed && !replacing(item)) { props.configure(installed.id); return; }
    if (installed && !reviewed()) return;
    if (item.update && props.hasDraft()) { setDraftWarning(true); return; }
    // Publish both guards before another same-turn click or dismissal can run.
    setPending(true); props.locked(true); flush();
    try {
      const result = item.update ? await updateCatalogRelease(item) : await activateCatalogRelease(item.releaseId, {
        operatorId, revision, publicationRevision, controlsRevision,
        ...(installed && { replace: { id: installed.id, revision: installed.revision, reviewed: true as const } }) });
      if (result.enabled !== false || result.revision !== (installed?.revision ?? 0) + 1
        || installed && result.id !== installed.id) throw new Error('Unconfirmed change');
      if (alive) props.configure(result.id);
    } catch { if (alive) setConflict(true); }
    finally { if (alive) { props.locked(false); setPending(false); } }
  };
  return <Show when={updateScope()} fallback={<>
    <Show when={draftWarning()}><p role="alert">Save or discard your changes in My Operators before updating.</p></Show>
    <Show when={!selected()}><label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
      <input ref={input} type="search" maxlength="256" aria-label="Search Catalog" placeholder="Search Catalog…" value={query()}
        onInput={event => setQuery(event.currentTarget.value)} /></label></Show>
    <Show when={selected() && (!recovery() || failed())}><button type="button" class="operator-back-action" disabled={pending()} onClick={back}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />Catalog</button></Show>
    <div ref={list} class="operator-dropdown-body operator-catalog">
      <Show when={!loading() && query().trim() === search()} fallback={<p class="operator-activity-state" role="status">Loading Catalog…</p>}>
        <Show when={recovery()}>{state =>
          <div class="operator-activity-state operator-catalog-recovery" role="alert">
            <Icon path={mdiTagOutline} class="operator-catalog-mark" size={21} aria-hidden="true" />
            <div><strong>{state().message}</strong>
              <Show when={state().hint}>{hint => <p>{hint()}</p>}</Show>
            </div>
            <button ref={recoveryButton} type="button" onClick={() => state().action()}>
              <Icon path={state().icon} size={16} aria-hidden="true" />{state().label}
            </button>
          </div>}
        </Show>
        <Show when={!recovery()}>
          <Show when={detail()} fallback={<>
            <Show when={page()?.updateCount}>{count => <UpdateSummary count={count()} review={() => reviewUpdate({ count: count() })} />}</Show>
            <Show when={page()?.items.length} fallback={<p class="operator-activity-state" role="status">{search() ? 'No matching releases.' : 'No releases available.'}</p>}>
              <div class="operator-dropdown-heading"><span class="operator-catalog-trust"><Icon path={mdiShieldCheckOutline} size={16} aria-hidden="true" />Approved by your administrator</span>
                <small>{page()?.total} {page()?.total === 1 ? 'release' : 'releases'}</small></div>
            </Show>
            <For each={page()?.items}>{item => {
              const description = createUniqueId();
              const local = item.repositoryUrl === 'https://local-build.invalid/';
              return <button type="button" class="operator-catalog-card" data-update={item.update ? 'true' : undefined} aria-label={`Review ${item.name} ${item.version}${item.update ? ' · Update Available' : ''}`}
                aria-describedby={`${description}-purpose ${description}-access`} data-release={item.releaseId}
                onClick={() => {
                  if (item.update) { reviewUpdate({ item }); return; }
                  setSelected(item.releaseId); setReviewed(false); setConflict(false);
                }}>
                <span class="operator-card-title">
                  <OperatorMark kind={local ? 'local' : item.update ? 'dispatcher' : 'release'} />
                  <span><strong>{item.name}</strong><small>{item.version} · {local ? 'Local build' : 'GitHub release'}</small></span>
                </span>
                <span id={`${description}-purpose`} class="operator-catalog-purpose">{item.description}</span>
                <span class="operator-release-row">
                  <span id={`${description}-access`} class="operator-catalog-badges">
                    <Show when={item.update}>
                      <small class="operator-update-badge">Update Available</small>
                      <Show when={item.installed}>{copy => <small>You have {copy().version}</small>}</Show>
                    </Show>
                    <For each={item.permissions}>{permission => <small>{permission}</small>}</For>
                    <Show when={item.installed?.releaseId === item.releaseId}><small>Your Catalog copy</small></Show>
                  </span>
                  <span class="operator-release-action">
                    <Show when={item.update} fallback={<>View release<Icon path={mdiChevronRight} size={16} aria-hidden="true" /></>}>
                      <Icon path={mdiArrowRight} size={16} aria-hidden="true" />Review update
                    </Show>
                  </span>
                </span>
              </button>;
            }}</For>
            <OperatorActivityPages label="Catalog pages" hasNewer={previous().length > 0} hasNext={!!page()?.cursor}
              onNewer={() => { setCursor(previous()[previous().length - 1] ?? null); setPrevious(values => values.slice(0, -1)); }}
              onNext={() => { setPrevious(values => [...values, cursor()]); setCursor(page()!.cursor); }} />
          </>}>
            {item => <>
              <div class="operator-catalog-title"><OperatorMark kind={item().repositoryUrl === 'https://local-build.invalid/' ? 'local' : 'release'} />
                <div><h3 ref={heading} tabindex="-1">{item().name}</h3><small>{item().repositoryUrl === 'https://local-build.invalid/'
                  ? 'Local build · Publisher not verified' : item().repositoryUrl.replace('https://github.com/', '')}</small></div>
                <span>{item().version}</span></div>
              <p>{item().description}</p>
              <section class="operator-release-facts" aria-label="Source and access">
                <h4>Source and access</h4>
                <p class="operator-catalog-trust operator-catalog-allowed"><Icon path={mdiCheckCircleOutline} size={16} aria-hidden="true" />Allowed by your organization</p>
                <CatalogAccess item={item()} />
              </section>
              <Show when={replacing(item())} fallback={<p id={activationNotice} class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />
                {item().installed ? 'Your Catalog copy is installed. Configure it in My Operators.' : 'Activation creates a disabled Catalog copy. Review its settings before enabling it.'}</p>}>
                <div class="operator-catalog-note"><div>
                  <div id={changes} class="operator-permission-changes">
                    <strong>{item().installed!.version} → {item().version}</strong>
                    <PermissionChanges item={item()} />
                  </div>
                  <p id={activationNotice}>Only your Catalog copy changes. Review its saved settings before enabling this version. Any schedule will need new consent.</p>
                  <label><input type="checkbox" aria-describedby={changes} checked={reviewed()} disabled={pending() || conflict()}
                    onChange={event => setReviewed(event.currentTarget.checked)} /> I reviewed the changes</label>
                </div></div>
              </Show>
              <Show when={conflict()}><p class="operator-activity-state" role="alert">Change not confirmed. Refresh the Catalog before trying again.</p></Show>
            </>}
          </Show>
        </Show>
      </Show>
    </div>
    <Show when={!recovery()}><div class="operator-dropdown-actions">
      <small>{selected() ? 'No automatic runs' : updated() ? `Updated ${formatOperatorTime(updated()!)}` : 'Catalog'}</small>
      <Show when={!selected() || conflict()}>
        <button type="button" aria-label="Refresh Catalog" disabled={pending() || loading()} onClick={refresh}>
          <Icon path={mdiRefresh} size={16} aria-hidden="true" /> Refresh</button>
      </Show>
      <Show when={!loading() && detail()}>{item => <button type="button" class="operator-primary-action" aria-describedby={activationNotice}
        disabled={pending() || conflict() || (replacing(item()) && !reviewed())} onClick={() => void activate(item())}>
        <Icon path={item().installed ? mdiCogOutline : mdiPlus} size={16} aria-hidden="true" />
        {item().installed ? replacing(item()) ? `Switch to ${item().version}` : 'Configure' : 'Activate'}
      </button>}</Show>
    </div></Show>
  </>}>
    {scope => <OperatorUpdates scope={scope()} source="Catalog" locked={props.locked} configure={props.configure}
      changed={props.changed} close={closeUpdates} />}
  </Show>;
};
export default OperatorCatalog;
