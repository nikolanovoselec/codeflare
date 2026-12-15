import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

test('a genuine reopen of A gets a new baseline even when B never reports', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'cf-handover-baseline-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let opening = 'first-A';
  let admitsBaseline = true;
  let current = { generation: 1, id: 'pi-A', instance: '07c848ab-44f2-4e16-bc21-3a4b9b81a2bf' };
  const handover = createPiWebTranscriptHandover({ cwd, verifyNativeHandoverWriter: source => {
    assert.deepEqual(source, current);
    return 'chat';
  }, nativeHandoverOpening: () => ({ key: opening, capture: admitsBaseline }) }, () => assert.fail('unexpected offer'), () => assert.fail('unexpected switch'));
  const observe = oldest => handover.request({ op: 'next-clone', writer: current, openedOldest: oldest }, process.pid);
  const first = '2026-12-09T08:00:00.000Z';
  const reopened = '2026-12-09T09:00:00.000Z';
  const later = '2026-12-09T10:00:00.000Z';
  assert.equal((await observe(first)).oldest, first);
  opening = 'B';
  current = { ...current, id: 'pi-B' };
  opening = 'second-A';
  current = { ...current, id: 'pi-A', instance: '22063fb2-5168-43b6-afa3-119e3a8179e9' };
  assert.equal((await observe(reopened)).oldest, reopened);
  assert.equal((await observe(later)).oldest, reopened);
  admitsBaseline = false;
  current = { ...current, instance: '20cc7d52-2635-4fad-9d8f-da5b8f5af67d' };
  assert.equal((await observe(later)).oldest, reopened, 'alternate surface keeps the native-open baseline');
  opening = 'third-A';
  assert.equal((await observe(later)).oldest, undefined, 'an unobserved native open is never reconstructed from another surface');
});

test('Git handover offers only to a current writer and consumes consent before the existing switch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cf-handover-ingress-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'workspace');
  const repo = join(cwd, 'clone');
  await mkdir(repo, { recursive: true });
  const path = join(dir, 'attention.sock');
  let current = { generation: 1, id: 'pi-session', instance: '07c848ab-44f2-4e16-bc21-3a4b9b81a2bf' };
  const verify = (writer, peer = process.pid) => {
    if (peer !== process.pid) throw new Error('not the dialog owner');
    if (JSON.stringify(writer) !== JSON.stringify(current)) throw new Error('writer changed');
    return 'terminal';
  };
  let prepared, installAfterRelease, installed = false;
  const slow = Promise.withResolvers();
  let changed = false;
  const runtime = {
    cwd, verifyNativeHandoverWriter: verify, nativeHandoverOpening: () => ({ key: 'initial', capture: true }),
    async rebindNativeTranscript(source, install) {
      verify(source);
      installAfterRelease = install;
      return { phase: 'complete' };
    },
  };
  const handover = createPiWebTranscriptHandover(runtime, async value => {
    if (value.id === 'slow-local') await slow.promise;
    if (value.id === 'changed-local') throw new Error('Local transcript changed');
    prepared = value;
    return Object.assign(() => { installed = true; return { path: '/saved.jsonl', id: value.id, cwd }; }, { validate() { if (changed) throw new Error('stale comparison'); } });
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
    assert.equal(await request({ op: 'next-clone', openedOldest: stamp }), null, 'prewarmed Terminal must not display a clone offer');
    handover.terminalOpened();
    assert.deepEqual(await request({ op: 'next-clone', openedOldest: lateStamp }), { path: repo, oldest: stamp });
    assert.deepEqual(await request({ op: 'next-clone', openedOldest: lateStamp }), { oldest: stamp });
    const candidate = { op: 'offer-clone', action: 'replace-local', id: 'pi-session', repo, blob: 'f'.repeat(40), comparedStamp: '1:2:3:4:5', leaf: 'local' };
    assert.equal(await request({ ...candidate, op: 'resume-clone' }), null, 'an unsolicited replacement never stops the writer');
    assert.equal(await request({ ...candidate, repo: dir }), null);
    assert.equal(prepared, undefined);
    assert.equal(await request({ ...candidate, id: 'changed-local' }), false, 'a stale comparison is a definitive rejection, not a lost reply');
    const delayed = { ...candidate, id: 'slow-local' };
    try {
      assert.deepEqual(await request(delayed), { pending: true });
      await new Promise(resolve => setTimeout(resolve, 1100));
      assert.deepEqual(await request(delayed), { pending: true });
    } finally { slow.resolve(); }
    const ready = await request(delayed);
    assert.match(ready, /^[a-f0-9-]{36}$/);
    assert.equal(await request(delayed), ready, 'a lost ready reply recovers the same single-use offer');
    assert.equal(await request({ op: 'decline-clone', token: ready }), null);
    assert.equal(await request({ op: 'resume-clone', token: ready }), null);
    const invalidated = await request(delayed);
    changed = true;
    assert.equal(await request(delayed), false, 'a stale comparison cannot recover a token');
    changed = false;
    assert.equal(await request({ op: 'resume-clone', token: invalidated }), null);
    const superseded = await request(delayed);
    assert.notEqual(superseded, ready);
    const stale = await request(candidate);
    assert.equal(await request({ op: 'resume-clone', token: superseded }), null);
    const previous = current;
    current = { ...current, instance: '22063fb2-5168-43b6-afa3-119e3a8179e9' };
    assert.equal(await request({ op: 'resume-clone', token: stale }, previous), null);
    assert.equal(await request({ op: 'resume-clone', token: stale }), null);
    const declined = await request(candidate);
    assert.equal(await request({ op: 'decline-clone', token: declined }), null);
    assert.equal(await request({ op: 'resume-clone', token: declined }), null);
    const token = await request(candidate);
    assert.match(token, /^[a-f0-9-]{36}$/);
    const { stdout } = await promisify(execFile)(process.execPath, ['-e', `
      const client = require('node:net').createConnection(process.argv[1]);
      client.on('connect', () => client.end(process.argv[2]));
      client.on('data', chunk => process.stdout.write(chunk));
    `, path, JSON.stringify({ op: 'resume-clone', token, writer: current })]);
    assert.equal(stdout, 'null', 'another process cannot act as the native dialog owner');
    assert.equal(await request({ op: 'resume-clone', token }), true);
    assert.equal(await request({ op: 'resume-clone', token }), null, 'only one acceptance per offer');
    assert.deepEqual(prepared, { action: candidate.action, id: candidate.id, repo, blob: candidate.blob, comparedStamp: candidate.comparedStamp, leaf: candidate.leaf });
    assert.equal(installed, false, 'no installation until the coordinator invokes the post-release callback');
    assert.deepEqual(await installAfterRelease(), { path: '/saved.jsonl', id: candidate.id, cwd });
    assert.equal(installed, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
