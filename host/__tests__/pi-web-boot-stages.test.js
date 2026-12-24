import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { observeStages } from '../../scripts/ci/pi-web-boot-stages.mjs';

test('offline startup probe measures elapsed stage time without changing module behavior', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'boot-stages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'fixture.mjs');
  writeFileSync(file, `const result = [];
result.push('before');
await new Promise(resolve => setTimeout(resolve, 30));
result.push('after');
export default result;
`);
  let timings;
  await observeStages(file, { setup: "result.push('before')", done: "result.push('after')" }, value => { timings = value; });
  const loaded = await import(pathToFileURL(file).href);
  assert.deepEqual(loaded.default, ['before', 'after']);
  assert.deepEqual(Object.keys(timings), ['setup']);
  assert.ok(timings.setup >= 20);
  await assert.rejects(observeStages(file, { missing: 'no matching step' }, () => {}), /missing/);
});
