import { For, Show, createEffect, createSignal, createUniqueId, type Component } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { mdiCheck, mdiViewGridOutline } from '@mdi/js';
import { setCatalogPublication, type CatalogDetail, type ManagementChoices, type ManagementDetail, type ManagementGrant,
  type ManagementRelease, type OperatorPermissions, type SubmissionReview } from '../api/operator-management';
import Icon from './Icon';

type Audience = OperatorPermissions['use'];
export type AudiencePicker = Component<{ title: string; value: ManagementGrant; choices?: ManagementChoices; onChange: (grant: ManagementGrant) => void }>;
const empty = (): Audience => ({ mode: 'nobody', users: [], groups: [] });

type ApprovedRelease = Exclude<CatalogDetail, ManagementDetail>['releases'][number];
type PublicationRelease = ManagementRelease | ApprovedRelease | SubmissionReview;
type PublicationDetail = { operator: Pick<ManagementDetail['operator'], 'id' | 'revision' | 'name' | 'catalogRemoved'> & { repositoryUrl?: string | null };
  catalog: ManagementDetail['catalog']; releases: PublicationRelease[] };
const versionLabel = (item: PublicationRelease) => 'githubReleaseId' in item
  ? item.tagName ?? item.version ?? `Release #${item.githubReleaseId}` : item.version;
export function catalogStatus(publication: SubmissionReview['publication']) {
  const audience = publication?.audience;
  if (!audience) return 'Not published';
  if (audience.mode === 'nobody') return 'Withdrawn';
  return audience.mode === 'everyone' ? 'Published · Everyone with Operator access'
    : `Published · ${audience.users.length + audience.groups.length} selected`;
}
function audienceLabel(audience?: Audience) {
  if (!audience || audience.mode === 'nobody') return 'No audience. Publishing applies only to this version.';
  if (audience.mode === 'everyone') return 'Everyone with Operator access';
  return `Selected audience: ${[...audience.users, ...audience.groups.map(group => `${group.id} (${group.issuer})`)].join(', ')}`;
}

export const SubmittedPackageFacts: Component<{ item: Omit<ApprovedRelease, 'approved'>; changes?: string[] }> = props => <>
  <p>{props.item.description}</p>
  <dl class="operator-submission-facts">
    <dt>Origin</dt><dd>{props.item.repositoryUrl ?? 'Local build · Publisher not verified'}</dd>
    <dt>Capabilities</dt><dd>{props.item.capabilities.join(', ') || 'None'}</dd>
    <dt>Permissions</dt><dd>{props.item.permissions.join(' · ') || 'None'}</dd>
    <dt>Destinations</dt><dd>{props.item.destinations.join(', ') || 'None'}</dd>
    <dt>Setup</dt><dd>{props.item.setup.length ? `${props.item.setup.join(', ')} required` : 'None'}</dd>
    <Show when={props.changes}>{changes => <><dt>Changes</dt><dd>{changes().join(' · ') || 'No changes'}</dd></>}</Show>
  </dl>
  <details><summary>SHA-256 digests</summary><p>Build: <code>{props.item.bundleDigest}</code></p><p>Manifest: <code>{props.item.manifestDigest}</code></p></details>
</>;
const OperatorPublication: Component<{
  detail: PublicationDetail; Picker: AudiencePicker; choices?: ManagementChoices; locked: boolean; inSubmission?: boolean; children?: JSX.Element;
  perform: (action: () => Promise<unknown>, message: string, section: string) => Promise<void>;
}> = props => {
  const id = createUniqueId();
  const [selected, setSelected] = createSignal('');
  const [editing, setEditing] = createSignal(false);
  const [withdrawing, setWithdrawing] = createSignal(false);
  let withdrawTrigger: HTMLButtonElement | undefined;
  let keep: HTMLButtonElement | undefined;
  const [draft, setDraft] = createSignal<Audience>(empty());
  let editor: HTMLFormElement | undefined;
  let trigger: HTMLButtonElement | undefined;
  const versions = () => props.detail.releases;
  const release = () => versions().find(item => item.id === selected()) ?? versions()[0];
  const facts = () => {
    const item = release();
    return item && 'source' in item && 'approved' in item ? item : undefined;
  };
  const publication = () => props.detail.catalog?.publications.find(item => item.releaseId === release()?.id);
  const published = () => !!publication() && publication()?.audience.mode !== 'nobody';
  const availability = () => published() ? 'Published' : publication() ? 'Withdrawn' : 'Not published';
  const groups = () => props.choices?.allowGroups !== false;
  const eligible = () => release()?.valid !== false;
  const valid = () => eligible() && !!props.choices && (draft().mode === 'everyone' || draft().mode === 'selected'
    && !!(draft().users.length || (groups() && draft().groups.length)));
  createEffect(() => props.detail, () => { setEditing(false); setWithdrawing(false); setDraft(empty()); });
  // A new Catalog approval must not leave the editor targeting an earlier audience.
  createEffect(() => versions()[0]?.id, () => { setSelected(''); });
  const edit = () => {
    setDraft(publication()?.audience ?? empty()); setEditing(true);
    queueMicrotask(() => (editor?.querySelector<HTMLInputElement>('input[type="radio"]:checked')
      ?? editor?.querySelector<HTMLInputElement>('input[type="radio"]'))?.focus());
  };
  const cancel = () => { setEditing(false); queueMicrotask(() => trigger?.focus()); };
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
  return <section class={props.inSubmission ? 'operator-publication' : 'admin-panel operator-panel operator-publication'} aria-label="Catalog availability">
    <div class="operator-section-heading">
      <Show when={props.inSubmission} fallback={<h2>Catalog availability</h2>}>
        <h4>Catalog availability</h4><span class="admin-status">{availability()}</span>
      </Show>
      <Show when={versions().length > 1}><label class="admin-form-field">Approved version
        <select disabled={editing() || withdrawing() || props.locked} value={release()?.id} onChange={event => setSelected(event.currentTarget.value)}>
          <For each={versions()}>{item => <option value={item.id}>{versionLabel(item)} · {item.bundleDigest.slice(0, 8)}</option>}</For>
        </select></label></Show>
    </div>
    <Show when={release()} fallback={<p class="admin-help-text" role="status">Enable an approved version before making it available in the Catalog.</p>}>
      {pin => <>
        <Show when={!props.inSubmission}>
          <div class="operator-publication-version">
            <Icon path={mdiViewGridOutline} size={20} aria-hidden="true" />
            <div><strong>{pin().name ?? props.detail.operator.name ?? props.detail.operator.repositoryUrl}</strong>
              <small>{versionLabel(pin())} · <span title={pin().bundleDigest}>
                {pin().bundleDigest.slice(0, 8)}…{pin().bundleDigest.slice(-8)}</span></small></div>
            <span>Approved · {availability()}</span>
          </div>
        </Show>
        <Show when={facts()}>{item => <SubmittedPackageFacts item={item()} />}</Show>
        <Show when={!props.detail.operator.catalogRemoved}>
        <Show when={!eligible()}><p role="alert" class="admin-help-text">This version is unavailable. Check package eligibility, capability limits and any required shared pin before publishing.</p></Show>
        <Show when={editing()} fallback={<>
          <p class="admin-help-text">{audienceLabel(publication()?.audience)}</p>
          <Show when={published()}><p class="admin-help-text">Activation also requires Operator access and current package eligibility.</p></Show>
          <Show when={published() && withdrawing()}>
            <fieldset class="operator-withdrawal">
              <legend>Withdraw {versionLabel(pin())}?</legend>
              <p id={`${id}-effects`}>Users lose activation and new runs for this version. Other versions keep their audiences. Review history stays intact.</p>
              <div class="operator-actions">
                <button type="button" class="admin-secondary-button" disabled={props.locked} ref={keep}
                  onClick={() => { setWithdrawing(false); queueMicrotask(() => withdrawTrigger?.focus()); }}>Cancel</button>
                <button type="button" class="admin-secondary-button operator-card-remove" disabled={props.locked} aria-describedby={`${id}-effects`}
                  onClick={() => save(empty())}>Withdraw {versionLabel(pin())}</button>
              </div>
            </fieldset>
          </Show>
          <div class="operator-actions">
            <Show when={published()}><button type="button" ref={withdrawTrigger} data-tour="operator-withdraw" class="admin-secondary-button" disabled={props.locked || withdrawing()}
              onClick={() => { setWithdrawing(true); queueMicrotask(() => keep?.focus()); }}>Disable availability</button></Show>
            <button ref={trigger} data-tour="operator-publish-audience" type="button" class="admin-secondary-button" disabled={props.locked || withdrawing() || !props.choices || !eligible()}
              onClick={edit}>
              {published() ? 'Edit audience' : 'Choose audience'}</button>
          </div>
        </>}>
          <form ref={editor} onSubmit={event => { event.preventDefault(); save(draft()); }}>
            <fieldset disabled={props.locked}><legend>Who can activate {versionLabel(pin())}?</legend>
              <label class="admin-toggle-field"><input type="radio" name={id} checked={draft().mode === 'everyone'}
                onChange={() => setDraft({ ...empty(), mode: 'everyone' })} />Everyone with Operator access</label>
              <label class="admin-toggle-field"><input type="radio" name={id} checked={draft().mode === 'selected'}
                onChange={() => setDraft({ ...empty(), mode: 'selected' })} />{groups() ? 'Selected users or groups' : 'Selected users'}</label>
              <Show when={draft().mode === 'selected'}>
                <props.Picker title="Catalog audience" value={draft()} choices={props.choices}
                  onChange={grant => setDraft({ ...grant, mode: 'selected' })} />
              </Show>
            </fieldset>
            <p class="admin-help-text">{published() ? 'People removed from this audience can no longer start new runs of this version.'
              : 'Publishing makes this version available only to this audience. No one is enrolled automatically.'}</p>
            <div class="operator-actions">
              <button type="button" class="admin-secondary-button" disabled={props.locked} onClick={cancel}>Cancel</button>
              <button type="submit" class="admin-primary-button" disabled={props.locked || !valid()}>
                <Icon path={mdiCheck} size={16} aria-hidden="true" />{published() ? 'Save audience' : 'Publish to Catalog'}</button>
            </div>
          </form>
        </Show>
        </Show>
      </>}
    </Show>
    {props.children}
  </section>;
};
export default OperatorPublication;
