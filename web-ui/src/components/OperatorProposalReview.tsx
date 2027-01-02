import { For, Show, createSignal } from 'solid-js';
import { render } from '@solidjs/web';
import '../styles/operator-dropdown.css';

interface Prompt {
  title: string; facts: string[]; confirm: string; credential?: 'github'; destructive?: boolean; audience?: boolean; files?: boolean;
}
interface Decision { githubPat?: string; audience?: 'everyone' | 'individual'; files?: File[] }
export type ReviewOperator = (prompt: Prompt) => Promise<Decision | null>;

// A real browser gesture is the approval boundary. No terminal output, synthetic click, form submit,
// questionnaire timeout or agent-provided boolean may confirm these actions.
export function reviewOperatorProposal(prompt: Prompt, original: string, signal: AbortSignal): Promise<Decision | null> {
  if (signal.aborted || document.hidden || document.querySelector('dialog.operator-proposal')) return Promise.resolve(null);
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'operator-dropdown operator-proposal';
    dialog.setAttribute('aria-label', prompt.title);
    dialog.setAttribute('aria-describedby', 'operator-request-text');
    document.body.append(dialog);
    let credential: HTMLInputElement | undefined, picker: HTMLInputElement | undefined;
    function finish(answer: Decision | null) {
      signal.removeEventListener('abort', dismiss);
      if (credential) credential.value = '';
      if (dialog.open) dialog.close();
      dispose();
      dialog.remove();
      resolve(answer);
    }
    function dismiss() { finish(null); }
    const dispose = render(() => {
      const [audience, setAudience] = createSignal<Decision['audience']>();
      function accept(event: MouseEvent) {
        if (!event.isTrusted || !dialog.open || !dialog.isConnected || signal.aborted || document.hidden || !document.hasFocus()) return;
        if (prompt.audience && !audience() || prompt.credential && !credential?.reportValidity() || prompt.files && !picker?.reportValidity()) return;
        finish({ ...(prompt.audience && { audience: audience() }), ...(credential && { githubPat: credential.value }),
          ...(picker && { files: Array.from(picker.files ?? []) }) });
      }
      return <>
        <header><h2>{prompt.title}</h2><small>Operator request · {location.host}</small></header>
        <div class="operator-dropdown-body">
          <section class="operator-entry-card"><strong>Your request</strong><p id="operator-request-text" dir="auto">{original}</p>
            <strong>Review details</strong><ul><For each={prompt.facts}>{fact => <li dir="auto">{fact}</li>}</For></ul>
          </section>
          <Show when={prompt.audience}>
            <fieldset><legend>Who should have access to these Operators in the Catalog?</legend>
              <div class="operator-review-option">
                <label><input type="radio" name="audience" aria-describedby="operator-audience-all" onChange={() => setAudience('everyone')} />Allow access to all users</label>
                <small id="operator-audience-all">Only people who already have Operator access will be eligible.</small>
              </div>
              <div class="operator-review-option">
                <label><input type="radio" name="audience" aria-describedby="operator-audience-individual" onChange={() => setAudience('individual')} />Configure individually in Operator Administration</label>
                <small id="operator-audience-individual">Keep current access unchanged. No new audience will be added.</small>
              </div>
            </fieldset>
          </Show>
          <Show when={prompt.credential}><label>GitHub token<input type="password" ref={credential} required maxlength="16384" autocomplete="off" aria-describedby="operator-token-hint" spellcheck={false} /></label>
            <small id="operator-token-hint">Sent only to Codeflare for this source. Never paste credentials into chat.</small></Show>
          <Show when={prompt.files}><label>Operator package<input ref={picker} type="file" accept=".json,.zip" multiple required /></label></Show>
        </div>
        <footer class="operator-dropdown-actions"><button type="button" autofocus onClick={dismiss}>Cancel</button>
          <button type="button" class="operator-primary-action" data-destructive={prompt.destructive ? 'true' : undefined}
            disabled={prompt.audience && !audience()} onClick={accept}>{prompt.confirm}</button></footer>
      </>;
    }, dialog);
    dialog.oncancel = event => { event.preventDefault(); dismiss(); };
    signal.addEventListener('abort', dismiss, { once: true });
    try { dialog.showModal(); } catch { dismiss(); }
  });
}
