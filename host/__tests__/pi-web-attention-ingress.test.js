import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { listenForPiWebAttention } from '../src/pi-web-attention-ingress.ts';
import { createPiWebTranscriptHandover } from '../src/pi-web-transcript-handover.ts';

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

test('Git handover offers only to a current writer and consumes consent before the existing switch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cf-handover-ingress-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'workspace');
  const repo = join(cwd, 'clone');
  await mkdir(repo, { recursive: true });
  const path = join(dir, 'attention.sock');
  let current = { generation: 1, id: 'pi-session', instance: '07c848ab-44f2-4e16-bc21-3a4b9b81a2bf' };
  const verify = writer => {
    if (JSON.stringify(writer) !== JSON.stringify(current)) throw new Error('writer changed');
    return 'terminal';
  };
  let prepared, installAfterRelease, installed = false;
  const runtime = {
    cwd, verifyNativeHandoverWriter: verify, permitsHandoverBaseline: () => true,
    async rebindNativeTranscript(source, install) {
      verify(source);
      installAfterRelease = install;
      return { phase: 'complete' };
    },
  };
  const handover = createPiWebTranscriptHandover(runtime, async value => {
    prepared = value;
    return () => { installed = true; return { path: '/saved.jsonl', id: value.id, cwd }; };
  }, () => assert.fail('Unexpected handover failure'));
  handover.enqueue(repo);
  handover.enqueue(dir);
  const server = listenForPiWebAttention(path, () => undefined, () => {}, handover.request);
  try {
    await once(server, 'listening');
    async function request(values, writer = current) {
      const client = createConnection(path);
      await once(client, 'connect');
      const data = [];
      client.setEncoding('utf8');
      client.on('data', chunk => data.push(chunk));
      const closed = once(client, 'close');
      client.end(JSON.stringify({ writer, ...values }));
      await closed;
      return JSON.parse(data.join(''));
    }
    const stamp = '2026-12-09T08:00:00.000Z';
    const lateStamp = '2026-12-09T10:00:00.000Z';
    assert.equal(await request({ op: 'next-clone' }, { ...current, generation: 2 }), null);
    assert.deepEqual(await request({ op: 'next-clone', openedOldest: stamp }), { path: repo, oldest: stamp });
    assert.deepEqual(await request({ op: 'next-clone', openedOldest: lateStamp }), { oldest: stamp });
    const approve = { op: 'resume-clone', action: 'replace-local', id: 'pi-session', repo, blob: 'f'.repeat(40) };
    const previous = current;
    current = { ...current, instance: '22063fb2-5168-43b6-afa3-119e3a8179e9' };
    assert.equal(await request(approve, previous), null);
    assert.equal(await request({ ...approve, repo: dir }), null);
    assert.equal(prepared, undefined);
    assert.equal(await request(approve), true);
    assert.deepEqual(prepared, { action: approve.action, id: approve.id, repo, blob: approve.blob });
    assert.equal(installed, false, 'no installation until the coordinator invokes the post-release callback');
    assert.deepEqual(await installAfterRelease(), { path: '/saved.jsonl', id: approve.id, cwd });
    assert.equal(installed, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
