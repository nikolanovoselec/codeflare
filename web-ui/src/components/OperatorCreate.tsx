import { Show, createSignal, createUniqueId, onCleanup, onSettled, type Component } from 'solid-js';
import { mdiAutoFix, mdiChevronLeft, mdiLockOutline, mdiMessageTextOutline, mdiSendOutline } from '@mdi/js';
import { sessionStore } from '../stores/session';
import { terminalWorkspaceStore } from '../stores/terminal-workspace';
import { cancelOperatorRequest, createPrivateOperator, creationSession } from '../api/operator-creation';
import { operatorScope } from '../lib/operator-creation';
import type { SessionWithStatus } from '../types';
import Icon from './Icon';

export function activeChat() {
  if (sessionStore.statusUnavailable) return;
  const workspace = terminalWorkspaceStore;
  const pane = workspace.getVisiblePanes().find(item => item.id === workspace.getFocusedPaneId());
  const active = workspace.mode === 'multiview' ? pane?.sessionId : sessionStore.getActiveSession()?.id;
  const session = sessionStore.sessions.find(item => item.id === active);
  if (!session || !creationSession(session) || pane && pane.sessionId !== active) return;
  if ((session.effectivePiSurface ?? session.piSurface) !== 'chat' && pane && pane.terminalId !== '1') return;
  return session;
}
const key = (item?: SessionWithStatus) => item && `${item.id}:${item.generation}:${item.effectivePiSurface ?? item.piSurface ?? 'terminal'}`;
const OperatorCreate: Component<{ local: boolean; github: boolean; pending: (busy: boolean) => void; close: (message?: string) => void }> = props => {
  const id = createUniqueId();
  const [text, setText] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const [sent, setSent] = createSignal<{ sessionId: string; generation: number; id: string; label: string }>();
  const scope = () => operatorScope(text());
  const sourceAllowed = () => scope()?.githubSource ? props.github : props.local;
  let input: HTMLTextAreaElement | undefined;
  let sending: AbortController | undefined;
  onSettled(() => { input?.focus(); });
  onCleanup(() => sending?.abort());
  const lock = (value: boolean) => { setBusy(value); props.pending(value); };
  const send = async () => {
    const session = activeChat();
    if (!session || !scope() || !sourceAllowed() || sending || busy() || sent() || problem()) return;
    const original = key(session), label = session.name;
    const controller = new AbortController();
    sending = controller;
    const current = () => key(activeChat()) === original && sourceAllowed();
    lock(true);
    try {
      const result = await createPrivateOperator(session, text(), current, controller.signal);
      if (!current() || controller.signal.aborted) throw Error('Changed');
      setSent({ ...result, label });
    } catch (error) {
      const reason = controller.signal.aborted ? 'Cancellation requested.' : !current() || error instanceof Error && error.message === 'Session changed'
        ? 'The active chat changed.' : 'The chat may be busy or unavailable.';
      setProblem(`Delivery not confirmed. ${reason} Check ${label}, My Operators and Runs before making another request.`);
    } finally { sending = undefined; lock(false); }
  };
  const cancel = async () => {
    const request = sent();
    if (!request || busy()) return;
    lock(true);
    try {
      await cancelOperatorRequest(request.sessionId, request.generation, request.id);
      props.close('Request revoked. Check Runs for any actions already taken.');
    } catch { setProblem('Cancellation not confirmed. Check the original chat and Runs.'); }
    finally { lock(false); }
  };
  return <section class="operator-dropdown-body operator-submission operator-create" aria-label="Create with Codeflare">
    <button class="operator-back-action" type="button" disabled={busy()} onClick={() => props.close(sent() ? 'Check the original chat for the reply.' : undefined)}>
      <Icon path={mdiChevronLeft} size={16} aria-hidden="true" />My Operators</button>
    <h3><Icon path={mdiAutoFix} size={18} aria-hidden="true" /> Create with Codeflare</h3>
    <Show when={sent()} fallback={<>
      <div class="operator-entry-card">
      <Show when={activeChat()}>{chat => <div class="operator-entry-destination" role="group" aria-label="Active chat">
        <Icon path={mdiMessageTextOutline} size={20} aria-hidden="true" />
        <div><strong>Active chat</strong><small id={`${id}-chat`}>{(chat().effectivePiSurface ?? chat().piSurface) === 'chat' ? 'Vibe' : 'Code'} · {chat().name}</small></div>
      </div>}</Show>
      <label id={`${id}-request`} for={`${id}-input`}>What should it do?</label>
      <Show when={props.github}><small id={`${id}-source`}>{props.local ? 'For a GitHub release, end' : 'A GitHub release is required. End'} with “Operator source: owner/repo”.</small></Show>
      <textarea id={`${id}-input`} ref={input} rows="5" maxlength="4096" aria-label="Describe your Operator" aria-describedby={`${id}-request${props.github ? ` ${id}-source` : ''} ${id}-privacy`}
        placeholder="What should it do, and what can it access?" value={text()}
        disabled={busy()} onInput={event => setText(event.currentTarget.value)} />
      <small id={`${id}-privacy`}>Keep credentials out of your request.</small>
      </div>
      <Show when={!activeChat()}><p id={`${id}-chat`} role="status">Open a running Pi chat or focus its pane before sending.</p></Show>
      <Show when={text().trim() && !scope()}><p role="status">For a build only or a narrower request, ask directly in Pi. No installation has started.</p></Show>
      <Show when={scope()}>{value => <section class="operator-entry-card"><h4>Request scope</h4><small id={`${id}-scope`}>{value().githubSource ? `Source: ${value().githubSource} · ` : props.local ? 'Local build · ' : 'Add an Operator source · '}{value().through === 'test' ? 'Allows a test run' : `Through ${value().through}`}
        {value().inference ? ' · Inference if permitted' : ''}{value().repositories.length ? ` · GitHub read: ${value().repositories.join(', ')}` : ''}
        {value().writeRepositories.length ? ` · GitHub writes: ${value().writeRepositories.join(', ')}` : ''}
        {value().httpHosts.length ? ` · HTTPS: ${value().httpHosts.join(', ')}` : ''}{value().portalTools.length ? ` · Tools: ${value().portalTools.join(', ')}` : ''}</small></section>}</Show>
      <p class="operator-catalog-note"><Icon path={mdiLockOutline} size={16} aria-hidden="true" />Private to you. No recurring runs or Catalog submission.</p>
      <div class="operator-dropdown-actions">
        <Show when={busy()}><button type="button" onClick={() => sending?.abort()}>Cancel request</button></Show>
        <button type="button" class="operator-primary-action" aria-describedby={`${id}-chat${scope() ? ` ${id}-scope` : ''}`}
          disabled={busy() || !scope() || !sourceAllowed() || !activeChat() || !!problem()} onClick={() => void send()}>
          <Icon path={mdiSendOutline} size={16} aria-hidden="true" />{busy() ? 'Sending…' : 'Send to Codeflare'}</button></div>
    </>}>
      {request => <><p role="status">Saved in the {request().label} chat. Look there for the reply. This confirms delivery only.</p>
        <button type="button" disabled={busy()} onClick={() => void cancel()}>Cancel request</button></>}
    </Show>
    <Show when={problem()}><p role="alert">{problem()}</p>
      <Show when={!sent()}><button type="button" onClick={() => { setProblem(''); input?.focus(); }}>I checked. Prepare a new request</button></Show>
    </Show>
  </section>;
};
export default OperatorCreate;
