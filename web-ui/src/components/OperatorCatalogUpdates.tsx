import { For, Show, createSignal, onCleanup, type Component } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { mdiCheck, mdiRefresh, mdiUpdate } from '@mdi/js';
import { approveCatalogUpdate, assessCatalogUpdate, checkCatalogUpdate, type CatalogAssessment, type CatalogDetail, type CatalogUpdateCandidate, type CatalogUpdatePin,
  type ManagementDetail, type ManagementSummary } from '../api/operator-management';
import { ApiError } from '../api/fetch-helper';
import { denied, failure } from '../lib/operator-presentation';
import Icon from './Icon';
import { catalogStatus } from './OperatorPublication';

type SubmittedDetail = Exclude<CatalogDetail, ManagementDetail>;
type Target = SubmittedDetail['operator'] & { updatePin: NonNullable<SubmittedDetail['operator']['updatePin']> };
type Check = { pin: CatalogUpdatePin; checked: string } & (
  { status: 'current' } | { status: 'available'; candidate: CatalogUpdateCandidate } | { status: 'failed'; message: string; stale: boolean }
);
const eligible = (item: ManagementSummary): item is Target => 'catalogOnly' in item && item.source === 'github-release'
  && !!item.repositoryUrl && !!item.updatePin;
const pinFor = (item: Target): CatalogUpdatePin => ({ revision: item.revision, releaseId: item.updatePin.releaseId,
  controlsRevision: item.updatePin.controlsRevision });
export function catalogUpdateFailure(error: unknown, approving = false) {
  if (denied(error)) return failure(error);
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'OPERATOR_GITHUB_READ_REQUIRED': return 'Connect GitHub with read access to Contents and Actions, then check again.';
      case 'OPERATOR_GITHUB_IMPORT_FAILED': return failure(error, true);
      case 'OPERATOR_CATALOG_REVIEW_EXISTS': return 'This build already has a review. Open Submissions to inspect it.';
      case 'OPERATOR_CATALOG_UPDATE_BLOCKED': return 'Check the Operator identity and curated capability limits.';
      case 'CONFLICT': return 'The Catalog or release changed. Refresh before checking again.';
    }
  }
  return approving ? failure(error, true) : 'Could not verify the latest release. Check your connection and try again.';
}

/** Results live only on this Catalog page. A late check cannot update a different view or authorize a different pin. */
export function createCatalogUpdates() {
  const [results, setResults] = createSignal<Record<string, Check>>({});
  const [checking, setChecking] = createSignal('');
  let request: AbortController | undefined;
  function stop() {
    request?.abort();
    request = undefined;
    setChecking('');
  }
  onCleanup(() => request?.abort());
  function forget(id: string) {
    setResults(previous => {
      const { [id]: _superseded, ...others } = previous;
      return others;
    });
  }
  function reset(operatorId?: string) {
    stop();
    if (operatorId) forget(operatorId);
    else setResults({});
  }
  function result(item: ManagementSummary) {
    const value = results()[item.id];
    return value && eligible(item) && value.pin.revision === item.revision && value.pin.releaseId === item.updatePin.releaseId
      && value.pin.controlsRevision === item.updatePin.controlsRevision ? value : undefined;
  }
  async function check(items: Target[]) {
    if (request) return;
    const controller = new AbortController();
    request = controller;
    // One acquisition at a time; each can verify a multi-megabyte artifact against the administrator's grant.
    for (const item of items) {
      setChecking(item.id);
      forget(item.id);
      const pin = pinFor(item);
      let outcome: Check;
      try {
        const { candidate } = await checkCatalogUpdate(item.id, pin, controller.signal);
        if (candidate && (candidate.repositoryUrl !== item.repositoryUrl || candidate.id === pin.releaseId
          || !(Date.parse(candidate.publishedAt) > Date.parse(item.updatePin.publishedAt)))) throw new Error('Unconfirmed release');
        const checked = new Date().toLocaleTimeString();
        outcome = candidate ? { pin, checked, status: 'available', candidate } : { pin, checked, status: 'current' };
      } catch (error) {
        outcome = { pin, checked: new Date().toLocaleTimeString(), status: 'failed', message: catalogUpdateFailure(error),
          stale: error instanceof ApiError && error.code === 'CONFLICT' };
      }
      if (controller.signal.aborted) return;
      setResults(previous => ({ ...previous, [item.id]: outcome }));
    }
    stop();
  }
  return { check, result, checking, reset, stop };
}
type Updates = ReturnType<typeof createCatalogUpdates>;

const CheckButton: Component<{ disabled: boolean; onCheck: () => void }> = props =>
  <button type="button" class="admin-secondary-button" disabled={props.disabled} onClick={props.onCheck}>
    <Icon path={mdiRefresh} size={18} aria-hidden="true" />Check for updates</button>;

export const CatalogUpdateChecks: Component<{ items: ManagementSummary[]; updates: Updates; locked: boolean; refresh: () => void }> = props => {
  const targets = () => props.items.filter(eligible);
  const checks = () => targets().map(props.updates.result);
  const stale = () => checks().some(value => value?.status === 'failed' && value.stale);
  const summary = () => {
    const items = targets();
    if (props.updates.checking()) return `Checking ${items.findIndex(item => item.id === props.updates.checking()) + 1} of ${items.length}…`;
    const results = checks();
    const available = results.filter(value => value?.status === 'available').length;
    const current = results.filter(value => value?.status === 'current').length;
    const failed = results.filter(value => value?.status === 'failed').length;
    const unchecked = items.length - available - current - failed;
    if (unchecked === items.length) return `Check ${items.length} approved submission${items.length === 1 ? '' : 's'} on this page using your GitHub connection.`;
    return [available && `${available} update${available === 1 ? '' : 's'}`, current && `${current} up to date`,
      failed && `${failed} failed`, unchecked && `${unchecked} unchecked`].filter(Boolean).join(' · ') + ' on this page';
  };
  return <Show when={targets().length}><div class="operator-update-toolbar">
    <div><strong>GitHub updates</strong>
      <p class="admin-help-text" role="status">{summary()}</p>
    </div>
    <CheckButton disabled={props.locked || !!props.updates.checking()} onCheck={() => void props.updates.check(targets())} />
    <Show when={props.updates.checking()}><button type="button" class="admin-secondary-button" onClick={props.updates.stop}>Stop checking</button></Show>
    <Show when={stale() && !props.updates.checking()}><button type="button" class="admin-secondary-button" disabled={props.locked} onClick={props.refresh}>Refresh catalog</button></Show>
  </div></Show>;
};

export const CatalogUpdateStatus: Component<{ operator: ManagementSummary; updates: Updates }> = props => {
  const value = () => props.updates.result(props.operator);
  return <Show when={eligible(props.operator)}>
    <div class="operator-update-status" role="status">
      <Show when={props.updates.checking() !== props.operator.id} fallback="Checking GitHub…">
        <Show when={value()}>{result => {
          const text = () => {
            const current = result();
            if (current.status === 'failed') return current.message;
            return current.status === 'available' ? `Update available · ${current.candidate.version}` : 'Up to date';
          };
          return <><span data-state={result().status}>{text()}</span>
            <Show when={result().status !== 'failed'}><small>Checked {result().checked}</small></Show></>;
        }}</Show>
      </Show>
    </div>
  </Show>;
};

const date = (value: string) => new Date(value).toLocaleString(undefined, { timeZone: 'UTC', timeZoneName: 'short' });
const short = (digest: string) => `${digest.slice(0, 8)}…${digest.slice(-8)}`;

const indicator = {
  'dynamic-code': 'Dynamic code or module loading', 'encoded-data': 'Encoded data handling',
  'hidden-text': 'Hidden text direction controls', network: 'Network calls or URL references',
};
const recommendation = {
  hold: 'Hold approval. Inspect the flagged code or write access first.',
  review: 'Review the changes before approval. Confirm that each added permission and destination is necessary.',
  'low-risk': 'Lower apparent risk. No added access or flagged patterns. Review the source before approval.',
};
const SafetyReview: Component<{ report: CatalogAssessment }> = props => {
  const report = () => props.report;
  return <section class="operator-update-safety" aria-label="Codeflare safety review">
    <h4>Codeflare safety review</h4>
    <p role="status" data-recommendation={report().recommendation}>{recommendation[report().recommendation]}</p>
    <dl class="operator-submission-facts">
      <dt>New permissions</dt><dd>{report().addedPermissions.join(' · ') || 'None'}</dd>
      <dt>New capabilities</dt><dd>{report().addedCapabilities.join(' · ') || 'None'}</dd>
      <dt>New destinations</dt><dd>{report().addedDestinations.join(', ') || 'None'}</dd>
      <dt>New setup fields</dt><dd>{report().addedSetup.join(', ') || 'None'}</dd>
      <dt>Source indicators</dt><dd>{report().signals.map(key => indicator[key]).join(' · ') || 'None detected'}</dd>
      <dt>Source commit</dt><dd><code>{report().sourceCommit}</code></dd>
      <dt>Verified build</dt><dd><code>{report().bundleDigest}</code></dd>
    </dl>
    <p class="admin-help-text">Codeflare verified the release workflow and package digests and checked {report().modulesChecked} JavaScript modules for common patterns. It did not run the code or compare the full repository. Static checks can miss harmful behavior.</p>
  </section>;
};

const CatalogUpdatePreview: Component<{
  current: SubmittedDetail['releases'][number]; operator: Target; review: Extract<Check, { status: 'available' }>;
  locked: boolean; approve: () => void;
}> = props => {
  const candidate = () => props.review.candidate;
  const [report, setReport] = createSignal<CatalogAssessment>();
  const [checking, setChecking] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const assess = async () => {
    if (checking() || props.locked || failed()) return;
    setChecking(true); setReport(undefined);
    try {
      const value = await assessCatalogUpdate(props.operator.id, props.review.pin, candidate(), controller.signal);
      if (!controller.signal.aborted) setReport(value);
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { setChecking(false); }
  };
  return <div class="operator-update-preview">
    <div class="operator-update-versions">
      <div><small>Latest approval</small><strong>{props.current.version}</strong>
        <small>{catalogStatus(props.operator.publication)}</small>
        <small>Released {date(props.operator.updatePin.publishedAt)}</small><code>{short(props.current.bundleDigest)}</code></div>
      <div><small>GitHub release</small><strong>{candidate().version}</strong>
        <small>Not approved</small>
        <small>Released {date(candidate().publishedAt)}</small><code>{short(candidate().bundleDigest)}</code></div>
    </div>
    <div><h4>What changed</h4>
      <ul><For each={candidate().changes}>{change => <li>{change}</li>}</For></ul>
    </div>
    <div><strong>{candidate().name}</strong><p>{candidate().description}</p></div>
    <dl class="operator-submission-facts">
      <dt>Repository</dt><dd>{candidate().repositoryUrl}</dd>
      <dt>Capabilities</dt><dd>{candidate().capabilities.join(', ') || 'None'}</dd>
      <dt>Permissions</dt><dd>{candidate().permissions.join(' · ') || 'None'}</dd>
      <dt>Destinations</dt><dd>{candidate().destinations.join(', ') || 'None'}</dd>
      <dt>Setup</dt><dd>{candidate().setup.join(', ') || 'None'}</dd>
    </dl>
    <details><summary>Verified source and SHA-256 digests</summary>
      <dl class="operator-submission-facts">
        <dt>Application ID</dt><dd>{candidate().applicationId}</dd>
        <dt>Repository ID</dt><dd>{candidate().repositoryId}</dd>
        <dt>Release ID</dt><dd>{candidate().githubReleaseId}</dd>
        <dt>Workflow</dt><dd>{candidate().workflowRef} · #{candidate().workflowId}</dd>
        <dt>Build run</dt><dd>#{candidate().runId} · Attempt {candidate().runAttempt}</dd>
        <dt>Source commit</dt><dd><code>{candidate().sourceCommit}</code></dd>
        <dt>Compiler commit</dt><dd><code>{candidate().compilerCommit}</code></dd>
        <dt>Artifact</dt><dd><code>{candidate().artifactDigest}</code></dd>
        <dt>Build</dt><dd><code>{candidate().bundleDigest}</code></dd>
        <dt>Manifest</dt><dd><code>{candidate().manifestDigest}</code></dd>
      </dl>
    </details>
    <Show when={report()}>{result => <SafetyReview report={result()} />}</Show>
    <Show when={failed()} fallback={<div class="operator-actions">
      <button type="button" class="admin-secondary-button" disabled={props.locked || checking()} onClick={() => void assess()}>
        {report() ? 'Review again' : 'Review safety with Codeflare'}</button>
      <Show when={checking()}><p role="status">Reviewing safety…</p></Show>
    </div>}>
      <p role="alert">Codeflare could not verify this build. Check for updates again before approving.</p>
    </Show>
    <p class="admin-help-text">Approval does not publish this release or change installations. Choose its audience separately below.</p>
    <button type="button" class="admin-primary-button" disabled={props.locked || checking() || failed()} onClick={props.approve}>
      <Icon path={mdiCheck} size={18} aria-hidden="true" />Approve {candidate().version}</button>
  </div>;
};

const OperatorCatalogUpdates: Component<{
  detail: SubmittedDetail; updates: Updates; locked: boolean; children?: JSX.Element; refresh: () => void;
  perform: (action: () => Promise<unknown>, message: string, section: string) => Promise<void>;
}> = props => {
  const target = () => {
    const item = props.detail.operator;
    return eligible(item) && item.updatePin.controlsRevision === props.detail.catalog.controlsRevision
      && item.updatePin.releaseId === props.detail.releases[0]?.id ? item : undefined;
  };
  const result = () => props.updates.result(props.detail.operator);
  const review = () => {
    const current = result();
    return current?.status === 'available' && !props.updates.checking() ? current : undefined;
  };
  const stale = () => { const current = result(); return current?.status === 'failed' && current.stale; };
  const approve = () => {
    const operator = target(), confirmed = review();
    if (props.locked || !operator || !confirmed) return;
    const { candidate, pin } = confirmed;
    void props.perform(() => approveCatalogUpdate(operator.id, pin, candidate),
      `${candidate.version} approved. No audience was added.`, 'catalog-update');
  };
  return <Show when={target()}>{operator => <section class="operator-update-detail" aria-label="GitHub updates">
    <div class="operator-update-toolbar">
      <div><h3><Icon path={mdiUpdate} size={18} aria-hidden="true" />GitHub updates</h3>
        <Show when={!result() && !props.updates.checking()}><p class="admin-help-text">Compare against {operator().version} using your GitHub connection.</p></Show>
        <CatalogUpdateStatus operator={operator()} updates={props.updates} />
      </div>
      <Show when={!stale()} fallback={<button type="button" class="admin-secondary-button" disabled={props.locked} onClick={props.refresh}>Refresh catalog</button>}>
        <CheckButton disabled={props.locked || !!props.updates.checking()} onCheck={() => void props.updates.check([operator()])} />
      </Show>
    </div>
    <Show when={review()} keyed>{value => <CatalogUpdatePreview operator={operator()} current={props.detail.releases[0]}
      review={value} locked={props.locked} approve={approve} />}</Show>
    {props.children}
  </section>}</Show>;
};
export default OperatorCatalogUpdates;
