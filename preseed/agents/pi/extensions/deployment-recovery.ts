import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Native background agents stop on reload. Keep only the receipt needed to
// wake the owner; GitHub reads and terminal reports belong to ci-monitor.
const marker = 'codeflare:deployment-monitor';
type Receipt = { owner: string; agentId: string; run: number; closed?: boolean };

export default function deploymentRecovery(pi: ExtensionAPI) {
  pi.on('tool_result', (event, ctx) => {
    if (event.toolName !== 'subagent' || event.isError || event.input.subagent_type !== 'ci-monitor'
      || event.input.run_in_background !== true || event.input.inherit_context !== false
      || typeof event.input.prompt !== 'string') return;
    const details = event.details as { subagentType?: string; status?: string; agentId?: string } | undefined;
    if (details?.subagentType !== 'ci-monitor' || details.status !== 'background' || !details.agentId) return;
    let target;
    try { target = JSON.parse(event.input.prompt); } catch { return; }
    if (!Number.isSafeInteger(target?.run) || target.run <= 0 || target.pr !== undefined) return;
    pi.appendEntry(marker, { owner: ctx.sessionManager.getSessionId(), agentId: details.agentId, run: target.run });
  });

  pi.on('session_start', (_, ctx) => {
    if (pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    const owner = ctx.sessionManager.getSessionId();
    const latest = new Map<number, Receipt>();
    const terminal = new Map<string, string>();
    const interrupted = new Set<string>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === 'custom' && entry.customType === marker) {
        const receipt = entry.data as Receipt;
        if (receipt?.owner === owner && Number.isSafeInteger(receipt.run) && typeof receipt.agentId === 'string') {
          latest.set(receipt.run, receipt);
        }
      } else if (entry.type === 'custom' && entry.customType === 'subagents:record') {
        const record = entry.data as { type: string; id: string; status: string };
        if (record?.type === 'ci-monitor') terminal.set(record.id, record.status);
      } else if (entry.type === 'custom_message' && entry.customType === 'subagent-shutdown-notice'
        && typeof entry.content === 'string') {
        // A user stop is final. Only Pi's own shutdown notice distinguishes
        // a stopped agent that was still queued or running at shutdown.
        for (const match of entry.content.matchAll(/^- `([\w-]+)` \(ci-monitor\) /gm)) interrupted.add(match[1]);
      }
    }
    for (const receipt of latest.values()) {
      const status = terminal.get(receipt.agentId);
      if (receipt.closed || (status && !(status === 'stopped' && interrupted.has(receipt.agentId)))) continue;
      pi.sendMessage({ customType: 'deployment-interrupted', display: true,
        content: `Lost ci-monitor coverage for deployment run ${receipt.run}. Verify the original target and authorization, then reattach one visible monitor if still needed. Do not redispatch.` },
      { triggerTurn: true, deliverAs: 'followUp' });
      pi.appendEntry(marker, { ...receipt, closed: true });
    }
  });
}
