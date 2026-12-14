import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type { PiTranscript } from './pi-web-handoff.js';
import type { PiWebRuntime } from './pi-web-runtime.js';

type Source = { generation: number; id: string; instance: string };
type Action = 'import' | 'resume-local' | 'replace-local';
type Clone = { repo: string; blob: string; id: string; action: Action; comparedStamp: string; leaf: string | null };
type Installer = (() => PiTranscript) & { validate(): void };
type Prepare = (clone: Clone, active: boolean) => Promise<Installer>;

function writer(value: unknown): Source | undefined {
  if (!value || typeof value !== 'object') return;
  const { generation, id, instance } = value as Partial<Source>;
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1
    || typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)
    || typeof instance !== 'string' || !/^[a-f0-9-]{36}$/.test(instance)) return;
  return { generation, id, instance };
}

export function createCloneHandoverInbox(cwd: string) {
  const pending = new Set<string>();
  function repoPath(path: unknown): string | undefined {
    if (typeof path !== 'string' || path.length > 1024 || /[\x00-\x1f]/.test(path)) return;
    try {
      const canonical = realpathSync(path);
      const location = relative(cwd, canonical);
      if (canonical !== path || isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) return;
      return canonical;
    } catch { return; }
  }
  return {
    repoPath,
    enqueue(path: string) {
      const repo = repoPath(path);
      if (repo && pending.size < 8) pending.add(repo);
    },
    take() {
      const path = pending.values().next().value;
      if (path) pending.delete(path);
      return path;
    },
  };
}

/** Private in-memory delivery; a queued path is never authority to switch. */
export function createPiWebTranscriptHandover(
  runtime: Pick<PiWebRuntime, 'cwd' | 'verifyNativeHandoverWriter' | 'nativeHandoverOpening' | 'rebindNativeTranscript'>,
  prepare: Prepare, failed: () => void,
) {
  const inbox = createCloneHandoverInbox(runtime.cwd);
  // OPEN is a startup gate for this Host generation, not a per-writer gate.
  let terminalOpened = false;
  let baseline: { key: string; id: string; oldest?: string } | undefined;
  let preparing: { key: string; result: Promise<Installer | false>; expires: number } | undefined;
  let offer: { key: string; recoverUntil: number; token: string; source: Source; peer: number; expires: number; install: Installer } | undefined;
  return {
    enqueue: inbox.enqueue,
    terminalOpened() { terminalOpened = true; },
    async request(value: unknown, peer?: number): Promise<unknown> {
      if (peer === undefined || !value || typeof value !== 'object') return;
      const input = value as Partial<Clone> & { op?: unknown; writer?: unknown; openedOldest?: unknown; token?: unknown };
      const source = writer(input.writer);
      if (!source) return;
      const surface = runtime.verifyNativeHandoverWriter(source, peer);
      if (input.op === 'next-clone') {
        const opening = runtime.nativeHandoverOpening(surface);
        if (baseline?.key !== opening.key || baseline.id !== source.id) {
          const oldest = input.openedOldest;
          baseline = { key: opening.key, id: source.id };
          if (typeof oldest === 'string' && oldest.length <= 30 && Number.isFinite(Date.parse(oldest))
            && opening.capture) baseline.oldest = oldest;
        }
        // Capture the opening baseline immediately. Withhold the entire reply so
        // neither the queued path nor a direct native clone can start a dialog.
        if (surface === 'terminal' && !terminalOpened) return;
        return { path: inbox.take(), oldest: baseline.oldest };
      }
      if (surface === 'terminal' && !terminalOpened) return;
      if (input.op === 'offer-clone') {
        if (!['import', 'resume-local', 'replace-local'].includes(input.action ?? '')) return;
        const repo = inbox.repoPath(input.repo);
        if (!repo || typeof input.blob !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.blob)
          || typeof input.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.id)
          || (input.leaf !== null && (typeof input.leaf !== 'string' || input.leaf.length > 128))
          || typeof input.comparedStamp !== 'string' || !/^(?:\d+:\d+:\d+:\d+:\d+)?$/.test(input.comparedStamp)) return;
        // A saved branch scan can outlast the socket. Only the same verified
        // writer and comparison may collect it; never retry the consent step.
        const clone = { repo, blob: input.blob, id: input.id, action: input.action!, comparedStamp: input.comparedStamp, leaf: input.leaf };
        const key = JSON.stringify([peer, source, clone]);
        // A lost ready reply is still the same offer. Neither deadline moves.
        if (offer?.key === key && Date.now() < offer.recoverUntil) {
          try { offer.install.validate(); }
          catch { offer = undefined; return false; }
          return offer.token;
        }
        offer = undefined;
        const collecting = preparing?.key === key && preparing.expires > Date.now();
        if (!preparing || !collecting) {
          const result = prepare(clone, source.id === clone.id).catch(() => false as const);
          preparing = { key, result, expires: Date.now() + 30_000 };
          const expires = preparing.expires;
          setTimeout(() => {
            if (preparing?.expires === expires && preparing.key === key) preparing = undefined;
          }, 30_000).unref();
        }
        const attempt = preparing;
        const install = await Promise.race([attempt.result, delay(250, undefined, { ref: false })]);
        if (preparing !== attempt || attempt.expires <= Date.now()) return false;
        if (install === undefined) return { pending: true };
        preparing = undefined;
        if (!install) return false;
        if (collecting) {
          try { install.validate(); } catch { return false; }
        }
        runtime.verifyNativeHandoverWriter(source, peer);
        const token = randomUUID();
        offer = { key, recoverUntil: attempt.expires, token, peer, source, expires: Date.now() + 305_000, install };
        return token;
      }
      if ((input.op !== 'resume-clone' && input.op !== 'decline-clone') || !offer || input.token !== offer.token
        || offer.peer !== peer || offer.source.generation !== source.generation || offer.source.instance !== source.instance
        || offer.source.id !== source.id || offer.expires < Date.now()) return;
      const { install } = offer;
      offer = undefined;
      if (input.op === 'decline-clone') return;
      install.validate();
      // A stale request cannot stop the newer writer even when prepare took time.
      void runtime.rebindNativeTranscript(source, async () => {
        const target = install();
        baseline = undefined;
        return target;
      }).then(result => {
        if (result.phase !== 'complete') failed();
      }, failed);
      return true;
    },
  };
}

export function prepareNativeHandover(dir: string, cwd: string, modulePath: string): Prepare {
  return async ({ repo, blob, id, action, comparedStamp, leaf }, active) => {
    // The managed module is image-owned, not loaded from a checkout or synced profile.
    const handover = await import(pathToFileURL(modulePath).href);
    const saved = handover.readCloneHandover(repo);
    if (!saved || saved.id !== id || saved.blob !== blob) throw new Error('The approved Git transcript changed');
    // A replacement must not discard an unloaded winner. Recheck the saved
    // branch at the Host before authorizing a write, never by file or Git time.
    if (!active && action === 'replace-local') {
      const local = await handover.findLocalHandover(dir, id);
      if (!local || handover.decideTranscriptHandover(saved, { ...local.saved, active: false }) !== action) {
        throw new Error('Local Pi transcript selection changed');
      }
    }
    const install = handover.prepareHandoverTarget(saved, dir, cwd, action, comparedStamp, active ? leaf : undefined) as Installer;
    return Object.assign(() => install(), { validate() {
      if (handover.readCloneHandover(repo)?.blob !== blob) throw new Error('The approved Git transcript changed');
      install.validate();
    } });
  };
}
