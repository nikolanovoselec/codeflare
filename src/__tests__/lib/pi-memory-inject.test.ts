import { expect, it, vi } from 'vitest';
import memoryInject from '../../../preseed/agents/pi/extensions/memory-inject';

// Model a populated unified graph without touching a user's actual store.
const access = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const graph = JSON.stringify({ nodes: [{ label: 'Vault prior decision' }] });
  return {
    ...fs,
    existsSync: () => false,
    statSync: (path: string) => { access.push(path); return { size: graph.length }; },
    readFileSync: (path: string) => { access.push(path); return graph; },
    mkdirSync: (path: string) => { access.push(path); },
  };
});

it('REQ-MEM-013: Pi leaves matching first and later prompts untouched without accessing graph storage', async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  memoryInject({ on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler) } as unknown as Parameters<typeof memoryInject>[0]);
  const ctx = { sessionManager: { getSessionId: () => 'session', getHeader: () => ({}) } };
  for (const prompt of ['Explain the Vault prior decision', 'What changed about this prior decision?']) {
    expect(await handlers.get('before_agent_start')?.({ prompt }, ctx)).toBeUndefined();
  }
  expect(access).toEqual([]);
});
