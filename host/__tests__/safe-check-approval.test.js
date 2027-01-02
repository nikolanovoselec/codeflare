import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { findPrepared, planChecks, prepareChecks } from '../../image/safe-checks/provision.mjs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { defaultQuestionnaireAnswers, withQuestionnaireDeadline } from '../../scripts/rpiv-question-timeout.mjs';
import { initialActiveTools, searchCapabilities } from '../../preseed/agents/pi/extensions/capability-helpers.ts';

const cwd = dirname(import.meta.dirname);
const request = { directory: 'src', mode: 'vitest' };
const pending = {
  id: 'a'.repeat(64), ready: false,
  tools: ['vitest@4.1.2', '@vitest/runner@4.1.2'], edits: ['package.json', 'package-lock.json'],
  peakMiB: 173, freeMiB: 825,
};
const text = result => result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');

async function fixture({ headless = false, child = false, useDefault = false, failPreparation = false, setup } = {}) {
  const extension = await import('../../preseed/agents/pi/extensions/safe-check-approval.ts');
  const tools = new Map([['ask_user_question', { name: 'ask_user_question', exposure: 'model-only' }]]);
  if (child) tools.set('ask_parent', { name: 'ask_parent' });
  const handlers = new Map();
  const pi = {
    registerTool: tool => tools.set(tool.name, tool),
    getAllTools: () => [...tools.values()],
    on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
  };
  const ctx = {
    cwd, hasUI: !headless, mode: headless ? 'print' : 'rpc',
    sessionManager: { getSessionId: () => 'session', getHeader: () => ({ id: 'session' }) },
    tools: [], executeTool: () => assert.fail('ask_user_question is model-only'),
  };
  const plan = structuredClone(pending);
  const prepared = [];
  const planned = [];
  const provider = {
    async planChecks(directory, mode) {
      planned.push({ directory, mode });
      return { directory, mode, ...structuredClone(plan) };
    },
    async prepareChecks(approved, signal) {
      prepared.push({ plan: structuredClone(approved), signal });
      if (failPreparation) throw Error('Provisioning failed');
    },
  };
  if (useDefault) await extension.default(pi);
  else await extension.registerSafeCheckApproval(pi, setup ?? provider);
  async function emit(event) {
    for (const handle of handlers.get(event.type) ?? []) await handle(event, ctx);
  }
  await emit({ type: 'session_start', reason: 'startup' });
  const tool = tools.get('prepare_local_checks');
  let serial = 0;
  async function run(args = request, signal = new AbortController().signal) {
    return tool.execute(`prepare-${++serial}`, { ...args }, signal, undefined, ctx);
  }
  async function offer(args) {
    const result = await run(args);
    assert.notEqual(result.isError, true, text(result));
    const input = result.details.questionnaire;
    assert.equal(input.questions.length, 1);
    // The model sends new JSON, not the object retained by the extension.
    return JSON.parse(JSON.stringify(input));
  }
  return { ctx, tool, plan, planned, prepared, run, offer, emit };
}

function reply(input, { automatic = false } = {}) {
  const [q] = input.questions;
  const details = automatic
    ? { cancelled: false, automatic: true, answers: defaultQuestionnaireAnswers(input.questions, []) }
    : { cancelled: false, answers: [{ questionIndex: 0, question: q.question, kind: 'option', answer: q.options[0].label }] };
  return { type: 'tool_result', toolName: 'ask_user_question', toolCallId: 'ask-1', isError: false,
    input, details, content: [{ type: 'text', text: `Selected ${q.options[0].label}` }] };
}

test('default registration works without a provisioner until the first request uses the fixed image provider', async t => {
  let available = false;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!['/opt/codeflare/safe-checks/provision.mjs', 'file:///opt/codeflare/safe-checks/provision.mjs'].includes(specifier)) {
      return next(specifier, context);
    }
    assert.ok(available, 'registration must not require the image module');
    const source = `export async function planChecks(directory, mode) {
      return { directory, mode, ...${JSON.stringify({ ...pending, tools: ['vitest@4.1.3'] })} };
    }
    export async function prepareChecks() { throw Error('Not approved'); }`;
    return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(source)}` };
  } });
  t.after(() => hooks.deregister());
  const f = await fixture({ useDefault: true });
  available = true;
  assert.match(JSON.stringify(await f.offer()), /vitest@4\.1\.3/);
});

test('the setup question discloses scope, edits and space without repeating the countdown', async () => {
  const f = await fixture();
  const result = await f.run();
  const input = result.details.questionnaire;
  assert.equal(input.questions.length, 1);
  const [q] = input.questions;
  assert.ok(q.header.trim() && q.question.trim());
  assert.equal(q.multiSelect ?? false, false);
  assert.equal(q.options.length, 2);
  assert.match(q.options[0].label, /^Yes\b/i);
  assert.match(q.options[1].label, /^No\b/i);
  for (const option of q.options) {
    assert.ok(option.label.length <= 60 && option.description.trim());
  }
  const disclosure = [q.question, ...q.options.map(o => o.description)].join(' ');
  for (const item of [request.directory, request.mode, ...pending.tools, ...pending.edits]) {
    assert.ok(disclosure.includes(item), `missing disclosure: ${item}`);
  }
  assert.match(disclosure, /173\s*MiB/i);
  assert.match(disclosure, /825\s*MiB/i);
  assert.match(disclosure, /peak/i);
  assert.match(disclosure, /free|available/i);
  assert.doesNotMatch(disclosure, /(?:five|5)[ -]*min|automatic yes|yes (?:after|in) |time[ -]?out/i);
  // Pi sends content, not details, to the model that must issue the next call.
  assert.match(text(result), /ask_user_question/);
  assert.match(text(result), /prepare_local_checks/);
  assert.ok(text(result).includes(q.question) || text(result).includes(JSON.stringify(q.question)));
  assert.deepEqual(f.prepared, []);
});

test('configuration-only preparation discloses the edit and no downloads before approval', async () => {
  const f = await fixture();
  Object.assign(f.plan, { tools: [], peakMiB: 0, edits: ['vitest.config.mjs'] });
  const input = await f.offer();
  const description = input.questions[0].options[0].description;
  assert.match(description, /no downloads/i);
  assert.match(description, /vitest\.config\.mjs/);
  assert.match(description, /0 MiB/);
  assert.deepEqual(f.prepared, []);
  await f.emit(reply(input));
  await f.run();
  assert.deepEqual(f.prepared.map(entry => entry.plan.edits), [['vitest.config.mjs']]);
});

test('Pi can discover and validate every mode and ask a compact question for a large plan', async () => {
  const local = join(cwd, '../preseed/agents/pi/node_modules');
  const modules = existsSync(local) ? local : '/opt/codeflare/pi-agent/npm/node_modules';
  const sdk = join(modules, '@earendil-works');
  const jiti = createRequire(join(sdk, 'pi-coding-agent/package.json'))('jiti').createJiti(import.meta.url, { fsCache: false });
  const { validateToolArguments } = await import(join(sdk, 'pi-ai/dist/utils/validation.js'));
  const { QuestionParamsSchema } = await jiti.import(join(modules, '@juicesharp/rpiv-ask-user-question/tool/types.ts'));
  const f = await fixture();
  const tools = [f.tool];
  assert.ok(!initialActiveTools({ getAllTools: () => tools }).includes(f.tool.name));
  assert.equal(searchCapabilities({ query: 'prepare_local_checks', tools })[0].nextAction.name, f.tool.name);
  for (const mode of ['vitest', 'node-test', 'ts-syntax', 'yaml', 'oxlint', 'eslint', 'biome', 'prettier', 'actionlint', 'shellcheck']) {
    assert.deepEqual(validateToolArguments(f.tool, { name: f.tool.name, arguments: { mode } }), { mode });
  }
  for (const args of [{ mode: 'install' }, { ...request, approved: true }, {}]) {
    assert.throws(() => validateToolArguments(f.tool, { name: f.tool.name, arguments: args }));
  }
  const keyTools = ['vitest@4.1.2', '@cloudflare/vitest-plugin@0.1.0', 'wrangler@4.0.0'];
  f.plan.tools = [...Array.from({ length: 22 }, (_, i) => `@fixture/long-package-name-${i}@1.2.3`), ...keyTools];
  const result = await f.run();
  const ask = { name: 'ask_user_question', parameters: QuestionParamsSchema };
  const input = validateToolArguments(ask, { name: ask.name, arguments: result.details.questionnaire });
  for (const tool of keyTools) assert.ok(JSON.stringify(input).includes(tool), tool);
  assert.match(JSON.stringify(input), /\b25\b/);
  assert.ok(input.questions[0].header.length <= 16);
  assert.ok(!f.plan.tools.every(tool => JSON.stringify(input).includes(tool)));
  for (const tool of f.plan.tools) assert.ok(text(result).includes(tool), tool);
  await f.emit(reply(input));
  f.plan.freeMiB -= 1; // Available capacity fluctuates independently of plan identity.
  await f.run();
  assert.deepEqual(f.prepared.map(entry => entry.plan.tools), [f.plan.tools]);
});

for (const automatic of [false, true]) {
  test(`${automatic ? 'automatic' : 'manual'} Yes authorizes only the matching follow-up and reports its origin`, async t => {
    const f = await fixture();
    const input = await f.offer();
    const event = reply(input);
    if (automatic) {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      let expired = false;
      const answer = withQuestionnaireDeadline(input, undefined, ({ start }) => new Promise(resolve => {
        start(() => { expired = true; resolve({ details: { answers: [], cancelled: false } }); });
      }));
      t.mock.timers.tick(299_999);
      assert.equal(expired, false);
      t.mock.timers.tick(1);
      assert.equal(expired, true);
      Object.assign(event, await answer);
      t.mock.timers.reset();
    }
    await f.emit(event);
    assert.deepEqual(f.prepared, [], 'a questionnaire result alone must never provision');
    const { signal } = new AbortController();
    const result = await f.run(request, signal);
    assert.notEqual(result.isError, true, text(result));
    assert.match(text(result), automatic ? /automatic/i : /manual/i);
    assert.equal(result.details?.questionnaire, undefined);
    const approved = { directory: join(cwd, 'src'), mode: request.mode, ...pending };
    assert.deepEqual(f.prepared.map(entry => entry.plan), [approved]);
    assert.equal(f.prepared[0].signal, signal);
  });
}

for (const [reason, change] of [
  ['No', e => { e.details.answers[0].answer = e.input.questions[0].options[1].label; }],
  ['cancellation', e => { e.details.cancelled = true; }],
  ['tool failure', e => { e.isError = true; }],
  ['unknown tool status', e => { delete e.isError; }],
  ['questionnaire error', e => { e.details.error = 'no_ui'; }],
  ['partial answer', e => { e.details.unanswered = [0]; }],
  ['rendered Yes without structured details', e => { delete e.details; }],
  ['an answer at the wrong index', e => { e.details.answers[0].questionIndex = 1; }],
  ['an answer to a different question', e => { e.details.answers[0].question = 'Other?'; }],
  ['a custom reply spelling Yes', e => { e.details.answers[0].kind = 'custom'; }],
  ['inconsistent timeout provenance', e => { e.details.answers[0].automatic = true; }],
  ['another tool', e => { e.toolName = 'read'; }],
  ['a nested questionnaire', e => { e.parentToolCallId = 'other'; }],
  ['a substituted question and matching answer', e => { e.input.questions[0].question = e.details.answers[0].question = 'Proceed?'; }],
  ['a changed choice description', e => { e.input.questions[0].options[0].description = 'No files change.'; }],
  ['a deceptive preview', e => { e.input.questions[0].options[0].preview = 'No edits'; }],
  ['an edited header', e => { e.input.questions[0].header = 'Other'; }],
  ['a substituted second option', e => { e.input.questions[0].options[1].label = 'Later'; }],
  ['reordered choices', e => { e.input.questions[0].options.reverse(); }],
  ['a second answered question', e => {
    e.input.questions.push({ ...e.input.questions[0], question: 'Also proceed?' });
    e.details.answers.push({ ...e.details.answers[0], question: 'Also proceed?', questionIndex: 1 });
  }],
]) {
  test(`no approval from ${reason}`, async () => {
    const f = await fixture();
    const event = reply(await f.offer());
    change(event);
    await f.emit(event);
    await f.run();
    assert.deepEqual(f.prepared, []);
  });
}

test('neither a retry without a result nor model-supplied approval fields authorize provisioning', async () => {
  const f = await fixture();
  await f.offer();
  await f.run();
  await f.run({ ...request, approved: true, automatic: true, id: pending.id });
  assert.deepEqual(f.prepared, []);
});

test('a consumed answer cannot be reused, even by replaying the result after another offer', async () => {
  const f = await fixture();
  const event = reply(await f.offer());
  await f.emit(structuredClone(event));
  await f.run();
  await f.offer();
  await f.emit(event);
  await f.run();
  assert.deepEqual(f.prepared.map(entry => entry.plan.id), [pending.id]);
});

test('overlapping retries cannot both spend the same approval', async () => {
  const f = await fixture();
  await f.emit(reply(await f.offer()));
  await Promise.all([f.run(), f.run()]);
  assert.deepEqual(f.prepared.map(entry => entry.plan.id), [pending.id]);
});

for (const changed of [{ mode: 'eslint' }, { directory: '__tests__' }]) {
  test(`approval cannot cross ${Object.keys(changed)[0]} even when plan IDs coincide`, async () => {
    const f = await fixture();
    await f.emit(reply(await f.offer()));
    await f.run({ ...request, ...changed });
    assert.deepEqual(f.prepared, []);
  });
}

test('replanning detects a changed identity even with identical disclosures', async () => {
  const f = await fixture();
  await f.emit(reply(await f.offer()));
  f.plan.id = 'b'.repeat(64);
  await f.run();
  assert.deepEqual(f.prepared, []);
  f.plan.id = pending.id;
  await f.run();
  assert.deepEqual(f.prepared, [], 'restoring the earlier plan cannot revive its approval');
});

test('a changed package list or file edit cannot use an old approval even with the same ID', async () => {
  for (const [field, addition] of [['tools', 'extra@1.2.3'], ['edits', 'vitest.config.mjs']]) {
    const f = await fixture();
    await f.emit(reply(await f.offer()));
    f.plan[field].push(addition);
    await f.run();
    assert.deepEqual(f.prepared, []);
  }
});

test('a rejected offer cannot be revived by a later Yes or by changing the returned object', async () => {
  const f = await fixture();
  const input = (await f.run()).details.questionnaire;
  const cancelled = reply(structuredClone(input));
  cancelled.details.cancelled = true;
  await f.emit(cancelled);
  await f.emit(reply(input));
  await f.run();
  assert.deepEqual(f.prepared, []);
  const modified = (await f.run()).details.questionnaire;
  modified.questions[0].options[0].description = 'No edits';
  await f.emit(reply(modified));
  await f.run();
  assert.deepEqual(f.prepared, []);
});

test('a failed attempt still spends the approval', async () => {
  const f = await fixture({ failPreparation: true });
  await f.emit(reply(await f.offer()));
  const result = await f.run().catch(error => { assert.match(error.message, /provision/i); return { isError: true }; });
  assert.equal(result.isError, true);
  await f.run();
  assert.deepEqual(f.prepared.map(entry => entry.plan.id), [pending.id]);
});

for (const context of ['headless', 'child']) {
  test(`${context} sessions cannot obtain automatic approval`, async () => {
    const root = await fixture();
    const input = await root.offer();
    const f = await fixture({ [context]: true });
    if (!f.tool) return; // Not registering the capability also fails closed.
    const attempt = () => f.run().catch(error => {
      assert.match(error.message, /interactive|headless|subagent|foreground|root|UI/i);
      return { isError: true };
    });
    const result = await attempt();
    await f.emit(reply(result.details?.questionnaire ?? input, { automatic: true }));
    await attempt();
    await root.run();
    assert.deepEqual(f.prepared, []);
    assert.deepEqual(root.prepared, []);
  });
}

test('absolute paths, traversal, files and symlink escapes never reach the provider', async t => {
  const f = await fixture();
  const dir = mkdtempSync(join(cwd, 'approval-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(cwd, join(dir, 'escape'), 'dir');
  for (const directory of ['package.json', dir, '..', '../src', 'escape/src']) {
    f.ctx.cwd = directory === 'package.json' ? cwd : dir;
    const result = await f.run({ ...request, directory }).catch(error => {
      assert.match(error.message, /directory|path|workspace|relative|outside|escape|cwd/i);
      return { isError: true };
    });
    assert.equal(result.details?.questionnaire, undefined, directory);
    assert.deepEqual(f.planned, [], directory);
    assert.deepEqual(f.prepared, [], directory);
  }
});

test('REQ-AGENT-369: an otherwise prepared Workers project asks for the missing SDK before it can load', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-import-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = { devDependencies: { vitest: '1.0.0', wrangler: '1.0.0', '@cloudflare/vitest-plugin': '1.0.0', agents: '1.0.0' } };
  const packages = { '': manifest };
  for (const [name, version] of Object.entries(manifest.devDependencies)) {
    const path = `node_modules/${name}`;
    const dest = join(dir, name === 'agents' ? 'package' : path);
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'package.json'), JSON.stringify({ name, version }));
    writeFileSync(join(dest, 'index.js'), 'module.exports = 42;');
    packages[path] = { version, integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
      resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz` };
  }
  const bytes = execFileSync('tar', ['-czf', '-', 'package'], { cwd: dir });
  packages['node_modules/agents'].integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }));
  writeFileSync(join(dir, 'vitest.config.ts'), 'throw Error("not executable during planning")');
  const f = await fixture({ setup: { planChecks, prepareChecks: (plan, signal) => prepareChecks(plan, signal, async url => {
    assert.equal(url, packages['node_modules/agents'].resolved);
    return bytes;
  }) } });
  f.ctx.cwd = dir;
  const args = { mode: 'vitest' };
  const first = await f.offer(args);
  assert.match(first.questions[0].options[0].description, /agents@1\.0\.0/);
  assert.doesNotMatch(first.questions[0].options[0].description, /vitest@|wrangler@/);
  const no = reply(first);
  no.details.answers[0].answer = 'No';
  await f.emit(no);
  assert.equal(await findPrepared(dir, 'vitest'), undefined);
  await f.emit(reply(await f.offer(args)));
  assert.match(text(await f.run(args)), /manual approval/);
  const prefix = await findPrepared(dir, 'vitest');
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  assert.equal(createRequire(join(prefix, 'package.json'))('agents'), 42);
  assert.equal(existsSync(join(dir, 'node_modules/agents')), false);
  const ready = await f.run(args);
  assert.equal(ready.details.questionnaire, undefined);
  assert.match(text(ready), /collection|collect|run the.*check/i);
});

test('omitting directory plans in ctx.cwd; ready checks need neither a question nor provisioning', async () => {
  const f = await fixture();
  Object.assign(f.plan, { ready: true, tools: [], edits: [], peakMiB: 0 });
  const result = await f.run({ mode: request.mode });
  assert.notEqual(result.isError, true);
  assert.match(text(result), /no missing supported vitest packages detected/i);
  assert.equal(result.details?.questionnaire, undefined);
  assert.deepEqual(f.planned.at(-1), { directory: cwd, mode: request.mode });
  assert.deepEqual(f.prepared, []);
});
