import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

// Edit the shipped project, not the compiler or the host. A launch milestone
// uses another endpoint, source schema, validation rule and output identity.
function adapt(text) {
  return text.replaceAll('releases/latest', 'milestones/1')
    .replaceAll('draft: false, prerelease: false', "state: 'open', number: 1")
    .replaceAll('prerelease: true', "state: 'closed'")
    .replaceAll('draft: true', 'number: 2')
    .replaceAll('draft !== false || item.prerelease !== false', "state !== 'open' || item.number !== 1")
    .replaceAll('tag_name', 'title').replaceAll('item.body', 'item.description')
    .replaceAll('body: notes', 'description: notes')
    .replaceAll('latest stable release', 'open launch milestone #1')
    .replaceAll('Release', 'Milestone').replaceAll('release', 'milestone');
}

/** A clean directory with only portable material and four pinned Codeflare inputs.
 * No network, private repository, host checkout, install or spawned workflow. */
export async function materializeStarter(documents, mode, milestone = false, corrupt = '', local = false) {
  const root = await mkdtemp(join(tmpdir(), 'operator-authoring-'));
  const file = path => join(root, path);
  const load = path => import(/* @vite-ignore */ pathToFileURL(file(path)).href);
  try {
    const files = new Map();
    for (const page of ['references/contract.md', 'templates/release-brief.md']) {
      const doc = documents.find(d => d.modes.includes(mode) && d.key === `.pi/agent/skills/operator-authoring/${page}`);
      if (!doc) throw Error(`Missing ${mode} ${page}`);
      for (const [, path, body] of doc.content.matchAll(/^```\w+ file=([\w./-]+)\n([\s\S]*?)^```$/gm)) {
        if (files.has(path) || path.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Invalid template path');
        files.set(path, body);
      }
    }
    for (const path of ['README.md', 'package.json', 'operator-package.json', 'dispatcher.ts', 'src/app.ts', 'src/codeflare-dispatcher-v1.d.ts', 'test.mjs', 'package.mjs', '.github/workflows/release.yml']) {
      const source = files.get(path);
      if (!source) throw Error(`Missing starter file: ${path}`);
      await mkdir(dirname(file(path)), { recursive: true });
      const edit = milestone && ['src/app.ts', 'test.mjs', 'operator-package.json', 'package.json', 'README.md'].includes(path);
      await writeFile(file(path), edit ? adapt(source) : source);
    }
    const compiler = 'scripts/operator-package/';
    await mkdir(file(`compiler/${compiler}`), { recursive: true });
    for (const name of ['compiler.mjs', 'cli.mjs', 'dispatcher.ts', 'dispatcher-runtime.mjs']) {
      const bytes = await readFile(new URL(`../../../../${compiler}${name}`, import.meta.url));
      await writeFile(file(`compiler/${compiler}${name}`), corrupt === name ? 'changed' : bytes);
    }
    const packager = await load('package.mjs');
    const result = await packager.pack(local ? { origin: 'local', sourceCommit: 'a'.repeat(40) } : { repositoryId: 417, sourceCommit: 'a'.repeat(40),
      workflow: { id: 9, ref: 'refs/heads/main', runId: 701, runAttempt: 1 } });
    const { mainModule, modules } = result.bundle;
    const { verify, link } = await load('test.mjs');
    const linked = await link(modules[mainModule].js);
    await verify(linked.default);
    return { ...result, linked };
  } finally { await rm(root, { recursive: true, force: true }); }
}
