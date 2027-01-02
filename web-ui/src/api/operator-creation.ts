import { z } from 'zod';
import { ApiError, baseFetch } from './fetch-helper';
import { getPiWebStatus, piWebPrefix } from './pi-web';
import { directOperatorRequest, newOperatorSubmission, operatorManagementRequest, operatorScope } from '../lib/operator-creation';
import type { SessionWithStatus } from '../types';
import { isPiWebSession } from '../lib/pi-web-session';

const grant = z.strictObject({ id: z.uuid(), expiresAt: z.number().positive() });
const path = (id: string) => `/api/operator-activities/agent-requests/${encodeURIComponent(id)}`;
const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
  .map(byte => byte.toString(16).padStart(2, '0')).join('');
export function creationSession(session: SessionWithStatus) {
  return isPiWebSession(session) && session.status === 'running' && !session.pendingDelete && !!session.generation;
}
export function cancelOperatorRequest(sessionId: string, generation: number, id: string) {
  return baseFetch(`${path(sessionId)}/cancel`, { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ generation, id }) },
    { credentials: 'same-origin', schema: z.strictObject({ revoked: z.literal(true) }) });
}
export async function delegateDirectRequest(sessionId: string, generation: number, input: string, submission: string) {
  if (operatorManagementRequest(input)) {
    const requestHash = await digest(input.trim());
    const { openOperatorProposals } = await import('./operator-proposals');
    return openOperatorProposals(sessionId, { generation, submission, requestHash }, input);
  }
  const scope = directOperatorRequest(input);
  if (!scope) return;
  const requestHash = await digest(input.trim());
  await baseFetch(path(sessionId), { method: 'POST', body: JSON.stringify({ generation, requestHash, submission, scope }) },
    { credentials: 'same-origin', schema: grant });
}

const destinationSchema = z.strictObject({ surface: z.enum(['chat', 'terminal']),
  conversation: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/) });
const receipt = z.strictObject({ id: z.uuid(), generation: z.number().int().positive(), destination: destinationSchema });
const delivery = z.discriminatedUnion('state', [receipt.extend({ state: z.literal('pending') }),
  receipt.extend({ state: z.literal('saved'), entryId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })]);

async function writer(sessionId: string, generation: number, surface: 'chat' | 'terminal', signal: AbortSignal) {
  const view = await getPiWebStatus(sessionId, generation, signal);
  if (!['active', 'complete'].includes(view.phase) || view.startupQuestion || view.surface !== surface) throw Error('Session changed');
  if (surface === 'terminal') return { destination: destinationSchema.parse({ surface, conversation: view.codeConversationId }) };
  const url = new URL(view.chatUrl ?? '', window.location.origin);
  const prefix = `${piWebPrefix(sessionId)}g/${generation}/`;
  if (url.origin !== window.location.origin || !url.pathname.startsWith(prefix) || !/^a\/[a-f0-9-]{36}\/$/.test(url.pathname.slice(prefix.length))
    || url.searchParams.getAll('session').length !== 1) throw Error('Unbound conversation');
  const destination = destinationSchema.parse({ surface, conversation: url.searchParams.get('session') });
  return { destination, command: `${url.pathname}api/sessions/${destination.conversation}/commands/run` };
}

export async function createPrivateOperator(session: SessionWithStatus, input: string, current: () => boolean, cancel?: AbortSignal) {
  const text = input.trim();
  const scope = operatorScope(text);
  const generation = session.generation;
  const sessionId = session.id;
  const surface = session.effectivePiSurface ?? session.piSurface ?? 'terminal';
  if (!scope || !generation || !creationSession(session)) throw Error('Unavailable');
  const submission = newOperatorSubmission(generation);
  const requestHash = await digest(text);
  const deadline = AbortSignal.timeout(30000);
  const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline;
  const check = () => {
    signal.throwIfAborted();
    if (!current()) throw Error('Session changed');
  };
  check();
  const { destination, command } = await writer(sessionId, generation, surface, signal);
  const verifyWriter = async () => {
    check();
    const latest = await writer(sessionId, generation, surface, signal);
    check();
    if (latest.command !== command || latest.destination.conversation !== destination.conversation) throw Error('Session changed');
  };
  check();
  // Finish reading issuance even on Cancel so we can revoke this exact grant, never a successor.
  const { id } = await baseFetch<z.infer<typeof grant>>(path(sessionId), { method: 'POST', signal: deadline,
    body: JSON.stringify({ generation, requestHash, submission, scope, text, destination }) }, { credentials: 'same-origin', schema: grant });
  try {
    await verifyWriter();
    if (command) {
      // Leave time to reconcile even when the command reply never arrives.
      const response = await baseFetch<{ type: string }>(command, { method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        body: JSON.stringify({ cwd: '/home/user/workspace', text: `/operator-request ${requestHash} ${submission}` }) },
      { credentials: 'same-origin', schema: z.object({ type: z.enum(['done', 'unsupported']) }) }).catch(error => {
        if (error instanceof ApiError && error.status < 500) throw error;
        // A lost transport reply can still have a saved receipt. Never send the command twice.
        return undefined;
      });
      if (response?.type === 'unsupported') throw Error('Command unavailable');
    } else {
      const terminal = await import('../stores/terminal');
      check();
      const frame = `\u001bPcodeflare;operator-request;${requestHash} ${submission}\u001b\\`;
      if (!terminal.sendInputToTerminal(sessionId, '1', frame)) throw Error('Code session unavailable');
    }
    // Only the owner-bound receipt is retryable. Neither transport acknowledges a saved user turn.
    for (let delay = 250; ; delay = Math.min(1500, delay * 2)) {
      check();
      const result: z.infer<typeof delivery> | undefined = await baseFetch<z.infer<typeof delivery>>(`${path(sessionId)}/delivery`, { method: 'POST', signal,
        body: JSON.stringify({ generation, id }) }, { credentials: 'same-origin', schema: delivery }).catch(error => {
        if (error instanceof z.ZodError || error instanceof ApiError && error.status < 500) throw error;
        return undefined;
      });
      check();
      if (result && (result.id !== id || result.generation !== generation || result.destination.surface !== surface
        || result.destination.conversation !== destination.conversation)) throw Error('Mismatched receipt');
      if (result?.state === 'saved') {
        await verifyWriter();
        return { sessionId, generation, id };
      }
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  } catch (error) {
    await cancelOperatorRequest(sessionId, generation, id).catch(() => undefined);
    throw error;
  }
}
