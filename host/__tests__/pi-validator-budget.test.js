import assert from 'node:assert/strict';
import test from 'node:test';
import { create, done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

test('REQ-AGENT-347 AC1: even large manuals and tool results use one small assignment', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  await h.call({ ...done, status: 'in_progress' });
  const before = await h.list();
  const text = 'Escaped "🌐" \\ tab\t\n'.repeat(14000);
  await h.file('manual.md', text + 'User prompt uses alpha 0.5\n' + text, 'edit', 14001);
  await h.file('terminal.css', '.user { opacity: .5 }');
  await h.call({ command: 'verify 360px' }, { output: 'OUTPUT_SENTINEL'.repeat(30000) });
  await h.call(done);
  assert.equal(h.requests.length, 1);
  const { prompt } = h.requests[0];
  assert.ok(Buffer.byteLength(prompt) <= 16 * 1024);
  assert.match(prompt, /User prompt uses alpha 0.5/);
  assert.match(prompt, /opacity: .5/);
  assert.doesNotMatch(prompt, /OUTPUT_SENTINEL|verify 360px|receipt/);
  await h.settle(0, true);
  assert.deepEqual((await h.list())[0].metadata, before[0].metadata);
});

test('REQ-AGENT-347 AC1: an oversized intent stays locked and is not dispatched partially', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const description = '🌐'.repeat(5000);
  await h.call({ action: 'create', subject: 'Large task', description });
  await h.call({ ...done, status: 'in_progress' });
  await h.file('actual.txt', 'Current work');
  await h.call(done);
  assert.equal(h.launches.length, 0);
  assert.equal((await h.list())[0].description, description);
  assert.match(await h.call({ action: 'update', id: 1, description: 'Override' }, { allowBlock: true }), /policy/i);
});
