import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importPiExtension } from './fixtures/pi-extension-module.mjs';

const { registerMemoryVault } = await importPiExtension('memory-vault');
const limit = 50_000_000;

function watchdog(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = fs.mkdtempSync(join(tmpdir(), 'pi-size-watch-'));
  const file = join(root, 'session.jsonl');
  const header = { type: 'session', id: 'live', version: 3 };
  const start = `${JSON.stringify(header)}\n`;
  fs.writeFileSync(file, start);
  function resize(bytes) {
    fs.writeFileSync(file, start);
    const line = JSON.stringify({ type: 'custom', id: 'large', customType: 'padding', data: '' });
    const padding = bytes - start.length - line.length - 1;
    if (padding < 0) return;
    fs.appendFileSync(file, line.slice(0, -2));
    const part = Buffer.alloc(1_000_000, 'x');
    for (let left = padding; left > 0; left -= part.length) fs.appendFileSync(file, part.subarray(0, left));
    fs.appendFileSync(file, '"}\n');
    assert.equal(fs.statSync(file).size, bytes);
  }
  const paths = { vaultRoot: join(root, 'Vault'), cacheDir: join(root, 'cache'), memoryCounterDir: join(root, 'counters'),
    memoryPromptFile: join(root, 'memory.md'), vaultPromptFile: join(root, 'vault.md'), vaultManifestFile: join(root, 'manifest.json'),
    vaultInitializationFile: join(root, 'initialized'), vaultMarkerFile: join(root, 'marker') };
  const ctx = { sessionManager: { getSessionId: () => header.id, getSessionFile: () => file, getHeader: () => header,
    getBranch: () => [], getEntries: () => [], getLeafId: () => 'leaf' } };
  const handlers = new Map(), sent = [], tools = new Map();
  registerMemoryVault({ on(name, fn) { handlers.set(name, fn); }, registerTool(tool) { tools.set(tool.name, tool); },
    getAllTools: () => [{ name: 'subagent' }], getActiveTools: () => [], setActiveTools() {},
    sendMessage(message, options) { sent.push({ message, options }); } }, { paths, now: Date.now });
  const emit = (event, data = {}) => handlers.get(event)?.(data, ctx);
  const tick = () => t.mock.timers.tick(5_000);
  t.after(() => { emit('session_shutdown'); fs.rmSync(root, { recursive: true, force: true }); });
  const launches = () => sent.filter(({ message }) => message.customType === 'background-extraction-launch');
  return { file, ctx, header, emit, tick, resize, launches, tools };
}

test('REQ-MEM-028 AC1: size watchdog steers one trim at exactly 50 MB without prompts or settlement', t => {
  const f = watchdog(t);
  f.emit('session_start');
  f.resize(limit - 1);
  f.tick();
  assert.deepEqual(f.launches(), []);
  fs.appendFileSync(f.file, '\n');
  f.tick(); f.tick();
  assert.equal(f.launches().length, 1);
  const [{ message, options }] = f.launches();
  assert.deepEqual(options, { deliverAs: 'steer', triggerTurn: true });
  assert.deepEqual(message.details.items.map(i => [i.jobType, i.reminder]), [['transcript-trim', 0]]);
  assert.equal(message.details.items[0].request.run_in_background, true);
  assert.equal(fs.statSync(f.file).size, limit, 'scheduling does not replace the file');
});

test('REQ-MEM-028 AC1: size watchdog accepts an oversized resume, never a child, stale owner or shutdown', t => {
  const f = watchdog(t);
  f.resize(limit + 1);
  f.header.parentSession = 'other';
  f.emit('session_start'); f.tick();
  delete f.header.parentSession;
  f.emit('session_start'); f.header.id = 'foreign'; f.tick();
  f.header.id = 'live'; f.emit('session_before_switch'); f.emit('session_shutdown'); f.tick();
  assert.equal(f.launches().length, 0);
  f.emit('session_start', { reason: 'resume' }); f.tick();
  assert.equal(f.launches().length, 1);
  f.emit('session_shutdown'); f.tick();
  assert.equal(f.launches().length, 1);
});

test('REQ-MEM-028 AC1/2: when the native header throws, only a matching persisted parent can launch', t => {
  const f = watchdog(t);
  f.emit('session_start');
  f.ctx.sessionManager.getHeader = () => { throw new Error('unavailable'); };
  f.resize(limit);
  const fd = fs.openSync(f.file, 'r+');
  try { fs.writeSync(fd, JSON.stringify({ ...f.header, id: 'else' }), 0); } finally { fs.closeSync(fd); }
  f.tick();
  assert.equal(f.launches().length, 0);
  f.resize(100); f.tick();
  f.resize(limit); f.tick(); f.tick();
  assert.equal(f.launches().length, 1);
});

for (const transition of ['switch', 'fork']) {
  test(`REQ-MEM-028 AC1: cancelled ${transition} keeps the original parent armed without reviving cancelled delivery`, t => {
    const f = watchdog(t);
    f.emit('session_start');
    f.emit(`session_before_${transition}`); // cancelled: no shutdown or replacement
    f.resize(limit);
    f.tick(); f.tick();
    assert.equal(f.launches().length, 1);
    f.emit(`session_before_${transition}`);
    f.tick();
    f.emit('turn_end', { message: { role: 'assistant', stopReason: 'toolUse' } });
    assert.equal(f.launches().length, 1, 'same crossing must not create another request');
    fs.truncateSync(f.file, limit - 1);
    f.tick();
    fs.appendFileSync(f.file, '\n');
    f.emit('turn_end', { message: { role: 'assistant', stopReason: 'toolUse' } });
    f.tick();
    assert.equal(f.launches().length, 2, 'next crossing remains observable');
    f.emit('session_start', { reason: 'resume' });
    f.emit('session_shutdown'); f.tick();
    assert.equal(f.launches().length, 2);
  });
}

test('REQ-MEM-028 AC1: size watchdog delivers during tool use and does not duplicate manual work or undo abort', async t => {
  const f = watchdog(t);
  f.emit('session_start'); f.resize(limit + 1);
  f.emit('turn_end', { message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'read' }] } });
  assert.equal(f.launches().length, 1);
  const result = await f.tools.get('transcript_trim').execute('ask', { operation: 'request' }, undefined, undefined, f.ctx);
  assert.equal(result.details.status, 'already-pending');
  f.tick(); f.emit('turn_end', { outcome: 'aborted' }); f.tick(); f.tick();
  assert.equal(f.launches().length, 1);
});

test('REQ-MEM-028 AC1: size watchdog steers the existing manual request when a long tool sequence crosses the limit', async t => {
  const f = watchdog(t);
  f.emit('session_start'); f.resize(limit - 1);
  const request = f.tools.get('transcript_trim');
  const manual = await request.execute('manual', { operation: 'request' }, undefined, undefined, f.ctx);
  assert.equal(manual.details.status, 'scheduled');
  f.tick();
  assert.equal(f.launches().length, 0, 'standard delivery remains in force below the automatic trigger');
  fs.appendFileSync(f.file, '\n');
  f.tick(); f.tick();
  assert.equal(f.launches().length, 1);
  assert.equal(f.launches()[0].options.deliverAs, 'steer');
  assert.equal(f.launches()[0].message.details.items[0].reminder, 0);
});

test('REQ-MEM-028 AC6: watchdog rearms on regrowth, not on repeated observations of a refused file', t => {
  const f = watchdog(t);
  f.emit('session_start'); f.resize(limit + 1);
  f.ctx.sessionManager.getHeader = () => ({ id: 'live' });
  const fd = fs.openSync(f.file, 'r+');
  try { fs.writeSync(fd, '!', 0); } finally { fs.closeSync(fd); }
  f.tick(); f.tick();
  assert.equal(f.launches().length, 0);
  f.resize(100); f.tick(); f.resize(limit); f.tick(); f.tick();
  assert.equal(f.launches().length, 1);
});
