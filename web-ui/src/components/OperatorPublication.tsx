import { For, Show, createEffect, createSignal, createUniqueId, type Component } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { mdiCheck, mdiClose, mdiMagnify, mdiViewGridOutline } from '@mdi/js';
import { setCatalogPublication, type ManagementChoices, type ManagementDetail, type OperatorPermissions } from '../api/operator-management';
import Icon from './Icon';

type Audience = OperatorPermissions['use'];
type Group = Audience['groups'][number];
const sameGroup = (a: Group, b: Group) => a.issuer === b.issuer && a.id === b.id;
const empty = (): Audience => ({ mode: 'nobody', users: [], groups: [] });

type PublicationRelease = Pick<ManagementDetail['releases'][number], 'id' | 'name' | 'tagName' | 'bundleDigest' | 'manifestDigest'>
  & ({ version: string; githubReleaseId?: never } | Pick<ManagementDetail['releases'][number], 'version' | 'githubReleaseId'>);
type PublicationDetail = { operator: Pick<ManagementDetail['operator'], 'id' | 'revision' | 'name' | 'repositoryUrl'>;
  catalog: ManagementDetail['catalog']; releases: PublicationRelease[] };
const OperatorPublication: Component<{
  detail: PublicationDetail; choices?: ManagementChoices; locked: boolean; children?: JSX.Element;
  perform: (action: () => Promise<unknown>, message: string, section: string) => Promise<void>;
}> = props => {
  const id = createUniqueId();
  const [selected, setSelected] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal<Audience>(empty());
  const [query, setQuery] = createSignal('');
  const versions = () => props.detail.releases;
  const release = () => versions().find(item => item.id === selected()) ?? versions()[0];
  const publication = () => props.detail.catalog?.publications.find(item => item.releaseId === release()?.id);
  const published = () => !!publication() && publication()?.audience.mode !== 'nobody';
  const groups = () => props.choices?.allowGroups !== false;
  const valid = () => !!props.choices && (draft().mode === 'everyone' || draft().mode === 'selected'
    && !!(draft().users.length || (groups() && draft().groups.length)));
  const matches = (label: string) => label.toLowerCase().includes(query().trim().toLowerCase());
  const users = () => props.choices?.users.filter(matches) ?? [];
  const teams = () => groups() ? props.choices?.groups.filter(group => matches(group.id)) ?? [] : [];
  const hasGroup = (group: Group) => draft().groups.some(value => sameGroup(group, value));
  const toggleUser = (user: string) => setDraft(value => ({ ...value, users: value.users.includes(user)
    ? value.users.filter(entry => entry !== user) : [...value.users, user] }));
  const toggleGroup = (group: Group) => setDraft(value => ({ ...value, groups: hasGroup(group)
    ? value.groups.filter(entry => !sameGroup(group, entry)) : [...value.groups, group] }));
  createEffect(() => props.detail, () => { setEditing(false); setQuery(''); setDraft(empty()); });
  const save = (audience: Audience) => {
    const pin = release();
    const { operator, catalog } = props.detail;
    if (props.locked || !pin || !catalog || (audience.mode !== 'nobody' && !valid())) return;
    const previous = publication()?.revision ?? 0;
    const message = audience.mode === 'nobody' ? 'Catalog availability disabled. Shared workflows are unchanged.'
      : published() ? 'Audience updated. Existing versions are unchanged.' : 'Published to the Catalog. No one was enrolled.';
    void props.perform(async () => {
      const saved = await setCatalogPublication(operator.id, { revision: operator.revision, controlsRevision: catalog.controlsRevision,
        publicationRevision: previous, releaseId: pin.id, bundleDigest: pin.bundleDigest, manifestDigest: pin.manifestDigest, audience });
      if (saved.revision !== previous + 1) throw new Error('Unconfirmed publication');
    }, message, 'publication');
  };
  return <section class="admin-panel operator-panel operator-publication" aria-label="Catalog availability">
    <div class="operator-section-heading"><h2>Catalog availability</h2>
      <Show when={versions().length > 1}><label class="admin-form-field">Approved version
        <select disabled={editing() || props.locked} value={release()?.id} onChange={event => setSelected(event.currentTarget.value)}>
          <For each={versions()}>{item => <option value={item.id}>{item.tagName ?? item.version} · {item.bundleDigest.slice(0, 8)}</option>}</For>
        </select></label></Show>
    </div>
    <Show when={release()} fallback={<p class="admin-help-text">Enable an approved version before making it available in the Catalog.</p>}>
      {pin => <>
        <div class="operator-publication-version">
          <Icon path={mdiViewGridOutline} size={20} aria-hidden="true" />
          <div><strong>{pin().name ?? props.detail.operator.name ?? props.detail.operator.repositoryUrl}</strong>
            <small>{pin().tagName ?? pin().version ?? `Release #${pin().githubReleaseId}`} · <span title={pin().bundleDigest}>
              {pin().bundleDigest.slice(0, 8)}…{pin().bundleDigest.slice(-8)}</span></small></div>
          <span>{published() ? 'Published' : 'Approved'}</span>
        </div>
        <Show when={editing()} fallback={<>
          <p class="admin-help-text">{!published() ? 'Not published. Only this version will be shared.'
            : publication()?.audience.mode === 'everyone' ? 'Everyone with Operator access can activate this version.'
              : 'Only selected people with Operator access can activate this version.'}</p>
          <div class="operator-actions">
            <Show when={published()}><button type="button" class="admin-secondary-button" disabled={props.locked}
              onClick={() => save(empty())}>Disable availability</button></Show>
            <button type="button" class="admin-secondary-button" disabled={props.locked || !props.choices}
              onClick={() => { setDraft(publication()?.audience ?? empty()); setQuery(''); setEditing(true); }}>
              {published() ? 'Edit audience' : 'Choose audience'}</button>
          </div>
        </>}>
          <form onSubmit={event => { event.preventDefault(); save(draft()); }}>
            <fieldset disabled={props.locked}><legend>Who can activate this version?</legend>
              <label class="admin-toggle-field"><input type="radio" name={id} checked={draft().mode === 'everyone'}
                onChange={() => setDraft({ ...empty(), mode: 'everyone' })} />Everyone with Operator access</label>
              <label class="admin-toggle-field"><input type="radio" name={id} checked={draft().mode === 'selected'}
                onChange={() => setDraft({ ...empty(), mode: 'selected' })} />{groups() ? 'Selected users or groups' : 'Selected users'}</label>
              <Show when={draft().mode === 'selected'}>
                <label class="admin-form-field operator-publication-search"><Icon path={mdiMagnify} size={18} aria-hidden="true" />
                  <input type="search" aria-label="Find an identity" placeholder={groups() ? 'Find a user or Enterprise group…' : 'Find a user…'}
                    value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
                <div class="operator-publication-chips">
                  <For each={draft().users}>{user => <button type="button" aria-label={`Remove ${user}`} onClick={() => toggleUser(user)}>
                    {user}<Icon path={mdiClose} size={16} aria-hidden="true" /></button>}</For>
                  <For each={draft().groups}>{group => <button type="button" title={group.issuer} aria-label={`Remove group ${group.id}`}
                    onClick={() => toggleGroup(group)}>{group.id}<Icon path={mdiClose} size={16} aria-hidden="true" /></button>}</For>
                </div>
                <div class="admin-checkbox-list">
                  <For each={users()}>{user => <label class="admin-toggle-field"><input type="checkbox" checked={draft().users.includes(user)}
                    onChange={() => toggleUser(user)} />{user}</label>}</For>
                  <For each={teams()}>{group => <label class="admin-toggle-field" title={group.issuer}><input type="checkbox" checked={hasGroup(group)}
                    onChange={() => toggleGroup(group)} />{group.id} · Enterprise group</label>}</For>
                  <Show when={!users().length && !teams().length}><p>No matching identities.</p></Show>
                </div>
              </Show>
            </fieldset>
            <p class="admin-help-text">{published() ? 'People removed from this audience can no longer start new runs of this version.'
              : 'Publishing makes this version available only to this audience. No one is enrolled automatically.'}</p>
            <div class="operator-actions">
              <button type="button" class="admin-secondary-button" disabled={props.locked} onClick={() => setEditing(false)}>Cancel</button>
              <button type="submit" class="admin-primary-button" disabled={props.locked || !valid()}>
                <Icon path={mdiCheck} size={16} aria-hidden="true" />{published() ? 'Save audience' : 'Publish to Catalog'}</button>
            </div>
          </form>
        </Show>
      </>}
    </Show>
    {props.children}
  </section>;
};
export default OperatorPublication;
