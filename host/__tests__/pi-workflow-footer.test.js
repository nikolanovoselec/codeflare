import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importPiExtension } from './fixtures/pi-extension-module.mjs';

const ciModules = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/', import.meta.url));
const modules = existsSync(ciModules) ? ciModules : '/opt/codeflare/pi-agent/npm/node_modules';

test('REQ-AGENT-267 AC4: unchanged branch tool completions avoid Git processes and a switch refreshes immediately', async t => {
  const { default: statusline } = await importPiExtension('local-statusline');
  const cwd = mkdtempSync(join(tmpdir(), 'footer-git-'));
  const log = join(cwd, 'git-trace');
  const env = { ...process.env };
  delete env.GIT_TRACE2_EVENT;
  const git = (...args) => execFileSync('git', args, { cwd, env });
  git('init', '-q', '-b', 'first');
  const prior = process.env.GIT_TRACE2_EVENT;
  process.env.GIT_TRACE2_EVENT = log;
  const handlers = new Map(), labels = [];
  const ctx = { cwd, mode: 'tui', hasUI: true, sessionManager: { getCwd: () => cwd },
    ui: { setStatus(_, label) { labels.push(label); } } };
  statusline({ events: new EventEmitter(), on: (name, handler) => handlers.set(name, handler) });
  t.after(() => {
    handlers.get('session_shutdown')();
    if (prior === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = prior;
    rmSync(cwd, { force: true, recursive: true });
  });
  const start = () => handlers.get('session_start')({}, ctx);
  const tool = () => handlers.get('tool_execution_end')({ toolName: 'ctx_execute' }, ctx);
  const expectBranch = async branch => {
    for (let i = 0; i < 100 && !labels.at(-1)?.endsWith(':' + branch); i++) await delay(10);
    assert.ok(labels.at(-1)?.endsWith(':' + branch), `expected ${branch} after tool`);
  };
  const launches = () => readFileSync(log, 'utf8').split('\n').filter(row => row.includes('"event":"start"')).length;
  start();
  await expectBranch('first');
  const baseline = launches();
  for (let i = 0; i < 8; i++) { tool(); await delay(15); }
  git('symbolic-ref', 'HEAD', 'refs/heads/second');
  tool();
  await expectBranch('second');
  assert.equal(labels.length, 2);
  assert.ok(launches() - baseline <= 1, `Git processes for 8 unchanged tools and a switch: ${launches() - baseline}`);
});

test('REQ-AGENT-056 AC8: native footer groups Goal, Loop and Validator before MCP', async t => {
  const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
  const { installFooter } = await createJiti(import.meta.url, { fsCache: false })
    .import(join(modules, 'pi-open-tui/extensions/open-tui/footer.ts'));
  const { default: statusline } = await importPiExtension('local-statusline');
  const events = new EventEmitter();
  const handlers = new Map();
  statusline({ events, on: (name, handler) => handlers.set(name, handler) });
  const statuses = new Map([['mcp', 'MCP: connected'], ['goal', 'goal - active 16h 31m']]);
  const session = { getCwd: () => '/', getSessionName: () => undefined, getLeafId: () => 'leaf', getEntries: () => [] };
  let footer;
  const ctx = { mode: 'tui', hasUI: true, cwd: '/', sessionManager: session, ui: {
    setStatus(key, label) { if (label) statuses.set(key, label); else statuses.delete(key); },
    setFooter(factory) {
      footer = factory({}, { fg: (_, text) => text }, {
        getExtensionStatuses: () => statuses, onBranchChange: () => () => {},
      });
    },
  } };
  installFooter(ctx, () => ({ git: {} }), () => ({ icons: { mode: 'ascii' }, footerSegments: { extensionStatuses: true } }),
    () => ({ model: 'test' }), { setRequestRender() {} });
  handlers.get('session_start')({}, ctx);
  t.after(() => { handlers.get('session_shutdown')(); footer.dispose(); });
  for (const [state, label] of [['paused', 'paused'], ['enabled', 'active']]) {
    events.emit('codeflare:workflow:validator', { session, state });
    events.emit('codeflare:workflow:loop', { session, state });
    const line = footer.render(120).join('\n');
    assert.ok(line.includes(`goal - active 16h 31m | loop - ${label} | validator - ${label} | MCP: connected`), line);
  }
});
