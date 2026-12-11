import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExtensionAPI, SessionStartEvent, ExtensionContext } from '@earendil-works/pi-coding-agent';

// Only the two supported signed adapters need this bridge. Their bytes and
// fact binding stay intact; the current adapter already defers Web binding.
const hashes: Record<string, string> = {
  v196: '022e0ccae29f5235e4931829802e5656432111efe83f4c0c07b2cf22f1ca6a75',
  v197: 'd6e0420a7a73120a48a457f38bce4a941a4c658fb7799ed89f8785f875735395',
};

export default async function legacyHermesForeground(pi: ExtensionAPI): Promise<void> {
  if (process.env.CODEFLARE_HERMES_PERSISTENCE !== 'legacy') return;
  const sessionId = process.env.SESSION_ID;
  if (!sessionId || !/^[a-z0-9]{8,24}$/.test(sessionId)) return;
  const attach = async (target: ExtensionAPI) => {
    const ready = join(process.env.CODEFLARE_RUNTIME_ROOT || '/run/codeflare', 'sync', 'hermes-ready');
    const entry = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi/agent'), 'extensions/hermes-memory-runtime.ts');
    const layout = readFileSync(ready, 'utf8').match(/^((?:v196|v197)):([a-z0-9]+)\n$/);
    if (!layout || layout[2] !== sessionId || createHash('sha256').update(readFileSync(entry)).digest('hex') !== hashes[layout[1]]) {
      throw new Error('Legacy Hermes adapter is not admitted');
    }
    const { default: adapter } = await import(pathToFileURL(entry).href);
    await adapter(target);
  };
  if (process.env.CODEFLARE_PI_WEB_DAEMON !== '1') {
    await attach(pi);
    return;
  }
  const stop = pi.on('session_start', async (event, ctx) => {
    const parent = ctx.sessionManager.getHeader()?.parentSession;
    if (ctx.mode !== 'rpc' || (typeof parent === 'string' && parent.length > 0)) return;
    stop();
    const startup: Array<(event: SessionStartEvent, ctx: ExtensionContext) => unknown> = [];
    let binding = true;
    await attach({ ...pi, on: ((name, handler) => {
      if (binding && name === 'session_start') startup.push(handler);
      return pi.on(name, handler);
    }) as ExtensionAPI['on'] });
    binding = false;
    // Pi snapshots handlers before dispatch, so these are new handlers only.
    for (const handler of startup) await handler(event, ctx);
  });
}
