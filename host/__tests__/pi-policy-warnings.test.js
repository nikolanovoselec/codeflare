import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const preseed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(preseed, 'node_modules')) ? join(preseed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';

async function guards(t, names) {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-policy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  symlinkSync(modules, join(cwd, 'node_modules'), 'dir');
  const extensions = join(cwd, 'extensions');
  cpSync(join(preseed, 'extensions'), extensions, { recursive: true });
  const { loadExtensions } = await import(pathToFileURL(join(modules, '@earendil-works/pi-coding-agent/dist/core/extensions/loader.js')).href);
  const loaded = await loadExtensions(names.map(name => join(extensions, name + '.ts')), cwd);
  assert.deepEqual(loaded.errors, []);
  return { loaded, cwd };
}

test('REQ-AGENT-325: disabled tools warn on activation and direct denial, not lookup or ordinary errors', async t => {
  const { loaded } = await guards(t, ['capability', 'zz-tool-exposure-finalizer']);
  const disabled = ['goal_wait', 'smart_compact'];
  loaded.runtime.getAllTools = () => [...disabled, 'todo_loop_block'].map(name => ({ name }));
  const [discovery, finalizer] = loaded.extensions;
  const warnings = [];
  const ctx = { ui: { notify: (...args) => warnings.push(args) } };
  const execute = params => discovery.tools.get('capability').definition.execute('call', params, undefined, undefined, ctx);
  const [guard] = finalizer.handlers.get('tool_call');
  await execute({ query: 'tool:goal_wait' });
  await assert.rejects(execute({ name: 'unregistered' }), /Unknown tool/);
  assert.equal(guard({ toolName: 'todo_loop_block' }, ctx), undefined);
  assert.deepEqual(warnings, []);
  for (const name of disabled) await assert.rejects(execute({ name }), { message: `${name} is disabled by Codeflare policy.` });
  const denial = guard({ toolName: 'goal_wait' }, ctx);
  assert.deepEqual(denial, { block: true, reason: 'goal_wait is disabled by Codeflare policy.' });
  assert.deepEqual(warnings, [...disabled, 'goal_wait'].map(name => [`${name} is disabled by Codeflare policy.`, 'warning']));
  assert.deepEqual(guard({ toolName: 'goal_wait' }, {}), denial);
  assert.deepEqual(guard({ toolName: 'goal_wait' }, { ui: { notify() { throw new Error('disconnected'); } } }), denial);
});

test('REQ-AGENT-325: shell, push and resume guards warn only when they refuse the call', async t => {
  const { loaded, cwd } = await guards(t, ['codeflare-pi', 'subagent-resume-guard']);
  const notices = [];
  const ctx = { sessionManager: { getCwd: () => cwd }, ui: { notify: (...args) => notices.push(args) } };
  const [shell, resume] = loaded.extensions.map(extension => extension.handlers.get('tool_call')[0]);
  assert.equal(await shell({ toolName: 'read', input: {} }, ctx), undefined);
  assert.equal(resume({ toolName: 'subagent', input: {} }, ctx), undefined);
  assert.deepEqual(notices, []);
  for (const command of ['npm run build', 'git commit -m "Generated with Claude"', 'git push --all']) {
    const denial = await shell({ toolName: 'bash', input: { command } }, ctx);
    assert.equal(denial.block, true);
    assert.deepEqual(notices.splice(0), [[denial.reason, 'warning']]);
  }
  const denied = resume({ toolName: 'subagent', input: { resume: 'unknown' } }, ctx);
  assert.equal(denied.block, true);
  assert.deepEqual(notices, [[denied.reason, 'warning']]);
});

test('REQ-AGENT-325 AC3: each shell refusal warns once in native Pi event order', async t => {
  const { loaded, cwd } = await guards(t, ['codeflare-pi']);
  const warnings = [];
  const ctx = { sessionManager: { getCwd: () => cwd }, ui: { notify: (...args) => warnings.push(args) } };
  const handlers = loaded.extensions[0].handlers;
  for (const [id, mode] of ['tui', 'rpc'].entries()) {
    const tool = { toolName: 'bash', toolCallId: `blocked-${id}` };
    const input = { command: 'npm run build' };
    await handlers.get('tool_execution_start')[0]({ ...tool, args: input }, { ...ctx, mode });
    const result = await handlers.get('tool_call')[0]({ ...tool, input }, { ...ctx, mode });
    assert.equal(result.block, true);
    assert.match(result.reason, /safe-local-checks/);
    assert.deepEqual(warnings.splice(0), [[result.reason, 'warning']]);
  }
});

test('REQ-AGENT-325: only a disallowed tool warns during inline editing', async t => {
  const { loaded } = await guards(t, ['inline-edit']);
  const [inline] = loaded.extensions;
  const [guard] = inline.handlers.get('tool_call');
  const notices = [];
  const ctx = { waitForIdle() {}, ui: { notify: (...args) => notices.push(args) } };
  Object.assign(loaded.runtime, { getActiveTools: () => [], setActiveTools() {}, sendUserMessage() {} });
  const request = Buffer.from(JSON.stringify({ requestId: 'inline-12345678', prompt: 'Edit selection' })).toString('base64url');
  await inline.commands.get('codeflare-inline-edit').handler(request, ctx);
  assert.equal(guard({ toolName: 'codeflare_submit_inline_result' }, ctx), undefined);
  const denial = guard({ toolName: 'write' }, ctx);
  assert.equal(denial.block, true);
  assert.deepEqual(notices, [[denial.reason, 'warning']]);
});
