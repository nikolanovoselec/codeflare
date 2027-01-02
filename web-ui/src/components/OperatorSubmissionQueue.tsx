import { For, Show, createSignal, onCleanup, type Component } from 'solid-js';
import { mdiArrowRight, mdiChevronDown, mdiChevronUp, mdiEarth, mdiMagnify } from '@mdi/js';
import { listSubmissionGroups, listSubmissionHistory, type SubmissionFilter, type SubmissionGroup, type SubmissionSummary } from '../api/operator-management';
import { createRequest } from '../hooks/createRequest';
import Icon from './Icon';
import OperatorActivityPages from './OperatorActivityPages';
import OperatorCardTitle from './OperatorCardTitle';

const filters = { all: 'All', pending: 'Needs review', approved: 'Approved' } as const;
const label = (item: SubmissionSummary) => item.status === 'pending' ? item.update ? 'Review update' : 'Review'
  : item.status === 'changes' ? 'View feedback' : 'View';
const status = (item: SubmissionSummary) => item.status === 'pending' ? item.update ? 'Update' : 'Needs review'
  : item.status === 'changes' ? 'Changes requested' : item.published ? 'Published' : 'Approved';

function pages() {
  const [stack, setStack] = createSignal<(string | null)[]>([null]);
  return { cursor: () => stack()[stack().length - 1] ?? null, newer: () => stack().length > 1,
    reset: () => setStack([null]), back: () => setStack(value => value.slice(0, -1)),
    next: (id?: string | null) => { if (id) setStack(value => [...value, id]); } };
}

type Selection = { locked: boolean; selectedId?: string;
  select: (item: SubmissionSummary, trigger: HTMLButtonElement, live: string | null) => void };
const QueueCard: Component<Selection & { group: SubmissionGroup }> = props => {
  const item = () => props.group;
  const [expanded, setExpanded] = createSignal(false);
  const history = pages();
  const versions = createRequest(() => expanded() ? { operatorId: item().operatorId, exclude: item().id, cursor: history.cursor() } : null,
    value => listSubmissionHistory(value.operatorId, value.exclude, value.cursor));
  return <article class="operator-card" aria-label={item().name} aria-current={props.selectedId === item().operatorId ? 'true' : undefined}>
    <OperatorCardTitle name={item().name} profile="dispatcher">
      {item().source === 'github-release' ? 'GitHub release' : 'Local build'} · {item().versions} {item().versions === 1 ? 'version' : 'versions'}
    </OperatorCardTitle>
    <div class="operator-queue-state">
      <span data-state={item().status}>{status(item())} · {item().version}</span>
      <Show when={item().live && !item().published}><small><Icon path={mdiEarth} size={15} aria-hidden="true" />{item().live} live</small></Show>
    </div>
    <Show when={item().description}><p>{item().description}</p></Show>
    <button type="button" class={item().status === 'pending' ? 'admin-primary-button' : 'admin-secondary-button'} disabled={props.locked}
      onClick={event => props.select(item(), event.currentTarget, item().live)}>{label(item())} {item().version}<Icon path={mdiArrowRight} size={16} aria-hidden="true" /></button>
    <Show when={item().versions > 1}>
      <button type="button" class="operator-history-toggle" aria-expanded={expanded() ? 'true' : 'false'} disabled={props.locked}
        onClick={() => setExpanded(value => !value)}>Version history ({item().versions - 1})
        <Icon path={expanded() ? mdiChevronUp : mdiChevronDown} size={18} aria-hidden="true" /></button>
      <Show when={expanded()}>
        <Show when={versions.loading()}><p role="status">Loading versions…</p></Show>
        <Show when={versions.failed()}><div role="alert">History unavailable. <button class="admin-secondary-button" type="button" onClick={() => void versions.refetch()}>Retry history</button></div></Show>
        <For each={versions.data()?.items}>{version => <div class="operator-history-version">
          <span>{status(version)}</span>
          <button type="button" class="admin-secondary-button" disabled={props.locked} onClick={event => props.select(version, event.currentTarget, item().live)}>
            {label(version)} {version.version}
          </button>
        </div>}</For>
        <Show when={!props.locked && !versions.loading()}><OperatorActivityPages label={`Versions of ${item().name}`} hasNewer={history.newer()} hasNext={!!versions.data()?.cursor}
          onNewer={history.back} onNext={() => history.next(versions.data()?.cursor)} /></Show>
      </Show>
    </Show>
  </article>;
};

const OperatorSubmissionQueue: Component<Selection & { revision: number }> = props => {
  const [filter, setFilter] = createSignal<SubmissionFilter>('all');
  const [search, setSearch] = createSignal('');
  const [query, setQuery] = createSignal('');
  const navigation = pages();
  let debounce: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(debounce));
  const { data: page, loading, failed } = createRequest(() => ({ filter: filter(), query: query(), cursor: navigation.cursor(), revision: props.revision }),
    key => listSubmissionGroups(key.filter, key.query, key.cursor));
  return <div class="operator-queue-list">
    <label class="operator-queue-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
      <input type="search" aria-label="Search submissions" placeholder="Search submissions…" maxlength="256" value={search()} disabled={props.locked}
        onInput={event => {
          const next = event.currentTarget.value;
          setSearch(next); clearTimeout(debounce);
          debounce = setTimeout(() => { navigation.reset(); setQuery(next.trim()); }, 250);
        }} />
    </label>
    <div role="group" aria-label="Filter submissions" class="operator-queue-filters">
      <For each={Object.keys(filters) as SubmissionFilter[]}>{key => <button type="button" disabled={props.locked}
        aria-pressed={key === filter() ? 'true' : 'false'} onClick={() => { navigation.reset(); setFilter(key); }}>
        {filters[key]}{page() ? ` (${page()!.totals[key]})` : ''}
      </button>}</For>
    </div>
    <Show when={!loading()} fallback={<p class="operator-activity-state" role="status">Loading submissions…</p>}>
      <Show when={!failed()} fallback={<p class="operator-activity-state" role="alert">Submissions unavailable. Refresh to try again.</p>}>
        <Show when={!page()?.items.length}><p class="operator-activity-state" role="status">No submissions on this page.</p></Show>
        <For each={page()?.items}>{item => <QueueCard group={item} selectedId={props.selectedId} locked={props.locked} select={props.select} />}</For>
        <Show when={!props.locked}><OperatorActivityPages label="Submission pages" hasNewer={navigation.newer()} hasNext={!!page()?.cursor}
          onNewer={navigation.back} onNext={() => navigation.next(page()?.cursor)} /></Show>
      </Show>
    </Show>
  </div>;
};
export default OperatorSubmissionQueue;
