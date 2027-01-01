import { z } from 'zod';
import { baseFetch } from './fetch-helper';
import { getPiWebStatus, piWebPrefix } from './pi-web';
import { directOperatorRequest, newOperatorSubmission, operatorScope } from '../lib/operator-creation';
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
  return baseFetch(`${path(sessionId)}/cancel`, { method: 'POST', body: JSON.stringify({ generation, id }) },
    { credentials: 'same-origin', schema: z.strictObject({ revoked: z.literal(true) }) });
}
export async function delegateDirectRequest(sessionId: string, generation: number, input: string, submission: string) {
  const scope = directOperatorRequest(input);
  if (!scope) return;
  const requestHash = await digest(input.trim());
  await baseFetch(path(sessionId), { method: 'POST', body: JSON.stringify({ generation, requestHash, submission, scope }) },
    { credentials: 'same-origin', schema: grant });
}

export async function createPrivateOperator(session: SessionWithStatus, input: string, current: () => boolean) {
  const text = input.trim();
  const scope = operatorScope(text);
  const generation = session.generation;
  const sessionId = session.id;
  if (!scope || !generation || !creationSession(session)) throw Error('Unavailable');
  const submission = newOperatorSubmission(generation);
  const requestHash = await digest(text);
  const view = await getPiWebStatus(sessionId, generation, AbortSignal.timeout(10000));
  if (!current() || !view.surface || !['active', 'complete'].includes(view.phase) || view.startupQuestion
    || view.surface !== (session.effectivePiSurface ?? session.piSurface ?? 'terminal')) throw Error('Session changed');
  const { id } = await baseFetch<z.infer<typeof grant>>(path(sessionId), { method: 'POST',
    body: JSON.stringify({ generation, requestHash, submission, scope, text }) }, { credentials: 'same-origin', schema: grant });
  // Both writers resolve the original text at the owner-bound parent. Never submit PTY input.
  try {
    if (!current()) throw Error('Session changed');
    if (view.surface === 'chat') {
      const url = new URL(view.chatUrl ?? '', window.location.origin);
      const prefix = `${piWebPrefix(sessionId)}g/${generation}/`;
      const conversation = url.searchParams.get('session');
      if (url.origin !== window.location.origin || !url.pathname.startsWith(prefix) || !/^a\/[a-f0-9-]{36}\/$/.test(url.pathname.slice(prefix.length))
        || !conversation || !/^[a-zA-Z0-9_-]{1,128}$/.test(conversation)) throw Error('Unbound conversation');
      await baseFetch(`${url.pathname}api/sessions/${conversation}/commands/run`, { method: 'POST',
        body: JSON.stringify({ cwd: '/home/user/workspace', text: `/operator-request ${requestHash} ${submission}` }) },
      { credentials: 'same-origin', schema: z.object({ type: z.literal('done') }) });
    } else {
      const terminal = await import('../stores/terminal');
      const frame = `\u001bPcodeflare;operator-request;${requestHash} ${submission}\u001b\\`;
      if (!current() || !terminal.sendInputToTerminal(sessionId, '1', frame)) throw Error('Code session unavailable');
    }
    return { sessionId, generation, id };
  } catch {
    await cancelOperatorRequest(sessionId, generation, id).catch(() => undefined);
    throw Error('Request delivery unconfirmed');
  }
}
