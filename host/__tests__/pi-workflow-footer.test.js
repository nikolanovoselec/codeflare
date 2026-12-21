import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importPiExtension } from './fixtures/pi-extension-module.mjs';

const ciModules = fileURLToPath(new URL('../../preseed/agents/pi/node_modules/', import.meta.url));
const modules = existsSync(ciModules) ? ciModules : '/opt/codeflare/pi-agent/npm/node_modules';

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
