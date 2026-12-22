import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const guidance = [
  'Stop large writes. Check df -h and df -i before more downloads, copies or probes and after cleanup. Bound output.',
  'Use NODE_DISABLE_COMPILE_CACHE=1 only for disposable probes loading temporary SDK trees, never real warm checks.',
  'Use the owning tool to remove only verified inactive agent-owned scratch or disposable regenerable caches.',
  'No broad deletion or symlinks. Preserve active jobs, runtime and baked/SDK caches, Git, transcripts, recovery and user data.',
  'If ownership, inactivity or headroom is uncertain, ask before proceeding.',
].join(' ');

async function sample([label, path]: [string, string]) {
  try {
    const { blocks, bavail, bsize, files, ffree } = await fs.statfs(path, { bigint: true });
    const bytes = blocks > 0n && bavail * 20n <= blocks;
    const inodes = files > 0n && ffree * 20n <= files;
    return {
      recovered: blocks > 0n && bavail * 10n >= blocks && (files === 0n || ffree * 10n >= files),
      pressure: bytes || inodes ? `${label} (${[bytes && 'bytes', inodes && 'inodes'].filter(Boolean).join('+')}): `
        + `${bavail * bsize / 1048576n} MiB available` + (files > 0n ? `, ${ffree} inodes free` : '') : undefined,
    };
  } catch {
    // An unavailable mount proves neither pressure nor recovery. Keep sampling the others.
    return undefined;
  }
}

export default function diskPressure(pi: ExtensionAPI) {
  const customType = 'codeflare:disk-pressure';
  let dispose: (() => void) | undefined;
  // undefined leaves context untouched; null means all locations confirmed clear.
  let current: { content: string; timestamp: number } | null | undefined;
  // Compaction can drop the one alert while the same pressure episode continues.
  // Restore context beside the summary, never as a new turn or transcript entry.
  pi.on('context', ({ messages }) => {
    if (current === undefined) return;
    const summary = messages.findIndex(m => m.role === 'compactionSummary');
    if (summary < 0) return;
    if (current === null) {
      const filtered = messages.filter(m => m.role !== 'custom' || m.customType !== customType);
      if (filtered.length !== messages.length) return { messages: filtered };
      return;
    }
    const retained = messages.findLast(m => m.role === 'custom' && m.customType === customType);
    if (retained?.role === 'custom') {
      if (retained.content === current.content) return;
      const refreshed = { ...retained, content: current.content };
      return { messages: messages.map(m => m === retained ? refreshed : m) };
    }
    return { messages: [...messages.slice(0, summary + 1),
      { role: 'custom', customType, display: false, ...current }, ...messages.slice(summary + 1)] };
  });
  pi.on('session_shutdown', () => dispose?.());
  pi.on('session_start', (_, ctx) => {
    dispose?.();
    // User forks also have a parentSession. Only subagents register ask_parent.
    if (!ctx.sessionManager.getHeader() || pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    const file = ctx.sessionManager.getSessionFile();
    const sessions = file ? dirname(file) : ctx.sessionManager.getSessionDir();
    const paths: [string, string][] = [['workspace', ctx.cwd], ['temp', tmpdir()]];
    if (sessions) paths.push(['session', sessions]);
    let lastPressure: (string | null | undefined)[] = [];
    let stopped = false, sampling = false, alerted = false, warned = false;

    async function check() {
      if (stopped || sampling) return;
      sampling = true;
      try {
        const results = await Promise.all(paths.map(sample));
        if (stopped) return;
        if (results.every(result => result?.recovered)) alerted = warned = false;
        // A failed read can preserve that location's existing warning, not start one.
        lastPressure = results.map((result, i) => {
          if (result) return result.pressure ?? null;
          return alerted || lastPressure[i] === null ? lastPressure[i] : undefined;
        });
        const pressure = lastPressure.filter(Boolean);
        if (!pressure.length) {
          current = lastPressure.every(value => value === null) ? null : undefined;
          return;
        }
        const content = `Local disk pressure (>=95% used). ${pressure.join('; ')}. ${guidance}`;
        if (!alerted) {
          // Context only: no steer, follow-up or idle turn. Pi reports its own async persistence errors.
          await pi.sendMessage({ customType, display: false, content }, { triggerTurn: false });
          if (stopped) return;
          alerted = true;
        }
        current = { content, timestamp: Date.now() };
      } catch {
        if (stopped || warned) return;
        warned = true;
        const warning = 'Local disk pressure: agent alert failed. Pause large writes and check df -h and df -i.';
        try {
          if (ctx.hasUI) return ctx.ui.notify(warning, 'warning');
        } catch { /* UI disconnected; use stderr instead. */ }
        console.error(warning);
      } finally {
        sampling = false;
      }
    }

    const timer = setInterval(check, 30_000);
    timer.unref();
    dispose = () => { stopped = true; clearInterval(timer); current = undefined; dispose = undefined; };
    void check();
  });
}
