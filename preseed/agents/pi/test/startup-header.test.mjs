import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VERSION } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { build } from 'esbuild';

const agent = fileURLToPath(new URL('../', import.meta.url));

test('REQ-AGENT-221 AC6: renders the branded Open TUI header at narrow and wide widths', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-startup-header-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(agent, 'node_modules'), join(dir, 'node_modules'), 'dir');
  // Use the installed package via the production relative npm/node_modules layout.
  mkdirSync(join(dir, 'runtime', 'npm'), { recursive: true });
  mkdirSync(join(dir, 'runtime', 'extensions'));
  symlinkSync(join(agent, 'node_modules'), join(dir, 'runtime', 'npm', 'node_modules'), 'dir');
  const adapter = join(dir, 'runtime', 'extensions', 'startup-header.ts');
  copyFileSync(join(agent, 'extensions', 'startup-header.ts'), adapter);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  writeFileSync(join(dir, 'open-tui.json'), JSON.stringify({ enabled: true, header: true,
    footerSegments: { gitBranch: false, gitStatus: false } }));
  const bundle = join(dir, 'adapter.mjs');
  await build({ entryPoints: [adapter], outfile: bundle, bundle: true,
    packages: 'external', platform: 'node', format: 'esm' });
  const { default: startHeader } = await import(pathToFileURL(bundle).href);
  const handlers = new Map();
  startHeader({
    events: new EventEmitter(),
    on: (event, handler) => handlers.set(event, handler),
    getCommands: () => [], getThinkingLevel: () => 'off',
    registerCommand() {}, registerToolRenderer() {}, registerMarkdownTransformer() {},
  });
  let header, editor;
  const ctx = { mode: 'tui', hasUI: true, cwd: dir, model: { id: 'fixture-model' }, ui: {
    theme: { fg: (_color, text) => `\x1b[36m${text}\x1b[39m`, bold: text => text },
    setHeader: factory => { header = factory?.(); },
    setFooter() {}, getEditorComponent: () => editor,
    setEditorComponent: factory => { editor = factory; },
  } };
  t.after(() => handlers.get('session_shutdown')({ type: 'session_shutdown' }, ctx));
  await handlers.get('session_start')({ type: 'session_start' }, ctx);
  assert.ok(header, 'foreground startup installs the header');
  for (const width of [23, 24, 80]) {
    const lines = header.render(width);
    const title = stripTerminalSequences(lines[0]);
    assert.ok(title.includes(`CODEFLARE v${VERSION}`), `${width}: ${title}`);
    assert.ok(lines.every(line => visibleWidth(line) <= width));
    if (width >= 24) {
      assert.ok(title.endsWith('╮'), `${width}: ${title}`);
      // Intentional four-row block-letter artwork; ignore the independent tips column.
      assert.deepEqual(lines.slice(3, 7).map(line => stripTerminalSequences(line).split('│')[1].trim()), [
        '███ ██  ███ █   ██',
        '█   █ █ █   █   █ █',
        '█   █ █ ██  █   ██',
        '███ ██  █   ███ █ █',
      ]);
    }
  }
});
