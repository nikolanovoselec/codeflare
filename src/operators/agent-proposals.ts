/** Untrusted data only. No proposal is a private grant, an API request or a capability. */
import { z } from 'zod';
import type { Env } from '../types';
import { readBoundedStream } from '../lib/bounded-stream';
import { operatorDeployment } from '../lib/operator-identity';
import { agentSubmission, assertAgentWorkspace, type AgentWorkspace } from './agent-request';
import type { ProposalMessage, ProposalRef } from './agent-proposal-store';

const id = z.uuid();
const claim = agentSubmission.extend({ id });
const save = claim.extend({ result: z.json() });
const poll = z.strictObject({ id });
const propose = poll.extend({ command: z.looseObject({ action: z.string().max(128).refine(value => !!value.trim()) }) });
const unavailable = (): never => { throw Error('Proposal unavailable'); };

// Neither side is a credential or transcript channel. Check nested data before schema projection or RPC.
const reserved = /(?:authorization|cookies?|credentials?|password|secrets?|token|apikey|privatekey|jwt|transcript|principal|csrf)$|^(?:pat|githubpat|headers|messages|prompt|rawprompt|rawcapture|ciphertext|constructor|prototype|proto)$/i;
const credential = /(?:github_pat_|gh[pousr]_|\bbearer\s+\S|\bbasic\s+[a-z0-9+/]{8,}=*|\b(?:cf_authorization|codeflare_session|codeflare_vault_csrf)=|-----BEGIN [\w ]*PRIVATE KEY-----|\beyJ[\w-]+\.[\w-]+\.[\w-]+|:\/\/[^/:@\s]+:[^/\s]+@)/i;
async function readEnvelope(request: Request) {
  const bytes = await readBoundedStream(request.body, 64 * 1024, 'Proposal', request.signal);
  const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  let remaining = 4096;
  function inspect(value: unknown, depth: number) {
    if (--remaining < 0 || depth > 16 || typeof value === 'number' && !Number.isFinite(value)
      || typeof value === 'string' && credential.test(value)) unavailable();
    if (value && typeof value === 'object') for (const [name, field] of Object.entries(value)) {
      if (reserved.test(name.replace(/[^a-z]/gi, '')) || credential.test(name)) unavailable();
      inspect(field, depth + 1);
    }
  }
  inspect(input, 0);
  return input;
}

async function exchange(env: Env, workspace: AgentWorkspace, ref: ProposalRef, message: ProposalMessage,
  signal: AbortSignal, authExpiresAt?: number) {
  if (!env.OPERATOR_REGISTRY || !env.OPERATOR_ACTIVITY || !operatorDeployment(env)) return null;
  const registry = env.OPERATOR_REGISTRY.getByName('registry');
  const check = async () => {
    await assertAgentWorkspace(env, workspace, ref.generation);
    signal.throwIfAborted();
    if (authExpiresAt !== undefined && !(authExpiresAt > Date.now())) unavailable();
  };
  await check();
  if (message.kind === 'poll' || message.kind === 'next') {
    if (!await registry.waitAgentProposal(ref, message)) return null;
    await check();
  }
  const reply = await registry.exchangeAgentProposal(ref, message);
  if (!reply) return null;
  if ('commandJson' in reply) return { state: reply.state, id: reply.id, command: JSON.parse(reply.commandJson) };
  if ('resultJson' in reply) return { state: reply.state, result: JSON.parse(reply.resultJson) };
  return reply;
}

/** The workspace can only submit a command or look up its original reply. */
export async function workspaceProposal(request: Request, env: Env, workspace: AgentWorkspace, operation: 'propose' | 'answer',
  requestHash: string, submission: string) {
  if (['x-codeflare-grant', 'x-codeflare-revision', 'x-codeflare-build', 'proxy-authorization', 'x-api-key'].some(name => request.headers.has(name))) return null;
  const body = await readEnvelope(request);
  const ref = { bucket: workspace.bucket, sessionId: workspace.sessionId, requestHash, submission, generation: Number(submission.split('.')[0]) };
  if (operation === 'answer') return exchange(env, workspace, ref, { kind: 'poll', id: poll.parse(body).id }, request.signal);
  const { id, command } = propose.parse(body);
  return exchange(env, workspace, ref, { kind: 'propose', id, commandJson: JSON.stringify(command) }, request.signal);
}

/** Browser identity and expiry come exclusively from the authenticated route, never from the wire. */
export async function browserProposal(request: Request, env: Env, workspace: AgentWorkspace, operation: string,
  ownerKey: string, authExpiresAt: number) {
  const body = await readEnvelope(request);
  const input = operation === 'claim' ? { ...claim.parse(body), kind: 'claim' as const }
    : operation === 'answer' ? { ...save.parse(body), kind: 'save' as const }
    : { ...agentSubmission.parse(body), kind: 'turn' as const };
  const { generation, submission, requestHash } = input;
  if (!submission.startsWith(`${generation}.`) || !(authExpiresAt > Date.now())) return null;
  const ref = { bucket: workspace.bucket, sessionId: workspace.sessionId, generation, submission, requestHash };
  if (operation === 'open') {
    await assertAgentWorkspace(env, workspace, generation);
    request.signal.throwIfAborted();
    return env.OPERATOR_REGISTRY!.getByName('registry').openAgentProposals(ref, ownerKey, authExpiresAt);
  }
  let message: ProposalMessage;
  if (input.kind === 'save') message = { kind: 'save', ownerKey, id: input.id, resultJson: JSON.stringify(input.result) };
  else if (input.kind === 'claim') message = { kind: 'claim', ownerKey, id: input.id };
  else if (operation === 'next' || operation === 'close') message = { kind: operation, ownerKey };
  else return null;
  return exchange(env, workspace, ref, message, request.signal, authExpiresAt);
}
