import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { listenForPiWebAttention } from '../src/pi-web-attention-ingress.ts';

test('Vibe attention admits fixed signals only for the current writable conversation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cf-attention-'));
  const path = join(dir, 'attention.sock');
  const events = [];
  let current = 'current-pi-id';
  const server = listenForPiWebAttention(path, () => current, kind => events.push(kind));
  try {
    await once(server, 'listening');
    async function send(payload) {
      const client = createConnection(path);
      await once(client, 'connect');
      const closed = once(client, 'close');
      client.end(payload);
      await closed;
    }
    await send('input-required current-pi-id');
    await send('goal-blocked current-pi-id');
    await send('input-required stale-pi-id');
    await send('task-completed current-pi-id');
    await send('goal-blocked current-pi-id private reason');
    await send('x'.repeat(1024));
    current = undefined;
    await send('input-required current-pi-id');
    assert.deepEqual(events, ['input-required', 'goal-blocked']);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
