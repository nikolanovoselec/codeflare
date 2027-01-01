import { For, Show, createSignal, onSettled, type Component } from 'solid-js';
import { mdiAutoFix, mdiChevronLeft, mdiLockOutline, mdiSendOutline } from '@mdi/js';
import { sessionStore } from '../stores/session';
import { cancelOperatorRequest, createPrivateOperator, creationSession } from '../api/operator-creation';
import { operatorScope } from '../lib/operator-creation';
import type { SessionWithStatus } from '../types';
import Icon from './Icon';

const label = (item: SessionWithStatus) => `${item.name} · ${(item.effectivePiSurface ?? item.piSurface) === 'chat' ? 'Vibe' : 'Code'}`;
const OperatorCreate: Component<{ local: boolean; github: boolean; pending: (busy: boolean) => void; close: (message?: string) => void }> = props => {
  const [text, setText] = createSignal('');
  const [choice, setChoice] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const [sent, setSent] = createSignal<{ sessionId: string; generation: number; id: string; label: string }>();
  const sessions = () => sessionStore.statusUnavailable ? [] : sessionStore.sessions.filter(creationSession);
  const key = (item: SessionWithStatus) => `${item.id}:${item.generation}`;
  const selected = () => choice() ? sessions().find(item => key(item) === choice())
    : sessions().find(item => item.id === sessionStore.getActiveSession()?.id) ?? (sessions().length === 1 ? sessions()[0] : undefined);
  const scope = () => operatorScope(text());
  const sourceAllowed = () => scope()?.githubSource ? props.github : props.local;
  let input: HTMLTextAreaElement | undefined;
  onSettled(() => { input?.focus(); });
  const lock = (value: boolean) => { setBusy(value); props.pending(value); };
  const send = async () => {
    const session = selected();
    if (!session || !scope() || !sourceAllowed() || busy() || sent()) return;
    const original = key(session);
    setChoice(original); lock(true); setProblem('');
    try {
      const result = await createPrivateOperator(session, text(), () => !!selected() && key(selected()!) === original);
      setSent({ ...result, label: label(session) });
    } catch { setProblem('Delivery not confirmed. Check the selected Pi session and My Operators before sending another request.'); }
    finally { lock(false); }
  };
  const cancel = async () => {
    const request = sent();
    if (!request || busy()) return;
    lock(true);
    try {
      await cancelOperatorRequest(request.sessionId, request.generation, request.id);
      props.close('Request revoked. Check Runs for any actions already taken.');
    } catch { setProblem('Cancellation not confirmed. Check the original session and Runs.'); }
    finally { lock(false); }
  };
  return <section class="operator-dropdown-body operator-submission operator-create" aria-label="Create with Codeflare">
    <button class="operator-back-action" type="button" disabled={busy()} onClick={() => props.close(sent() ? 'Check the selected Pi session for the test outcome.' : undefined)}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>
    <h3><Icon path={mdiAutoFix} size={18} aria-hidden="true" /> Create with Codeflare</h3>
    <Show when={sent()} fallback={<>
      <p>Describe your private Operator. Codeflare will build, install, configure and test it.</p>
      <Show when={props.github}><small>{props.local ? 'For a GitHub release, end' : 'A GitHub release is required. End'} with “Operator source: owner/repo”.</small></Show>
      <textarea ref={input} rows="5" maxlength="4096" aria-label="Describe your Operator" placeholder="What should it do, and what can it access?" value={text()}
        disabled={busy()} onInput={event => { setText(event.currentTarget.value); setProblem(''); }} />
      <label>Use session<select disabled={busy() || !sessions().length} value={selected() ? key(selected()!) : ''} onChange={event => setChoice(event.currentTarget.value)}>
        <Show when={!selected()}><option value="">{sessions().length ? 'Choose a session' : 'Open a Pi session first'}</option></Show>
        <For each={sessions()}>{item => <option value={key(item)}>{label(item)}</option>}</For>
      </select></label>
      <Show when={text().trim() && !scope()}><p role="status">For a build only or a narrower request, ask directly in Pi. No installation has started.</p></Show>
      <Show when={scope()}>{value => <small>{value().githubSource ? `Source: ${value().githubSource} · ` : props.local ? 'Local build · ' : 'Add an Operator source · '}{value().through === 'test' ? 'Includes a test run' : `Through ${value().through}`}
        {value().inference ? ' · Inference if permitted' : ''}{value().repositories.length ? ` · GitHub read: ${value().repositories.join(', ')}` : ''}
        {value().writeRepositories.length ? ` · GitHub writes: ${value().writeRepositories.join(', ')}` : ''}
        {value().httpHosts.length ? ` · HTTPS: ${value().httpHosts.join(', ')}` : ''}{value().portalTools.length ? ` · Tools: ${value().portalTools.join(', ')}` : ''}</small>}</Show>
      <p class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />Private to you. No recurring runs or Catalog submission. Keep credentials out of your request.</p>
      <div class="operator-dropdown-actions"><small>{selected() && label(selected()!)}</small>
        <button type="button" class="operator-primary-action" disabled={busy() || !scope() || !sourceAllowed() || !selected() || !!problem()} onClick={() => void send()}>
          <Icon path={mdiSendOutline} size={16} aria-hidden="true" />{busy() ? 'Sending…' : 'Send to Codeflare'}</button></div>
    </>}>
      {request => <><p role="status">Sent to {request().label}. Follow the build there and check Runs for the test result.</p>
        <button type="button" disabled={busy()} onClick={() => void cancel()}>Cancel request</button></>}
    </Show>
    <Show when={problem()}><p role="alert">{problem()}</p></Show>
  </section>;
};
export default OperatorCreate;
