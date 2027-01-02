/** Registry-local rendezvous. Only the submission high-water mark survives eviction. */
import type { AgentRequest } from './agent-request';
import { packageHash } from './catalog-submission';

export type ProposalRef = Pick<AgentRequest, 'bucket' | 'sessionId' | 'generation' | 'requestHash' | 'submission'>;
export type ProposalPoll = { kind: 'next'; ownerKey: string } | { kind: 'poll'; id: string };
export type ProposalMessage = ProposalPoll | { kind: 'propose'; id: string; commandJson: string }
  | { kind: 'claim'; id: string; ownerKey: string } | { kind: 'save'; id: string; resultJson: string; ownerKey: string }
  | { kind: 'close'; ownerKey: string };
type ProposalReply = { state: 'idle' } | { state: 'pending' } | { state: 'proposal'; id: string; commandJson: string }
  | { state: 'answered'; resultJson: string } | { claimed: true } | { saved: true } | { closed: true };
interface Operation { id: string; digest: string; commandJson?: string; resultJson?: string }
interface Turn extends ProposalRef {
  ownerKey: string; deployment: string; expiresAt: number; used: Set<string>; operation?: Operation;
  next?: () => void; poll?: () => void;
}
const key = (ref: Pick<ProposalRef, 'bucket' | 'sessionId'>) => JSON.stringify([ref.bucket, ref.sessionId]);
const answer = (op: Operation) => op.resultJson === undefined ? { state: 'pending' as const }
  : { state: 'answered' as const, resultJson: op.resultJson };

export class AgentProposalStore {
  private readonly turns = new Map<string, Turn>();

  private current(ref: ProposalRef) {
    const turn = this.turns.get(key(ref));
    if (turn && turn.expiresAt <= Date.now()) {
      this.supersede(turn);
      return;
    }
    return turn;
  }

  /** A rejected open must not displace another owner or advance the durable fence. */
  canReplace(ref: ProposalRef, ownerKey: string, opening = false) {
    const turn = this.current(ref);
    if (turn) return turn.ownerKey === ownerKey && turn.generation <= ref.generation;
    if (!opening) return true;
    for (const candidate of this.turns.values()) this.current(candidate);
    return this.turns.size < 64;
  }

  supersede(ref: ProposalRef) {
    const turn = this.turns.get(key(ref));
    if (!turn) return;
    this.turns.delete(key(ref));
    turn.next?.();
    turn.poll?.();
  }

  open(ref: ProposalRef, ownerKey: string, deployment: string, expiresAt: number) {
    this.supersede(ref);
    this.turns.set(key(ref), { ...ref, ownerKey, deployment, expiresAt, used: new Set() });
  }

  private match(ref: ProposalRef) {
    const turn = this.current(ref);
    return turn && turn.generation === ref.generation && turn.submission === ref.submission
      && turn.requestHash === ref.requestHash ? turn : undefined;
  }

  abort(ref: ProposalRef) {
    if (this.match(ref)) this.supersede(ref);
  }

  /** At most one sleeper per side. No data leaves this wait: the caller rechecks the live session first. */
  async wait(ref: ProposalRef, message: ProposalPoll, deployment: string | null) {
    const turn = this.match(ref);
    if (!turn || turn.deployment !== deployment) return false;
    if (message.kind === 'next') {
      if (turn.ownerKey !== message.ownerKey) return false;
      if (turn.operation?.commandJson !== undefined) return true;
    } else {
      if (turn.operation?.id !== message.id) return false;
      if (turn.operation.resultJson !== undefined) return true;
    }
    const side = message.kind;
    if (turn[side]) return false;
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, Math.min(15_000, turn.expiresAt - Date.now()));
      turn[side] = () => { clearTimeout(timer); resolve(); };
    });
    delete turn[side];
    return this.match(ref) === turn;
  }

  /** No awaits between checking ownership, consuming a claim and discarding the command. */
  exchange(ref: ProposalRef, message: ProposalMessage, deployment: string | null): ProposalReply | null {
    const turn = this.match(ref);
    if (!turn || turn.deployment !== deployment || 'ownerKey' in message && turn.ownerKey !== message.ownerKey) return null;
    const op = turn.operation;
    switch (message.kind) {
      case 'close':
        this.supersede(ref);
        return { closed: true };
      case 'next':
        return op?.commandJson === undefined ? { state: 'idle' }
          : { state: 'proposal', id: op.id, commandJson: op.commandJson };
      case 'propose': {
        const digest = packageHash(message.commandJson);
        if (op?.id === message.id) return op.digest === digest ? answer(op) : null;
        if (op && op.resultJson === undefined || turn.used.has(message.id) || turn.used.size >= 32) return null;
        turn.used.add(message.id);
        turn.operation = { id: message.id, digest, commandJson: message.commandJson };
        turn.next?.();
        return answer(turn.operation);
      }
      case 'claim':
        if (op?.id !== message.id || op.commandJson === undefined) return null;
        delete op.commandJson;
        return { claimed: true };
      case 'save':
        if (op?.id !== message.id || op.commandJson !== undefined || op.resultJson !== undefined) return null;
        op.resultJson = message.resultJson;
        turn.poll?.();
        return { saved: true };
      case 'poll':
        return op?.id === message.id ? answer(op) : null;
    }
  }
}
