import { For, Show, createEffect, createMemo, createSignal, flush, onCleanup, type Component } from 'solid-js';
import { mdiArrowRight, mdiAutoFix, mdiCheckCircleOutline, mdiChevronLeft, mdiChevronRight, mdiCogOutline, mdiLockOutline, mdiMagnify,
  mdiPlus, mdiRefresh, mdiShieldCheckOutline, mdiShieldOutline, mdiTagOutline } from '@mdi/js';
import { ApiError } from '../api/fetch-helper';
import { activateCatalogRelease, listPublishedReleases, type CatalogCard } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import { formatOperatorTime } from '../lib/operator-time';
import OperatorActivityPages from './OperatorActivityPages';
import Icon from './Icon';

const OperatorCatalog: Component<{ initialRelease?: string; locked: (value: boolean) => void; configure: (id: string) => void }> = props => {
  const [query, setQuery] = createSignal('');
  const [search, setSearch] = createSignal('');
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [previous, setPrevious] = createSignal<Array<string | null>>([]);
  const [selected, setSelected] = createSignal<string | null>(props.initialRelease ?? null);
  const [updated, setUpdated] = createSignal<number>();
  const [pending, setPending] = createSignal(false);
  const [conflict, setConflict] = createSignal(false);
  const [reviewed, setReviewed] = createSignal(false);
  let alive = true;
  let heading: HTMLHeadingElement | undefined;
  let input: HTMLInputElement | undefined;
  let lastRelease: string | null = null;
  let recoveryButton: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  createEffect(query, value => {
    if (!value && !search()) return;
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
    if (selected()) heading?.focus();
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
  const replacing = (item: CatalogCard) => !!item.installed && item.installed.releaseId !== item.releaseId;
  const activate = async (item: CatalogCard) => {
    if (pending() || conflict() || loading() || item !== detail()) return;
    const { installed, revision, publicationRevision, controlsRevision, operatorId } = item;
    if (installed && !replacing(item)) { props.configure(installed.id); return; }
    if (installed && !reviewed()) return;
    // Publish both guards before another same-turn click or dismissal can run.
    setPending(true); props.locked(true); flush();
    try {
      const result = await activateCatalogRelease(item.releaseId, { operatorId, revision, publicationRevision, controlsRevision,
        ...(installed && { replace: { id: installed.id, revision: installed.revision, reviewed: true as const } }) });
      if (result.revision !== (installed?.revision ?? 0) + 1 || installed && result.id !== installed.id) throw new Error('Unconfirmed change');
      if (alive) props.configure(result.id);
    } catch { if (alive) setConflict(true); }
    finally { if (alive) { props.locked(false); setPending(false); } }
  };
  return <>
    <Show when={!selected()}><label class="operator-run-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
      <input ref={input} type="search" maxlength="256" aria-label="Search Catalog" placeholder="Search catalog…" value={query()}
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
            <Show when={page()?.items.length} fallback={<p class="operator-activity-state" role="status">{search() ? 'No matching releases.' : 'No releases available.'}</p>}>
              <div class="operator-dropdown-heading"><span class="operator-catalog-trust"><Icon path={mdiShieldCheckOutline} size={16} aria-hidden="true" />Approved by your administrator</span>
                <small>{page()?.total} {page()?.total === 1 ? 'release' : 'releases'}</small></div>
            </Show>
            <For each={page()?.items}>{item =>
              <button type="button" class="operator-catalog-card" aria-label={`Review ${item.name} ${item.version}`} data-release={item.releaseId}
                onClick={() => { setSelected(item.releaseId); setReviewed(false); setConflict(false); }}>
                <Icon path={mdiTagOutline} size={18} class="operator-catalog-mark" aria-hidden="true" />
                <span><strong>{item.name}</strong> <small>{item.version}</small>
                  <span class="operator-catalog-purpose">{item.description}</span>
                  <span class="operator-catalog-badges"><For each={item.permissions}>{permission => <small>{permission}</small>}</For>
                    <Show when={item.installed?.releaseId === item.releaseId}><small>Your Catalog copy</small></Show></span>
                </span><Icon path={mdiChevronRight} size={16} aria-hidden="true" />
              </button>}
            </For>
            <OperatorActivityPages label="Catalog pages" hasNewer={previous().length > 0} hasNext={!!page()?.cursor}
              onNewer={() => { setCursor(previous()[previous().length - 1] ?? null); setPrevious(values => values.slice(0, -1)); }}
              onNext={() => { setPrevious(values => [...values, cursor()]); setCursor(page()!.cursor); }} />
          </>}>
            {item => <>
              <div class="operator-catalog-title"><Icon path={mdiTagOutline} class="operator-catalog-mark" size={21} aria-hidden="true" />
                <div><h3 ref={heading} tabindex="-1">{item().name}</h3><small>{item().repositoryUrl === 'https://local-build.invalid/'
                  ? 'Local build · Publisher not verified' : item().repositoryUrl.replace('https://github.com/', '')}</small></div>
                <span>{item().version}</span></div>
              <p>{item().description}</p>
              <h4>Source and access</h4>
              <dl class="operator-catalog-access">
                <Show when={item().packageName}>{original => <><dt>Package name</dt><dd>{original()}</dd></>}</Show>
                <dt><Icon path={mdiShieldCheckOutline} size={16} aria-hidden="true" />{item().repositoryUrl === 'https://local-build.invalid/' ? 'Local build' : 'GitHub release'}</dt><dd class="operator-catalog-allowed">Admin approved</dd>
                <dt><Icon path={mdiShieldOutline} size={16} aria-hidden="true" />Actions</dt><dd>{item().permissions.join(' · ') || 'None'}</dd>
                <dt><Icon path={mdiArrowRight} size={16} aria-hidden="true" />Allowed destinations</dt><dd>{item().destinations.join(', ') || 'None'}</dd>
                <Show when={item().permissions.includes('Inference')}><dt><Icon path={mdiAutoFix} size={16} aria-hidden="true" />Inference</dt><dd>Your default model</dd></Show>
                <dt><Icon path={mdiCogOutline} size={16} aria-hidden="true" />Setup</dt><dd>{item().setup.length ? `${item().setup.join(', ')} required` : 'No settings required'}</dd>
                <dt>Operation limit</dt><dd>{item().limits.operationLimit} per run</dd>
                <Show when={item().destinations.length}><dt>Response limit</dt><dd>{item().limits.sourceResponseBytes.toLocaleString()} bytes</dd></Show>
                <Show when={item().limits.inferenceRequestBytes}>{bytes => <><dt>Inference request</dt><dd>{bytes().toLocaleString()} bytes</dd></>}</Show>
                <dt>Scheduling</dt><dd>{item().limits.automatic ? 'Optional, off by default' : 'Manual only'}</dd>
              </dl>
              <p class="operator-catalog-trust operator-catalog-allowed"><Icon path={mdiCheckCircleOutline} size={16} aria-hidden="true" />Allowed by your organization</p>
              <Show when={replacing(item())} fallback={<p class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />
                {item().installed ? 'Your Catalog copy is installed. Configure it in My Operators.' : 'Activation creates a disabled Catalog copy. Review its settings before enabling it.'}</p>}>
                <div class="operator-catalog-note"><div>
                  <strong>{item().installed!.version} → {item().version}</strong>
                  <p>Added: {item().permissions.filter(value => !item().installed!.permissions.includes(value)).join(', ') || 'None'}</p>
                  <p>Removed: {item().installed!.permissions.filter(value => !item().permissions.includes(value)).join(', ') || 'None'}</p>
                  <p>Only your Catalog copy changes. Review its saved settings before enabling this version. Any schedule will need new consent.</p>
                  <label><input type="checkbox" checked={reviewed()} disabled={pending() || conflict()}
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
      <Show when={!loading() && detail()}>{item => <button type="button" class="operator-primary-action"
        disabled={pending() || conflict() || (replacing(item()) && !reviewed())} onClick={() => void activate(item())}>
        <Icon path={item().installed ? mdiCogOutline : mdiPlus} size={16} aria-hidden="true" />
        {item().installed ? replacing(item()) ? `Switch to ${item().version}` : 'Configure' : 'Activate'}
      </button>}</Show>
    </div></Show>
  </>;
};
export default OperatorCatalog;
