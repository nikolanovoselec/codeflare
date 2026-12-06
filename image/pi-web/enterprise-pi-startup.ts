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
  pi.on('session_start', async (event, ctx) => {
    if (event.reason !== 'startup' && event.reason !== 'new') return;
    const branch = ctx.sessionManager.getBranch();
    if (branch.some(entry => entry.type === 'message')) return;
    const freshChat = process.env.CODEFLARE_PI_WEB_DAEMON === '1' && branch.some(entry =>
      entry.type === 'custom' && entry.customType === 'codeflare:implicit-chat-start')
      && !branch.some(entry => entry.type === 'custom' && entry.customType === 'codeflare:managed-start-applied');
    if (!freshChat && !implicitCliLaunch()) return;
    let hint: { defaultModel?: unknown; defaultThinkingLevel?: unknown };
    try {
      hint = JSON.parse(readFileSync(join(process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare', 'enterprise-pi-startup.json'), 'utf8'));
    } catch { return; }
    if (!hint || typeof hint.defaultModel !== 'string') return;
    const model = ctx.modelRegistry.find('codeflare-gateway', hint.defaultModel);
    if (!model || !await pi.setModel(model)) {
      ctx.ui.notify('Managed Pi startup model unavailable', 'error');
      return;
    }
    const thinking = hint.defaultThinkingLevel;
    if (typeof thinking === 'string' && /^(off|minimal|low|medium|high|xhigh|max)$/.test(thinking)) {
      pi.setThinkingLevel(thinking as Parameters<ExtensionAPI['setThinkingLevel']>[0]);
    }
    if (freshChat) pi.appendEntry('codeflare:managed-start-applied');
  });
}
