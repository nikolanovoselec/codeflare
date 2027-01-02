import { createSignal, createUniqueId, flush, For, onCleanup, onSettled, Show, untrack, type Component } from 'solid-js';
import { mdiArrowRight, mdiAutoFix, mdiCheckCircleOutline, mdiChevronLeft, mdiCogOutline, mdiRefresh,
  mdiShieldCheckOutline, mdiShieldOutline, mdiUpdate } from '@mdi/js';
import { listCatalogUpdates, listPublishedReleases, updateCatalogRelease, type CatalogCard, type InstalledOperator } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';
import { OperatorMark } from './OperatorCardTitle';

export const CatalogAccess: Component<{ item: CatalogCard }> = props => {
  const item = () => props.item;
  return <dl class="operator-catalog-access">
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
  </dl>;
};

export const PermissionChanges: Component<{ item: CatalogCard }> = props => <>
  <p>Added: {props.item.permissions.filter(value => !props.item.installed!.permissions.includes(value)).join(', ') || 'None'}</p>
  <p>Removed: {props.item.installed!.permissions.filter(value => !props.item.permissions.includes(value)).join(', ') || 'None'}</p>
</>;

export const UpdateSummary: Component<{ count: number; disabled?: boolean; review: () => void }> = props => {
  const scope = createUniqueId();
  return <div class="operator-update-summary">
    <span id={scope}><Icon path={mdiUpdate} size={18} aria-hidden="true" /><span>{props.count} {props.count === 1 ? 'update' : 'updates'} · All pages</span></span>
    <button type="button" data-update-all aria-describedby={scope} disabled={props.disabled} onClick={props.review}>Update All</button>
  </div>;
};

export type UpdateScope = { count: number } | { item: CatalogCard | InstalledOperator };

type UpdateCard = CatalogCard & { installed: NonNullable<CatalogCard['installed']>; update: NonNullable<CatalogCard['update']> };
function eligible(item: CatalogCard): item is UpdateCard {
  return !!item.update && !!item.installed?.releaseId && item.update.fromReleaseId === item.installed.releaseId
    && item.update.releaseId === item.releaseId && item.update.version === item.version
    && item.installed.releaseId !== item.releaseId && item.installed.version !== item.version;
}

/** A partial list, duplicate copy or changed individual selection must never become a write set. */
async function readUpdates(scope: UpdateScope, active: () => boolean): Promise<UpdateCard[]> {
  if ('item' in scope) {
    const expected = scope.item;
    const pin = 'installed' in expected ? expected.installed : expected;
    const update = expected.update;
    if (!pin || !update) throw new Error('Missing update');
    const page = await listPublishedReleases('', null, update.releaseId);
    const [item] = page.items;
    if (page.total !== 1 || page.cursor || page.items.length !== 1 || !eligible(item) || item.operatorId !== expected.operatorId
      || item.releaseId !== update.releaseId || item.version !== update.version || item.installed.id !== pin.id
      || item.installed.revision !== pin.revision || item.installed.version !== pin.version || item.installed.releaseId !== update.fromReleaseId
      || item.update.fromPublicationRevision !== update.fromPublicationRevision
      || 'installed' in expected && (item.revision !== expected.revision || item.controlsRevision !== expected.controlsRevision
        || item.publicationRevision !== expected.publicationRevision || item.bundleDigest !== expected.bundleDigest)) throw new Error('Changed update');
    return [item];
  }
  const items: UpdateCard[] = [];
  const copies = new Set<string>(), operators = new Set<string>(), releases = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await listCatalogUpdates(cursor);
    if (!active() || page.total !== scope.count || !page.items.length) throw new Error('Incomplete update list');
    for (const item of page.items) {
      if (!eligible(item) || copies.has(item.installed.id) || operators.has(item.operatorId) || releases.has(item.releaseId)
        || items.length >= scope.count || items.length > 0 && item.controlsRevision !== items[0].controlsRevision) throw new Error('Changed update list');
      copies.add(item.installed.id); operators.add(item.operatorId); releases.add(item.releaseId);
      items.push(item);
    }
    cursor = page.cursor;
    if (cursor && (cursor !== items[items.length - 1].releaseId || items.length >= scope.count)) throw new Error('Invalid update page');
  } while (cursor);
  if (items.length !== scope.count) throw new Error('Incomplete update list');
  return items;
}

const OperatorUpdates: Component<{ scope: UpdateScope; source: 'Catalog' | 'installations'; locked: (value: boolean) => void;
  configure: (id: string) => void; close: (refresh: boolean) => void; changed?: () => void }> = props => {
  let alive = true;
  let submitted = false;
  let heading: HTMLHeadingElement | undefined;
  let body: HTMLDivElement | undefined;
  const notice = createUniqueId();
  const progress = createUniqueId();
  const scope = untrack(() => props.scope);
  const single = 'item' in scope;
  const copyName = single && 'installationName' in scope.item ? scope.item.installationName : undefined;
  const { data: updates, loading, failed } = createRequest(() => props.scope, scope => readUpdates(scope, () => alive));
  const [acknowledged, setAcknowledged] = createSignal(new Set<string>());
  const [pending, setPending] = createSignal(false);
  const [results, setResults] = createSignal<boolean[]>([]);
  const done = () => !pending() && results().length > 0;
  const successful = () => results().filter(Boolean).length;
  const ready = () => {
    const items = updates();
    return !!items?.length && items.every(item => acknowledged().has(item.releaseId));
  };
  onSettled(() => { heading?.focus(); });
  onCleanup(() => { alive = false; });
  const apply = async () => {
    const reviewed = updates();
    if (!reviewed || !ready() || submitted || !alive) return;
    submitted = true;
    setPending(true); props.locked(true); flush();
    if (!single && body) body.scrollTop = 0;
    try {
      for (const item of reviewed) {
        if (!alive) return;
        let confirmed = false;
        try {
          const saved = await updateCatalogRelease(item);
          confirmed = saved.id === item.installed.id && saved.revision === item.installed.revision + 1
            && saved.enabled === false && saved.releaseId === item.releaseId && saved.operatorId === item.operatorId;
        } catch { /* An uncertain outcome is not permission to retry. */ }
        if (!alive) return;
        if (single && confirmed) { props.configure(item.installed.id); return; }
        setResults(previous => [...previous, confirmed]);
      }
      props.changed?.();
      if (body) body.scrollTop = 0;
      heading?.focus();
    } finally { if (alive) { props.locked(false); setPending(false); } }
  };
  const refresh = () => props.close(true);
  return <>
    <div class="operator-dropdown-heading operator-update-heading">
      <h3 ref={heading} tabindex="-1">{single ? 'Review update' : done() ? 'Update results' : 'Review updates'}</h3>
      <Show when={!done() && !failed()}><button type="button" class="operator-back-action" disabled={pending()} onClick={() => props.close(false)}>
        <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />Cancel</button></Show>
    </div>
    <div ref={body} class="operator-dropdown-body operator-catalog operator-updates">
      <Show when={!loading()} fallback={<p role="status" class="operator-activity-state">Checking updates…</p>}>
        <Show when={!failed()} fallback={<p role="alert" class="operator-activity-state">Updates changed or unavailable. Refresh before reviewing again.</p>}>
          <Show when={!done()} fallback={<Show when={single} fallback={
            <p role="status">{successful()} updated · {results().length - successful()} not confirmed. {successful() === results().length
              ? 'Review settings in My Operators before enabling.' : 'Check My Operators before retrying.'}</p>}>
            <p role="alert">Change not confirmed. Refresh before trying again.</p>
          </Show>}>
            <Show when={!single && updates()?.length}>
              <progress aria-label="Copies reviewed" max={updates()!.length} value={acknowledged().size} />
            </Show>
            <p id={notice} class="operator-effect-notice">{single ? 'Your copy will be disabled.' : 'Updated copies will be disabled.'} Saved settings are kept. Schedules need new consent.</p>
          </Show>
          <For each={updates()}>{(item, index) => {
            const id = createUniqueId();
            const checked = () => acknowledged().has(item.releaseId);
            const access = () => <>
              <CatalogAccess item={item} />
              <div id={`${id}-changes`} class="operator-permission-changes"><PermissionChanges item={item} /></div>
              <label class="operator-update-consent"><input type="checkbox" checked={checked()} disabled={pending() || done()}
                aria-label={`I reviewed the changes for ${item.name}`} aria-describedby={`${id}-versions ${id}-changes`}
                onChange={event => {
                  const next = new Set(acknowledged());
                  if (event.currentTarget.checked) next.add(item.releaseId); else next.delete(item.releaseId);
                  setAcknowledged(next);
                }} />I reviewed the changes</label>
            </>;
            return <article class="operator-installed-item operator-update-item" aria-label={item.name}>
              <header class="operator-card-title">
                <OperatorMark kind={item.repositoryUrl === 'https://local-build.invalid/' ? 'local' : 'release'} />
                <div><h4>{item.name}</h4><strong id={`${id}-versions`}>{item.installed.version} → {item.version}</strong></div>
              </header>
              <small><Show when={copyName && copyName !== item.name}>{copyName} · </Show>{item.repositoryUrl === 'https://local-build.invalid/' ? 'Local build' : item.repositoryUrl.replace('https://github.com/', '')}</small>
              <Show when={single || !pending() && !done()} fallback={
                <strong class="operator-update-result" data-confirmed={results()[index()]?.toString()}>{results()[index()] === undefined
                  ? index() === results().length ? 'Updating…' : 'Waiting' : results()[index()] ? 'Updated · Disabled' : 'Not confirmed'}</strong>}>
                <p>{item.description}</p>
                <Show when={single} fallback={<details>
                  <summary aria-label={`Source and access for ${item.name}${checked() ? ' · Reviewed' : ''}`}>
                    <span>Source and access</span>
                    <Show when={checked()}><span class="operator-catalog-allowed">
                      <Icon path={mdiCheckCircleOutline} size={16} aria-hidden="true" />Reviewed</span></Show>
                  </summary>
                  {access()}
                </details>}><h5>Source and access</h5>{access()}</Show>
              </Show>
              <Show when={!single && done()}>
                <Show when={results()[index()]} fallback={<small>Check this copy in My Operators before retrying.</small>}>
                  <small>Check saved settings before enabling runs.</small>
                  <button type="button" onClick={() => props.configure(item.installed.id)}>
                    <Icon path={mdiCogOutline} size={16} aria-hidden="true" />Configure {item.name}</button>
                </Show>
              </Show>
            </article>;
          }}</For>
        </Show>
      </Show>
    </div>
    <Show when={!loading()}><div class="operator-dropdown-actions operator-update-actions">
      <Show when={(single || !done()) && updates()}>{items => <>
        <small id={progress} role="status">{pending() ? `Updating ${Math.min(results().length + 1, items().length)} of ${items().length}…`
          : `${acknowledged().size} of ${items().length} reviewed`}</small>
        <button type="button" class="operator-primary-action" aria-describedby={done() ? progress : `${notice} ${progress}`}
          disabled={!ready() || pending() || done()} onClick={() => void apply()}>
          <Icon path={mdiUpdate} size={16} aria-hidden="true" />{single ? `Switch to ${items()[0].version}` : 'Confirm updates'}</button>
      </>}</Show>
      <Show when={failed() || done()}><button type="button" onClick={refresh}>
        <Icon path={mdiRefresh} size={16} aria-hidden="true" />Refresh {props.source}</button></Show>
    </div></Show>
  </>;
};
export default OperatorUpdates;
