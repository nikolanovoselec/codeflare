import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

type Target = { repository: string; workflowId: number; run: number; branch: string; head: string };
type Watch = Target & { owner: string; deadline: number; closed?: boolean };
const marker = 'codeflare:deployment-watch';
const lifetime = 30 * 60_000;
function valid(x: Target) {
  return x && typeof x.repository === 'string' && /^[\w-]+\/[\w-][\w.-]*$/.test(x.repository)
    && Number.isSafeInteger(x.run) && x.run > 0 && typeof x.head === 'string' && /^[a-f0-9]{40}$/.test(x.head)
    && typeof x.branch === 'string' && /^[\w.-][\w./-]{0,254}$/.test(x.branch);
}

/** Session-owned, read-only watches. Never parse display titles, job logs or assistant messages. */
export function deploymentWatch(pi: ExtensionAPI) {
  const active = new Map<number, AbortController>();
  function arm(w: Watch) {
    const controller = new AbortController();
    const { signal } = controller;
    active.set(w.run, controller);
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: string) => {
      if (signal.aborted) return;
      controller.abort();
      active.delete(w.run);
      pi.sendMessage({ customType: 'deployment-verdict', display: true,
        content: `Deployment ${result}: https://github.com/${w.repository}/actions/runs/${w.run} (${w.branch} at ${w.head}).` },
      { triggerTurn: true, deliverAs: 'followUp' });
      pi.appendEntry(marker, { ...w, closed: true });
    };
    // A separate deadline also covers a read that never settles after cancellation.
    const deadline = setTimeout(() => finish('unconfirmed: watch expired'), Math.max(0, w.deadline - Date.now()));
    signal.addEventListener('abort', () => { clearTimeout(timer); clearTimeout(deadline); }, { once: true });
    let failures = 0;
    const read = async () => {
      if (signal.aborted) return;
      timer = setTimeout(() => finish('unconfirmed: status read stalled'), 25_000);
      try {
        const response = await pi.exec('gh', ['api', '--hostname', 'github.com', `repos/${w.repository}/actions/runs/${w.run}`],
          { signal, timeout: 15_000 });
        if (signal.aborted) return;
        if (response.code !== 0) throw new Error('status unavailable');
        const row = JSON.parse(response.stdout);
        if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.id)) throw new Error('invalid response');
        if (!Number.isSafeInteger(w.workflowId) || row.workflow_id !== w.workflowId || row.id !== w.run || row.repository?.full_name?.toLowerCase() !== w.repository.toLowerCase()
          || row.head_sha !== w.head || row.head_branch !== w.branch) return finish('unconfirmed: identity mismatch');
        // A shared workflow may run checks but skip deployment on a PR.
        if (typeof row.event !== 'string' || !row.event.trim() || /^(pull_request(?:_|$)|merge_group$)/.test(row.event)) {
          return finish('unconfirmed: not a standalone deployment event');
        }
        if (row.status === 'completed') {
          const verdict = row.conclusion;
          return finish(typeof verdict === 'string' && /^(success|failure|cancelled|timed_out|skipped|neutral|stale|startup_failure|action_required)$/.test(verdict)
            ? verdict : 'unconfirmed: unknown conclusion');
        }
        if (!['queued','in_progress','waiting','pending','requested'].includes(row.status)) throw new Error('unknown status');
        failures = 0;
      } catch {
        if (signal.aborted) return;
        if (++failures >= 3) return finish('unconfirmed: lost status access');
      }
      clearTimeout(timer);
      timer = setTimeout(read, 30_000);
    };
    if (Date.now() < w.deadline) void read();
  }
  pi.on('session_shutdown', () => {
    for (const controller of active.values()) controller.abort();
    active.clear();
  });
  pi.on('session_start', (_, ctx) => {
    if (pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    const saved = new Map<number, Watch>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== 'custom' || entry.customType !== marker) continue;
      const w = entry.data as Watch;
      if (valid(w) && w.owner === ctx.sessionManager.getSessionId() && Number.isSafeInteger(w.deadline)
        && w.deadline <= Date.now() + lifetime) saved.set(w.run, w);
    }
    for (const w of saved.values()) if (!w.closed && !active.has(w.run)) arm(w);
  });
  return (input: Target, ctx: ExtensionContext) => {
    if (!valid(input) || !Number.isSafeInteger(input.workflowId) || input.workflowId <= 0 || pi.getAllTools().some(tool => tool.name === 'ask_parent')) throw new Error('Expected an exact deployment target in the root session');
    if (active.has(input.run)) return `Already watching run ${input.run}.`;
    const watch = { ...input, owner: ctx.sessionManager.getSessionId(), deadline: Date.now() + lifetime };
    pi.appendEntry(marker, watch);
    arm(watch);
    return `Watching ${input.repository} run ${input.run} at ${input.head}; completion or loss of coverage wakes this session.`;
  };
}
