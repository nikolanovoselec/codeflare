import type { Agent, Schedule } from 'agents';

type FacetPath = readonly Readonly<{ className: string; name: string }>[];
type Run = { generation: number; ownerPath: FacetPath; runId: string };
const RECOVER = 'recoverDispatcherFiber';

// The pinned child still speaks the pre-0.35 facet protocol. Only the child
// can recover a fiber. Its parent owns the SDK heartbeat and durable wakes.
export class DispatcherFacetLifecycle {
  readonly #host: Pick<Agent, 'keepAlive' | 'scheduler'>;
  #retiredThrough = 0;
  readonly #holds = new Map<string, { generation: number; dispose: () => void }>();

  constructor(host: Pick<Agent, 'keepAlive' | 'scheduler'>) {
    this.#host = host;
  }

  async acquire(generation: number): Promise<string> {
    if (generation <= this.#retiredThrough) throw new Error('Dispatcher generation retired');
    const token = crypto.randomUUID();
    const dispose = await this.#host.keepAlive();
    if (generation <= this.#retiredThrough) {
      dispose();
      throw new Error('Dispatcher generation retired');
    }
    this.#holds.set(token, { generation, dispose });
    return token;
  }

  release(generation: number, token: string): void {
    const hold = this.#holds.get(token);
    // Disposers belong to this isolate. A cold root has no old hold to close.
    if (hold?.generation !== generation) return;
    this.#holds.delete(token);
    hold.dispose();
  }

  async register(generation: number, ownerPath: FacetPath, runId: string): Promise<void> {
    // The SDK deduplicates by callback, interval and payload. The schedule is
    // the durable registration; there is no second index to reconcile.
    if (generation <= this.#retiredThrough) throw new Error('Dispatcher generation retired');
    const wake = await this.#host.scheduler.every(30, RECOVER, { generation, ownerPath, runId },
      { idempotent: true, retry: { maxAttempts: 1 } });
    if (generation <= this.#retiredThrough) {
      await this.#host.scheduler.cancel(wake.id);
      throw new Error('Dispatcher generation retired');
    }
  }

  async unregister(generation: number, runId: string): Promise<void> {
    await this.#cancel(generation, runId);
  }

  async retire(generation: number): Promise<void> {
    // A generation never reopens. Fence queued calls before the first await.
    this.#retiredThrough = Math.max(this.#retiredThrough, generation);
    for (const token of this.#holds.keys()) this.release(generation, token);
    await this.#cancel(generation);
  }

  async #cancel(generation: number, runId?: string): Promise<void> {
    for (const row of await this.#host.scheduler.list()) {
      if (row.callback !== RECOVER) continue;
      const run = row.payload as Run;
      if (run.generation === generation && (runId === undefined || run.runId === runId)) {
        await this.#host.scheduler.cancel(row.id);
      }
    }
  }

  async recover(wake: Schedule<unknown>, check: (generation: number, path: FacetPath) => Promise<number>): Promise<void> {
    const row = await this.#host.scheduler.get(wake.id);
    if (row?.callback !== RECOVER) return;
    const { generation, ownerPath } = row.payload as Run;
    if (await check(generation, ownerPath) === 0) await this.#host.scheduler.cancel(row.id);
  }
}
