import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const piRoot = process.env.CODEFLARE_PI_PACKAGE_ROOT
  ?? dirname(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))));
const { DefaultResourceLoader } = await import(pathToFileURL(join(piRoot, 'dist/index.js')).href);

test('packed Pi prompt discovers one submit_review_triage owner without extension exclusions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pi-review-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  const cwd = join(root, 'checkout');
  await mkdir(cwd);
  await cp(new URL('../extensions/', import.meta.url), join(agentDir, 'extensions'), { recursive: true });
  await symlink(dirname(dirname(piRoot)), join(agentDir, 'node_modules'), 'dir');

  const loader = new DefaultResourceLoader({ cwd, agentDir, noPromptTemplates: true, noThemes: true });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  assert.deepEqual(errors.filter(error => error.error.includes('submit_review_triage')), []);
  const definitions = extensions.flatMap(extension => [...extension.tools.values()].map(tool => tool.definition));
  assert.equal(definitions.filter(tool => tool.name === 'submit_review_triage').length, 1);
});
