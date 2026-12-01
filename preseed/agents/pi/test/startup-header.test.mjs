import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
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
  await build({ entryPoints: { adapter, header: join(agent, 'node_modules/pi-open-tui/extensions/open-tui/header.ts') },
    outdir: dir, outExtension: { '.js': '.mjs' }, bundle: true, packages: 'external', platform: 'node', format: 'esm' });
  const { terminalContext } = await import(pathToFileURL(join(dir, 'adapter.mjs')).href);
  const { OpenTuiHeader } = await import(pathToFileURL(join(dir, 'header.mjs')).href);
  let header;
  const ctx = { cwd: dir, model: { id: 'fixture-model' }, ui: {
    theme: { fg: (_color, text) => `\x1b[36m${text}\x1b[39m`, bold: text => text },
    setHeader: factory => { header = factory(); },
  } };
  terminalContext(ctx).ui.setHeader(() => new OpenTuiHeader({ getCommands: () => [], getThinkingLevel: () => 'off' }, ctx));
  for (const width of [23, 24, 80]) {
    const lines = header.render(width);
    const title = stripTerminalSequences(lines[0]);
    assert.ok(title.includes(`CDFRL v${VERSION}`), `${width}: ${title}`);
    assert.ok(lines.every(line => visibleWidth(line) <= width));
    if (width >= 24) assert.ok(title.endsWith('╮'), `${width}: ${title}`);
  }
});
