import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Image-owned launch hint; the saved Pi profile remains the user's R2 document.
export default function (pi: ExtensionAPI) {
  pi.on('session_start', async (event, ctx) => {
    if (event.reason !== 'startup' && event.reason !== 'new') return;
    if (ctx.sessionManager.getBranch().some(entry => entry.type === 'message')) return;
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
  });
}
