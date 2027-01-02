import { z } from 'zod';
import { ApiError, baseFetch } from './fetch-helper';
import { failure } from '../lib/operator-presentation';
import { reviewOperatorProposal, type ReviewOperator } from '../components/OperatorProposalReview';
import { personalProposal } from './operator-personal-proposals';
import { adminProposal } from './operator-admin-proposals';

const next = z.discriminatedUnion('state', [z.strictObject({ state: z.literal('idle') }), z.strictObject({ state: z.literal('proposal'),
  id: z.uuid(), command: z.looseObject({ action: z.string().min(1).max(128) }) })]);
interface RequestKey { generation: number; requestHash: string; submission: string }
const pending = new Map<string, AbortController>();

/** Never persist a browser review, token, or answer. A lost claim or answer cannot replay a change. */
export async function serveOperatorProposals(sessionId: string, key: RequestKey, review: ReviewOperator, signal: AbortSignal,
  current: () => boolean = () => true) {
  const path = `/api/operator-activities/agent-requests/${encodeURIComponent(sessionId)}`;
  let deadline = signal;
  const check = () => {
    deadline.throwIfAborted();
    if (!current()) throw Error('Conversation changed');
  };
  function post<T>(action: string, schema: z.ZodType<T>, data: object = {}) {
    if (action !== 'close') check();
    const timeout = AbortSignal.timeout(action === 'next' ? 30000 : 10000);
    return baseFetch<T>(`${path}/${action}`, { method: 'POST', body: JSON.stringify({ ...key, ...data }),
      signal: action === 'close' ? timeout : AbortSignal.any([deadline, timeout]) }, { credentials: 'same-origin', schema });
  }
  const { expiresAt } = await post('open', z.strictObject({ expiresAt: z.number().int().positive().safe() }));
  deadline = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.min(900000, expiresAt - Date.now())))]);
  let declined = false;
  try {
    while (Date.now() < expiresAt) {
      const message = await post('next', next);
      if (message.state === 'idle') continue;
      const { id, command } = message;
      if (declined) return;
      let claiming = false, claimed = false;
      const authorize: ReviewOperator = async prompt => {
        check();
        if (claiming) throw Error('Already reviewed');
        const answer = await review(prompt);
        check();
        claiming = true;
        await post('claim', z.strictObject({ claimed: z.literal(true) }), { id });
        check();
        claimed = true;
        declined = !answer;
        return answer;
      };
      let result: unknown;
      check();
      try {
        const dispatch = command.action.startsWith('admin.') ? adminProposal : personalProposal;
        result = await dispatch(command, authorize, deadline);
      } catch (error) {
        if (claiming && !claimed) throw error;
        result = { unconfirmed: true, reason: error instanceof ApiError ? failure(error, true)
          : 'Check the request, permissions and current version. Inspect saved state before another change.' };
      }
      if (!claimed) {
        // Reads and no-op outcomes also need consent before any owner data enters the workspace.
        const decision = await authorize({ title: 'Share Operator details with this chat?', confirm: 'Share details',
          facts: [`Requested lookup: ${command.action}`, 'Only this result will be shared. No change was made.', JSON.stringify(result)] });
        if (!decision) result = { cancelled: true };
      }
      await post('answer', z.strictObject({ saved: z.literal(true) }), { id, result });
      // Keep a declined answer readable until the next proposal, supersession or expiry.
    }
  } finally {
    await post('close', z.strictObject({ closed: z.literal(true) })).catch(() => undefined);
  }
}

export async function openOperatorProposals(sessionId: string, key: RequestKey, original: string) {
  const { activeChat } = await import('../components/OperatorCreate');
  const session = activeChat();
  if (!session || session.id !== sessionId || session.generation !== key.generation) return;
  const surface = session.effectivePiSurface ?? session.piSurface;
  const current = () => {
    const active = activeChat();
    return active?.id === sessionId && active.generation === key.generation && (active.effectivePiSurface ?? active.piSurface) === surface;
  };
  const controller = new AbortController();
  pending.get(sessionId)?.abort();
  pending.set(sessionId, controller);
  const close = () => controller.abort();
  window.addEventListener('pagehide', close, { once: true });
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(900000)]);
    await serveOperatorProposals(sessionId, key, prompt => reviewOperatorProposal(prompt, original, signal), signal, current);
  } finally {
    close();
    window.removeEventListener('pagehide', close);
    if (pending.get(sessionId) === controller) pending.delete(sessionId);
  }
}
