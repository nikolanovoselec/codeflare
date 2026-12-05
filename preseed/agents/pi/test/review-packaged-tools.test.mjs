import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const piRoot = process.env.CODEFLARE_PI_PACKAGE_ROOT
  ?? dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));
const { DefaultResourceLoader } = await import(pathToFileURL(join(piRoot, 'dist/index.js')).href);

test('the materialized Pi seed registers one triage tool in each shipped mode', async t => {
  const seed = process.env.CODEFLARE_PI_REVIEW_SEED_ROOT;
  assert.ok(seed, 'materialize the shipped seed before running this check');
  const cwd = await mkdtemp(join(tmpdir(), 'pi-review-tools-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const mode of ['default', 'advanced']) {
    const agentDir = join(seed, mode, '.pi/agent');
    const loader = new DefaultResourceLoader({ cwd, agentDir, noPromptTemplates: true, noThemes: true });
    await loader.reload();
    const { extensions, errors } = loader.getExtensions();
    assert.deepEqual(errors.filter(error => error.error.includes('submit_review_triage')), [], mode);
    const definitions = extensions.flatMap(extension => [...extension.tools.values()].map(tool => tool.definition));
    assert.equal(definitions.filter(tool => tool.name === 'submit_review_triage').length, 1, mode);
  }
});
