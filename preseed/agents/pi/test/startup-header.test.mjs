import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VERSION } from '@earendil-works/pi-coding-agent';
import { Loader, stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { build } from 'esbuild';

const agent = fileURLToPath(new URL('../', import.meta.url));

async function terminal(t, { mode = 'tui' } = {}) {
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
    footerSegments: { cwd: false, hostname: false, gitBranch: false, gitStatus: false, runtime: false,
      context: true, contextBar: true, tokens: false, cost: false, liveTps: false } }));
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
  let header, footer, editor, indicator, usageReads = 0;
  let usage = { percent: 25, tokens: 25000, contextWindow: 100000 };
  const theme = { fg: (_color, text) => `\x1b[36m${text}\x1b[39m`, bold: text => text };
  const ctx = { mode, hasUI: true, cwd: dir,
    model: { id: 'fixture-model', api: 'openai-responses', contextWindow: 100000 },
    sessionManager: { getCwd: () => dir, getSessionId: () => 'same-session', getLeafId: () => 'same-leaf',
      getEntries: () => [], getSessionName: () => undefined },
    getContextUsage() { usageReads++; return usage; },
    ui: {
      theme,
      setHeader: factory => { header = factory?.(); },
      setFooter: factory => { footer?.dispose(); footer = factory?.({ requestRender() {} }, theme, {
        onBranchChange: () => () => {}, getExtensionStatuses: () => new Map([['repo', 'codeflare:develop']]),
      }); },
      getEditorComponent: () => editor,
      setEditorComponent: factory => { editor = factory; },
      setWorkingIndicator: options => { indicator = options; },
    },
  };
  function emit(type, details = {}) { return handlers.get(type)({ type, ...details }, ctx); }
  // This fixture does not own the invoking terminal or its Classic theme signal.
  const terminalId = process.env.TERMINAL_ID;
  delete process.env.TERMINAL_ID;
  t.after(async () => {
    try { await emit('session_shutdown'); }
    finally { if (terminalId !== undefined) process.env.TERMINAL_ID = terminalId; }
  });
  await emit('session_start');
  return { header, footer, indicator, emit, ctx, usageReads: () => usageReads,
    setUsage(value) { usage = value; } };
}

test('REQ-AGENT-221 AC6: renders the branded Open TUI header at narrow and wide widths', async t => {
  const { header } = await terminal(t);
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

test('REQ-AGENT-056 AC5: keeps Pi’s default working spinner in Code', async t => {
  await t.test('Code', async t => {
    const { indicator, emit, footer } = await terminal(t);
    const text = () => footer.render(80).map(stripTerminalSequences).join('\n');
    t.mock.timers.enable({ apis: ['setInterval'] });
    await emit('agent_start');
    const loader = new Loader({ requestRender() {} }, s => s, s => s, 'Working', indicator);
    t.after(() => loader.stop());
    const frame = () => stripTerminalSequences(loader.render(80).join('')).trim();
    const first = frame();
    assert.match(first, /^\p{Script=Braille} Working$/u);
    t.mock.timers.tick(100);
    assert.notEqual(frame(), first);
    assert.match(text(), /working.*\ds/);
    await emit('agent_end');
    assert.match(text(), /done.*\ds/);
  });
  await t.test('RPC', async t => {
    const { indicator, footer } = await terminal(t, { mode: 'rpc' });
    assert.equal(indicator, undefined);
    assert.equal(footer, undefined);
  });
});

test('REQ-AGENT-056 AC6: stock footer reuses unchanged context and refreshes the bar on actual changes', async t => {
  const { footer, usageReads, setUsage, emit, ctx } = await terminal(t);
  const draw = (width = 80) => footer.render(width).map(stripTerminalSequences).join('\n');
  const before = usageReads();
  const first = draw();
  assert.match(first, /\[.+\].*25\.0%/);
  assert.match(first, /codeflare:develop/);
  for (let i = 0; i < 50; i++) assert.match(draw(i % 2 ? 80 : 20), /25\.0%/);
  assert.equal(usageReads() - before, 1, 'repaints and width changes reuse one physical-model reading');
  ctx.sessionManager.getLeafId = () => 'new-leaf';
  setUsage({ percent: 75, tokens: 75000, contextWindow: 100000 });
  const second = draw();
  assert.match(second, /\[.+\].*75\.0%/);
  assert.notEqual(first.match(/\[.+?\]/)?.[0], second.match(/\[.+?\]/)?.[0]);
  setUsage(undefined);
  await emit('session_compact');
  assert.doesNotMatch(draw(), /75\.0%/);
  setUsage({ percent: 50, tokens: 50000, contextWindow: 100000 });
  await emit('session_tree');
  assert.match(draw(20), /50\.0%/);
  ctx.model.contextWindow = 200000;
  setUsage({ percent: 25, tokens: 50000, contextWindow: 200000 });
  assert.match(draw(), /25\.0%/);
  ctx.model = { ...ctx.model, api: 'pi-virtual' };
  assert.match(draw(), /25\.0%/);
  setUsage({ percent: 10, tokens: 50000, contextWindow: 500000 });
  assert.match(draw(), /10\.0%/, 'virtual routing can change without advancing the leaf');
});
