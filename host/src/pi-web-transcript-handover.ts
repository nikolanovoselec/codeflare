import { realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PiTranscript } from './pi-web-handoff.js';
import type { PiWebRuntime } from './pi-web-runtime.js';

type Source = { generation: number; id: string; instance: string };
type Action = 'import' | 'resume-local' | 'replace-local';
type Clone = { repo: string; blob: string; id: string; action: Action };
type Prepare = (clone: Clone) => Promise<() => PiTranscript>;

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
  runtime: Pick<PiWebRuntime, 'cwd' | 'verifyNativeHandoverWriter' | 'permitsHandoverBaseline' | 'rebindNativeTranscript'>,
  prepare: Prepare, failed: () => void,
) {
  const inbox = createCloneHandoverInbox(runtime.cwd);
  let baseline: { id: string; oldest?: string } | undefined;
  return {
    enqueue: inbox.enqueue,
    async request(value: unknown): Promise<unknown> {
      if (!value || typeof value !== 'object') return;
      const input = value as Partial<Clone> & { op?: unknown; writer?: unknown; openedOldest?: unknown };
      const source = writer(input.writer);
      if (!source) return;
      runtime.verifyNativeHandoverWriter(source);
      if (input.op === 'next-clone') {
        if (baseline?.id !== source.id) {
          const oldest = input.openedOldest;
          baseline = { id: source.id };
          if (typeof oldest === 'string' && oldest.length <= 30 && Number.isFinite(Date.parse(oldest))
            && runtime.permitsHandoverBaseline(source)) baseline.oldest = oldest;
        }
        return { path: inbox.take(), oldest: baseline.oldest };
      }
      if (input.op !== 'resume-clone' || !['import', 'resume-local', 'replace-local'].includes(input.action ?? '')) return;
      const repo = inbox.repoPath(input.repo);
      if (!repo || typeof input.blob !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.blob)
        || typeof input.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.id)) return;
      const install = await prepare({ repo, blob: input.blob, id: input.id, action: input.action! });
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
  return async ({ repo, blob, id, action }) => {
    // The managed module is image-owned, not loaded from a checkout or synced profile.
    const handover = await import(pathToFileURL(modulePath).href);
    const saved = handover.readCloneHandover(repo);
    if (!saved || saved.id !== id || saved.blob !== blob) throw new Error('The approved Git transcript changed');
    if (action === 'resume-local') {
      const local = await handover.findLocalHandover(dir, id);
      if (!local) throw new Error('The saved Pi transcript no longer exists');
      return () => ({ id, path: local.path, cwd });
    }
    return handover.prepareImportedTranscript(saved, dir, cwd, action);
  };
}
