import { Show, createEffect, createSignal, createUniqueId, onCleanup, onSettled, type Component } from 'solid-js';
import { mdiChevronLeft, mdiChevronRight, mdiGithub, mdiLockOutline, mdiUpload } from '@mdi/js';
import { importPrivateGithub, installPrivatePackage } from '../api/operator-management';
import { capabilityTitle, failure } from '../lib/operator-presentation';
import Icon from './Icon';

interface Props {
  github: boolean; local: boolean;
  pending: (busy: boolean) => void;
  dirty?: (value: boolean) => void;
  close: (message?: string) => void;
}

const OperatorImport: Component<Props> = props => {
  const id = createUniqueId();
  const [source, setSource] = createSignal<'github' | 'local'>();
  const [files, setFiles] = createSignal<File[]>([]);
  const [name, setName] = createSignal('');
  const [repository, setRepository] = createSignal('');
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  let request: AbortController | undefined;
  let heading: HTMLHeadingElement | undefined;
  onSettled(() => { heading?.focus(); });
  createEffect(() => !!(name() || repository() || files().length), value => props.dirty?.(value));
  onCleanup(() => { request?.abort(); props.dirty?.(false); });
  const validFiles = () => files().length === 1 && files()[0].name.toLowerCase().endsWith('.zip')
    || files().map(file => file.name).sort().join(',') === 'operator-bundle.json,operator-manifest.json,operator-provenance.json';
  const valid = () => (!name() || !!name().trim() && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name()))
    && (source() === 'github' ? props.github && !!repository().trim() : source() === 'local' && props.local && validFiles());
  const cancel = () => {
    request?.abort();
    props.pending(false);
    props.close(request ? 'Import stopped. Check My Operators before retrying in case installation already finished.' : undefined);
  };
  const install = async () => {
    if (request || !valid()) return;
    const controller = new AbortController();
    request = controller;
    setBusy(true); props.pending(true); setError('');
    try {
      const installationName = name().trim() || undefined;
      const saved = source() === 'github' ? await importPrivateGithub(repository().trim(), controller.signal, installationName)
        : await installPrivatePackage(files(), controller.signal, installationName);
      if (installationName && saved.name !== installationName) throw new Error('Unconfirmed copy name');
      if (controller.signal.aborted) return;
      const requested = saved.requestedCapabilities.map(name => capabilityTitle[name] ?? name).join(', ') || 'None';
      const trust = saved.trust === 'github-release' ? 'Verified GitHub release' : 'Local build';
      props.pending(false);
      props.close(`${saved.name} · ${saved.version} · ${trust}, disabled. Requested actions: ${requested}.`);
    } catch (cause) {
      if (!controller.signal.aborted) {
        request = undefined;
        setError(failure(cause, true)); setBusy(false); props.pending(false);
      }
    }
  };
  return <section class="operator-dropdown-body operator-import" aria-label="Import a private Operator">
    <button class="operator-back-action" type="button" disabled={busy()} onClick={() => {
      if (!source()) { cancel(); return; }
      setSource(undefined); setFiles([]); setRepository(''); setName(''); setError(''); heading?.focus();
    }}><Icon path={mdiChevronLeft} size={16} aria-hidden="true" />{source() ? 'Import' : 'My Operators'}</button>
    <h3 ref={heading} tabindex="-1">{source() === 'github' ? 'Import from GitHub' : source() === 'local'
      ? 'Import build or ZIP' : 'Import a private Operator'}</h3>
    <Show when={source()} fallback={<>
      <p>Choose an existing Dispatcher package.</p>
      <Show when={props.github}><button class="operator-import-choice" type="button" aria-label="Import from GitHub" aria-describedby={`${id}-github`}
        onClick={() => { setSource('github'); heading?.focus(); }}>
        <Icon path={mdiGithub} size={22} aria-hidden="true" />
        <span><strong>Import from GitHub</strong><small id={`${id}-github`}>Verify an immutable release and its build workflow.</small></span>
        <Icon path={mdiChevronRight} size={18} aria-hidden="true" />
      </button></Show>
      <Show when={props.local}><button class="operator-import-choice" type="button" aria-label="Import build or ZIP" aria-describedby={`${id}-local`}
        onClick={() => { setSource('local'); heading?.focus(); }}>
        <Icon path={mdiUpload} size={22} aria-hidden="true" />
        <span><strong>Import build or ZIP</strong><small id={`${id}-local`}>Use compiled files from your device. The publisher will not be verified.</small></span>
        <Icon path={mdiChevronRight} size={18} aria-hidden="true" />
      </button></Show>
      <p class="operator-import-notice"><Icon path={mdiLockOutline} size={17} aria-hidden="true" />Imported copies start disabled. Review access before enabling yours.</p>
      <div class="operator-dropdown-actions"><small>No package selected</small><button type="button" onClick={cancel}>Cancel</button></div>
    </>}>
      <form class="operator-scheduling-fields" onSubmit={event => { event.preventDefault(); void install(); }}>
        <Show when={source() === 'github'} fallback={<>
          <p id={`${id}-source`}>Choose the three compiled Operator JSON files together, or a ZIP containing only those files. Source archives won’t work.</p>
          <input aria-label="Operator package" type="file" accept=".zip,.json" multiple disabled={busy()}
            aria-describedby={`${id}-source ${id}-trust`} aria-invalid={files().length && !validFiles() ? 'true' : 'false'}
            onChange={event => { setError(''); setFiles(Array.from(event.currentTarget.files ?? [])); }} />
          <Show when={files().length && !validFiles()}><small role="alert">Select one ZIP or the manifest, bundle and provenance files together.</small></Show>
          <small id={`${id}-trust`}>Codeflare checks the build but cannot verify the publisher.</small>
        </>}>
          <label>GitHub repository URL<input type="url" required maxlength="2048" placeholder="https://github.com/owner/repository"
            aria-describedby={`${id}-source ${id}-trust`} autocomplete="off" disabled={busy()} value={repository()}
            onInput={event => { setError(''); setRepository(event.currentTarget.value); }} /></label>
          <p id={`${id}-source`}>Codeflare uses your GitHub connection to verify the newest release. It needs read access to Contents and Actions, even for public packages.</p>
          <small id={`${id}-trust`}>This does not grant the Operator access to the repository.</small>
        </Show>
        <label>Copy name (optional)<input type="text" autocomplete="off" maxlength="256" placeholder="Use the package name"
          disabled={busy()} value={name()} onInput={event => { setError(''); setName(event.currentTarget.value); }} /></label>
        <p id={`${id}-install`} class="operator-import-notice"><Icon path={mdiLockOutline} size={17} aria-hidden="true" />Your private copy starts disabled. Nothing will run.</p>
        <Show when={error()}><p role="alert">{error()}</p></Show>
        <Show when={busy()}><p role="status">Verifying the package…</p></Show>
        <div class="operator-dropdown-actions"><button type="button" onClick={cancel}>Cancel</button>
          <button type="submit" class="operator-primary-action" aria-describedby={`${id}-install`} disabled={busy() || !valid()}>Install private copy</button></div>
      </form>
    </Show>
  </section>;
};
export default OperatorImport;
