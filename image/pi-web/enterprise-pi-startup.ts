import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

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

// Only the native CLI or an exact fresh workspace transcript seeded by Host
// establishes implicit selection. Stock SDK children may have explicit options.
export default function enterprisePiStartup(pi: ExtensionAPI) {
  // Pi appends fresh model/level entries on a message-free reopen. Keep the
  // last actual selection separate until Pi can restore it natively.
  let recording = false;
  const saveSelection = (model: { provider: string; id: string }, thinking = pi.getThinkingLevel()) => {
    pi.appendEntry('codeflare:managed-start-applied', { provider: model.provider, defaultModel: model.id, defaultThinkingLevel: thinking });
  };
  pi.on('model_select', ({ model }, ctx) => { if (recording && !ctx.sessionManager.getBranch().some(entry => entry.type === 'message')) saveSelection(model); });
  pi.on('thinking_level_select', ({ level }, ctx) => { if (recording && ctx.model && !ctx.sessionManager.getBranch().some(entry => entry.type === 'message')) saveSelection(ctx.model, level); });
  pi.on('session_start', async (event, ctx) => {
    recording = false;
    if (event.reason !== 'startup' && event.reason !== 'new' && event.reason !== 'reload') return;
    const branch = ctx.sessionManager.getBranch();
    if (branch.some(entry => entry.type === 'message')) return;
    const hostChat = process.env.CODEFLARE_PI_WEB_DAEMON === '1' && branch.some(entry =>
      entry.type === 'custom' && entry.customType === 'codeflare:implicit-chat-start');
    const saved = hostChat ? branch.findLast(entry =>
      entry.type === 'custom' && entry.customType === 'codeflare:managed-start-applied') : undefined;
    if (event.reason === 'reload') {
      recording = !!saved;
      return;
    }
    if (!hostChat && !implicitCliLaunch()) return;
    let hint: { provider?: unknown; defaultModel?: unknown; defaultThinkingLevel?: unknown };
    if (saved?.type === 'custom') {
      hint = saved.data as typeof hint;
      if (!hint || typeof hint.provider !== 'string') return;
    } else {
      try {
        hint = JSON.parse(readFileSync(join(process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare', 'enterprise-pi-startup.json'), 'utf8'));
      } catch { return; }
    }
    if (!hint || typeof hint.defaultModel !== 'string') return;
    const model = ctx.modelRegistry.find(typeof hint.provider === 'string' && saved ? hint.provider : 'codeflare-gateway', hint.defaultModel);
    if (!model || !await pi.setModel(model)) {
      ctx.ui.notify(saved ? 'Saved Pi model unavailable' : 'Managed Pi startup model unavailable', 'error');
      return;
    }
    const thinking = hint.defaultThinkingLevel;
    if (typeof thinking === 'string' && /^(off|minimal|low|medium|high|xhigh|max)$/.test(thinking)) {
      pi.setThinkingLevel(thinking as Parameters<ExtensionAPI['setThinkingLevel']>[0]);
    }
    if (hostChat) {
      if (!saved) saveSelection(model);
      recording = true;
    }
  });
}
