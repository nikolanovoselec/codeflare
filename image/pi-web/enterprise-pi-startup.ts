import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

function implicitCliLaunch() {
  const [node, script, ...args] = process.argv;
  if (!node || !script) return false;
  try { if (realpathSync(script) !== realpathSync('/usr/local/bin/pi')) return false; }
  catch { return false; }
  for (const arg of args) {
    if (arg === '--') break;
    if (/^(?:--(?:model|provider|models|thinking|api-key|session|session-id|continue|resume|fork)(?:=|$)|-[cr]$)/.test(arg)) return false;
  }
  return true;
}

type Thinking = Parameters<ExtensionAPI['setThinkingLevel']>[0];

function managedHint() {
  try {
    const hint = JSON.parse(readFileSync(join(process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare', 'enterprise-pi-startup.json'), 'utf8'));
    if (typeof hint?.defaultModel === 'string') {
      const level = hint.defaultThinkingLevel;
      return { provider: 'codeflare-gateway', modelId: hint.defaultModel,
        level: typeof level === 'string' && /^(off|minimal|low|medium|high|xhigh|max)$/.test(level) ? level as Thinking : undefined };
    }
  } catch { /* No managed default for this launch. */ }
}

// The standalone extension supplies only implicit CLI defaults. The handoff
// extension separately supplies exact Host ownership for Terminal and Chat.
export default function enterprisePiStartup(pi: ExtensionAPI) {
  pi.on('session_start', async (event, ctx) => {
    if ((event.reason !== 'startup' && event.reason !== 'new') || !implicitCliLaunch()
      || ctx.sessionManager.getBranch().some(entry => entry.type === 'message')) return;
    const hint = managedHint();
    if (!hint) return;
    const model = ctx.modelRegistry.find(hint.provider, hint.modelId);
    if (!model || !await pi.setModel(model)) { ctx.ui.notify('Managed Pi startup model unavailable', 'error'); return; }
    if (hint.level !== undefined) pi.setThinkingLevel(hint.level);
  });
}

export function registerBoundPiStartup(pi: ExtensionAPI, owns: (ctx: ExtensionContext) => boolean) {
  pi.on('session_start', async (event, ctx) => {
    if (event.reason !== 'startup' || !owns(ctx)) return;
    const branch = ctx.sessionManager.getBranch();
    if (ctx.sessionManager.buildSessionProjection().messages.length > 0) return;
    // On a message-free open Pi appends the newly selected startup model (if
    // available) and level before session_start. Neither is a saved choice.
    const startup = [];
    if (branch.at(-1)?.type === 'thinking_level_change') {
      startup.push(branch.pop()!.id);
      const model = branch.at(-1);
      const active = ctx.model;
      if (active && model?.type === 'model_change' && model.provider === active.provider && model.modelId === active.id) {
        startup.push(branch.pop()!.id);
      }
    }
    const ignored = new Set<string>();
    for (const entry of branch) {
      if (entry.type === 'custom' && entry.customType === 'codeflare:unavailable-startup-selection' && Array.isArray(entry.data)) {
        for (const id of entry.data) if (typeof id === 'string') ignored.add(id);
      }
    }
    const selectedIndex = branch.findLastIndex(entry => entry.type === 'model_change' && !ignored.has(entry.id));
    const selected = branch[selectedIndex];
    // An explicit model selection can keep the active fallback's level without
    // appending another level entry. That level precedes the explicit choice.
    const reasoning = branch.findLast((entry, index) => entry.type === 'thinking_level_change'
      && (index < selectedIndex || !ignored.has(entry.id)));
    const saved = selected?.type === 'model_change';
    const implicit = branch.some(entry => entry.type === 'custom' && entry.customType === 'codeflare:implicit-chat-start');
    const ignoreStartup = () => {
      if (startup.length) pi.appendEntry('codeflare:unavailable-startup-selection', startup);
    };
    const selection = saved ? { provider: selected.provider, modelId: selected.modelId,
      level: reasoning?.type === 'thinking_level_change' ? reasoning.thinkingLevel : undefined }
      : implicit ? managedHint() : undefined;
    if (!selection) {
      if (implicit && ignored.size) ignoreStartup();
      return;
    }
    const model = ctx.modelRegistry.find(selection.provider, selection.modelId);
    if (!model || !await pi.setModel(model).catch(() => false)) {
      // Do not mistake Pi's fallback for a user choice on the next reopen.
      ignoreStartup();
      ctx.ui.notify(saved ? 'Saved Pi model unavailable' : 'Managed Pi startup model unavailable', 'error');
      return;
    }
    if (selection.level !== undefined) pi.setThinkingLevel(selection.level);
  });
}
