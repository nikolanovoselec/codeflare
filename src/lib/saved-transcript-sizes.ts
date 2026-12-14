import { piTranscriptId, resolveTranscriptBinding, transcriptAgent, type TranscriptSource } from '../../host/src/transcript-binding';
import type { Env } from '../types';
import { getDefaultTabConfig } from './agent-config';
import { readBoundedResponse } from './bounded-stream';
import { createR2Client, getR2Url, parseListObjectsXml } from './r2-client';
import { getR2Config } from './r2-config';
import { getRegimeState, resolveReadRegime } from './r2-regime-state';
import { getSseHeaders } from './r2-sse';
import type { D1Session } from './session-repository';

// Catalog only, never status polling. The owner shares one Pi directory; a
// partial listing cannot prove an ID unique. Neither size nor binding misses
// should deny access to the rest of the catalog.
const BUDGET_MS = 1500;
const MAX_SESSIONS = 20;
const MAX_REQUESTS = 40;
const CONCURRENCY = 4;
const MAX_PAGES = 4;
const home = '/home/user';

async function collect(env: Env, owner: string, sources: TranscriptSource[], signal: AbortSignal, sizes: Map<string, number>) {
  const client = createR2Client(env);
  const [{ endpoint }, state] = await Promise.all([
    // Use configured storage only, never discover accounts or mutate setup on a read.
    getR2Config({ R2_ACCOUNT_ID: env.R2_ACCOUNT_ID, R2_ENDPOINT: env.R2_ENDPOINT, KV: env.KV, CLOUDFLARE_API_TOKEN: '' }),
    getRegimeState(env, owner),
  ]);
  const { primary, fallback } = resolveReadRegime(state);
  let requests = 0;
  async function request(url: string, method: 'GET' | 'HEAD', headers?: Record<string, string>) {
    if (signal.aborted || ++requests > MAX_REQUESTS) throw new Error('Metadata budget exhausted');
    const signed = await client.sign(url, { method, headers });
    return fetch(signed, { signal, redirect: 'error' });
  }
  async function object(key: string, method: 'GET' | 'HEAD') {
    const url = getR2Url(endpoint, owner, key);
    let response = await request(url, method, getSseHeaders(env, primary));
    if (env.ENCRYPTION_KEY && (response.status === 400 || response.status === 403)) {
      void response.body?.cancel().catch(() => undefined);
      response = await request(url, method, getSseHeaders(env, fallback));
    }
    if (response.status === 200) return response;
    void response.body?.cancel().catch(() => undefined);
    if (response.status !== 404) throw new Error('Metadata unavailable');
  }
  const text = async (response: Response, limit: number) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
    await readBoundedResponse(response, limit, 'Session metadata', signal));
  async function readBinding(key: string, limit: number) {
    const response = await object(key, 'GET');
    if (response) return text(response, limit);
  }
  async function listPi(prefix: string) {
    const url = new URL(getR2Url(endpoint, owner));
    url.searchParams.set('list-type', '2');
    url.searchParams.set('max-keys', '1000');
    url.searchParams.set('prefix', prefix);
    const index = new Map<string, number | undefined>();
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await request(url.href, 'GET');
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => undefined);
        return;
      }
      const result = parseListObjectsXml(await text(response, 1024 * 1024), true);
      for (const { key, size } of result.objects) {
        if (!key.startsWith(prefix)) return;
        const id = piTranscriptId(key.slice(prefix.length));
        if (id) index.set(id, index.has(id) ? undefined : size);
      }
      if (!result.isTruncated) return index;
      if (!result.nextContinuationToken) return;
      url.searchParams.set('continuation-token', result.nextContinuationToken);
    }
  }
  let piIndex: ReturnType<typeof listPi> | undefined;
  const pending = sources.values();
  async function sample() {
    for (const source of pending) {
      if (signal.aborted) return;
      try {
        const binding = await resolveTranscriptBinding(source, readBinding);
        if (!binding) continue;
        let size: number | undefined;
        if ('piId' in binding) {
          piIndex ??= listPi(`${binding.directory}/`);
          size = (await piIndex)?.get(binding.piId);
        } else {
          const response = await object(`${binding.directory}/${binding.file}`, 'HEAD');
          const length = response?.headers.get('Content-Length');
          if (length && /^\d+$/.test(length)) size = Number(length);
        }
        if (!signal.aborted && size !== undefined && Number.isSafeInteger(size) && size >= 0) sizes.set(source.sessionId, size);
      } catch { /* Optional metadata; no paths, IDs or provider errors in logs. */ }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, sample));
}

export async function savedTranscriptSizes(env: Env, owner: string, sessions: D1Session[]) {
  const sizes = new Map<string, number>();
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return sizes;
  const missing: TranscriptSource[] = [];
  const sampled: TranscriptSource[] = [];
  for (const session of sessions) {
    if (session.ownerKey !== owner || session.workspace !== 'terminal'
      || !(session.lifecycleState === 'stopped' || (session.lifecycleState === 'running' && session.transcriptBytes === undefined))) continue;
    const type = session.agentType ?? 'claude-code';
    if (!session.tabConfig && type !== 'pi' && type !== 'claude-code') continue;
    const agent = transcriptAgent(session.tabConfig ?? getDefaultTabConfig(type, session.terminalMode));
    if (!agent) continue;
    const queue = session.transcriptBytes === undefined ? missing : sampled;
    queue.push({ agent, home, cwd: `${home}/workspace`, mode: session.terminalMode, sessionId: session.sessionId });
  }
  if (!missing.length && !sampled.length) return sizes;
  // Vary the start on each catalog read, including when all previous lookups
  // failed. Give missing sizes priority but allow stopped sizes to refresh
  // even when unavailable bindings would otherwise consume the entire budget.
  const sources: TranscriptSource[] = [];
  const missingStart = Math.floor(Math.random() * missing.length);
  const sampledStart = Math.floor(Math.random() * sampled.length);
  let m = 0, s = 0;
  while (sources.length < MAX_SESSIONS && (m < missing.length || s < sampled.length)) {
    if (s < sampled.length && (m === missing.length || sources.length % CONCURRENCY === CONCURRENCY - 1)) {
      sources.push(sampled[(sampledStart + s++) % sampled.length]);
    } else {
      sources.push(missing[(missingStart + m++) % missing.length]);
    }
  }
  const signal = AbortSignal.timeout(BUDGET_MS);
  await Promise.race([
    collect(env, owner, sources, signal, sizes).catch(() => undefined),
    new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })),
  ]);
  return sizes;
}
