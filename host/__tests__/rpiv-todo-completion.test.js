import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { controlledValidators } from '../__fixtures__/pi-todo-validator.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const preseed = join(repo, 'preseed/agents/pi');
const modules = existsSync(join(preseed, 'node_modules')) ? join(preseed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const name = '@juicesharp/rpiv-todo';
const patch = join(repo, 'scripts/patch-rpiv-todo-completion.mjs');
const sdkRoot = join(modules, '@earendil-works/pi-coding-agent');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const snapshots = manager => manager.getBranch().filter(e => e.type === 'custom' && e.customType === 'rpiv-todo-state').map(e => e.data);

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'todo-completion-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, 'agent');
  const cwd = join(home, 'project');
  const pkg = join(agentDir, 'npm/node_modules', name);
  mkdirSync(cwd);
  cpSync(join(modules, name), pkg, { recursive: true });
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  const prepare = () => execFileSync(process.execPath, [patch, pkg], { stdio: 'pipe' });
  return { home, agentDir, cwd, pkg, prepare, entry: join(pkg, 'index.ts') };
}

// Release contract: juicesharp/rpiv-mono#401 at 7fd368c0 plus activation recovery.
test('REQ-AGENT-341: preparation produces the reviewed runtime, twice, without changing the manifest', t => {
  const { pkg, prepare } = fixture(t);
  const manifest = digest(join(pkg, 'package.json'));
  for (let i = 0; i < 2; i++) {
    prepare();
    assert.equal(digest(join(pkg, 'package.json')), manifest);
    assert.equal(digest(join(pkg, 'todo.ts')), '99547d94999f8d0bd0052b30f83a553336b51f695bb0434e25d40209a9a3f2f7');
    assert.equal(digest(join(pkg, 'index.ts')), 'eac4b1d0951d769f1d57a10a539882589c78e7253504d8fb8fa3e1c64f327dad');
    assert.equal(digest(join(pkg, 'completion.ts')), 'd1f55e997a3a98a849d35a4d7d59c099a8c577a3ea8cb066ddf02d49311fde00');
  }
});

for (const fault of ['name', 'version', 'todo.ts', 'index.ts', 'completion.ts', 'prepared', 'partial', 'symlink', 'hardlink']) {
  test(`REQ-AGENT-341: rejects ${fault} drift before changing any source`, t => {
    const { pkg, home, prepare, entry } = fixture(t);
    const helper = join(pkg, 'completion.ts');
    const manifest = join(pkg, 'package.json');
    if (fault === 'name' || fault === 'version') {
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest)), [fault]: '2.16.1' }));
    } else if (fault === 'symlink' || fault === 'hardlink') {
      const outside = join(home, 'outside.ts');
      copyFileSync(entry, outside);
      rmSync(entry);
      (fault === 'symlink' ? symlinkSync : linkSync)(outside, entry);
    } else if (fault === 'partial' || fault === 'prepared') {
      prepare();
      if (fault === 'partial') rmSync(helper);
      else writeFileSync(helper, '// drift');
    } else writeFileSync(join(pkg, fault), '// drift');
    const signature = () => [entry, join(pkg, 'todo.ts'), helper].map(file => existsSync(file) ? digest(file) : null);
    const before = signature();
    assert.throws(prepare, /RPIV Todo/);
    assert.deepEqual(signature(), before);
  });
}

async function runtime(t) {
  const fixtureData = fixture(t);
  fixtureData.prepare();
  for (const [key, value] of Object.entries({ HOME: fixtureData.home, PI_CODING_AGENT_DIR: fixtureData.agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const sdk = await import(pathToFileURL(join(sdkRoot, 'dist/index.js')).href);
  return { ...fixtureData, sdk };
}

async function tool(t) {
  const { sdk, cwd, pkg, entry } = await runtime(t);
  const { loadExtensions } = await import(pathToFileURL(join(sdkRoot, 'dist/core/extensions/loader.js')).href);
  const loaded = await loadExtensions([entry], cwd);
  assert.deepEqual(loaded.errors, []);
  const extension = loaded.extensions[0];
  const { createJiti } = createRequire(join(sdkRoot, 'package.json'))('jiti');
  const { registerTodoCompletionGuard } = await createJiti(import.meta.url).import(join(pkg, 'completion.ts'));
  const manager = sdk.SessionManager.inMemory(cwd);
  const ctx = { sessionManager: manager, hasUI: false };
  loaded.runtime.appendEntry = (type, data) => manager.appendCustomEntry(type, data);
  const emit = async type => {
    for (const handler of extension.handlers.get(type) ?? []) await handler({ type }, ctx);
  };
  await emit('session_start');
  const call = async params => (await extension.tools.get('todo').definition.execute('completion-call', params, undefined, undefined, ctx)).details;
  await call({ action: 'create', subject: 'A', metadata: { keep: 1 } });
  return { manager, emit, call, register: guard => registerTodoCompletionGuard(manager, guard) };
}

const complete = { action: 'update', id: 1, status: 'completed' };
test('REQ-AGENT-341: no consumer preserves completion and does not grant the model reopen authority', async t => {
  const { call, emit } = await tool(t);
  assert.equal((await call(complete)).tasks[0].status, 'completed');
  assert.ok((await call({ ...complete, status: 'pending' })).error);
  await emit('session_tree');
  assert.equal((await call({ action: 'list' })).tasks[0].status, 'completed');
});

test('REQ-AGENT-341: guards see isolated merged candidates; refusal or failure persists none of the edit', async t => {
  const { manager, call, register } = await tool(t);
  register(({ after }) => { after.metadata.keep = 0; return { allow: true }; });
  let seen;
  const remove = register(candidate => { seen = candidate; return { allow: false, reason: 'Missing evidence' }; });
  const before = structuredClone(snapshots(manager));
  const result = await call({ ...complete, subject: 'New', metadata: { add: 2 } });
  assert.match(result.error, /Missing evidence/);
  assert.equal(seen.before.subject, 'A');
  assert.equal(seen.after.subject, 'New');
  assert.deepEqual(seen.after.metadata, { keep: 1, add: 2 });
  remove();
  register(() => { throw new Error('internal'); });
  assert.match((await call(complete)).error, /Completion check failed/);
  assert.deepEqual(snapshots(manager), before);
  assert.deepEqual((await call({ action: 'list' })).tasks, before.at(-1).tasks);
});

for (const stale of ['dispose', 'session_shutdown', 'session_tree', 'session_compact', 'reuse']) {
  test(`REQ-AGENT-341: ${stale} revokes the previous completion handle`, async t => {
    const { manager, emit, call, register } = await tool(t);
    let reopen;
    const remove = register(() => ({ allow: true, onCommitted: undo => { reopen = undo; } }));
    await call(complete);
    if (stale === 'dispose') remove();
    else if (stale === 'reuse') {
      await call({ action: 'clear' });
      await call({ action: 'create', subject: 'New A' });
    } else await emit(stale);
    const before = structuredClone(snapshots(manager));
    assert.equal(reopen(), false);
    assert.deepEqual(snapshots(manager), before);
  });
}

test('REQ-AGENT-341 AC1–6: SDK codemode and the actual isolated Validator reconcile a delayed result on disk', t => exerciseDispatch(t, 'sequential', { nested: true }));
test('REQ-AGENT-341 AC4: sequential codemode starts B after acceptance', t => exerciseDispatch(t, 'sequential', { nested: true, accept: true }));
test('REQ-AGENT-341 AC4: start-first codemode holds B through rejection of pending A with retained proof',
  t => exerciseDispatch(t, 'start first', { nested: true, pending: true }));
test('REQ-AGENT-341 AC4: sequential codemode starts B after pending A passes with retained proof',
  t => exerciseDispatch(t, 'sequential', { nested: true, pending: true, accept: true }));
for (const order of ['completion first', 'start first']) {
  test(`REQ-AGENT-341 AC4: parallel SDK dispatch holds B with ${order}`, t => exerciseDispatch(t, order));
  test(`REQ-AGENT-341 AC4: parallel codemode holds B with ${order}`, t => exerciseDispatch(t, order, { nested: true }));
}

async function exerciseDispatch(t, order, { nested = false, accept = false, pending = false } = {}) {
  const { sdk, cwd, agentDir, home, entry } = await runtime(t);
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import(
    pathToFileURL(join(modules, '@earendil-works/pi-ai/dist/index.js')).href);
  const faux = fauxProvider({ provider: 'offline-validator', models: [{ id: 'scripted' }] });
  const modelRuntime = await sdk.ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'), modelsPath: join(agentDir, 'models.json'), refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const path = join(agentDir, 'extensions/todo-validator');
  mkdirSync(path, { recursive: true });
  copyFileSync(join(preseed, 'extensions/guard-helpers.ts'), join(path, '../guard-helpers.ts'));
  copyFileSync(join(preseed, 'extensions/questionnaire-timeout-authorization.ts'), join(path, '../questionnaire-timeout-authorization.ts'));
  cpSync(join(preseed, 'extensions/todo-validator'), path, { recursive: true });
  writeFileSync(join(cwd, 'artifact.md'), 'Real persisted deliverable');
  const settingsManager = sdk.SettingsManager.inMemory({ defaultTools: ['+codemode'], codemode: { mode: nested ? 'only' : 'on' }, retry: { enabled: false } });
  let agents;
  const queued = Promise.withResolvers();
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, additionalExtensionPaths: [entry, join(path, 'index.ts')],
    noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [sdk.createCodemodeExtension(), pi => {
      pi.on('session_start', (_event, ctx) => {
        pi.events.on('codeflare:workflow:validator', event => { if (event.queued) queued.resolve(); });
        agents = controlledValidators(t, pi.events, ctx.sessionManager, { queued: true });
      });
    }],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const directory = join(home, 'sessions');
  const { session } = await sdk.createAgentSession({ cwd, agentDir, modelRuntime, model: faux.getModel(), resourceLoader,
    settingsManager, sessionManager: sdk.SessionManager.create(cwd, directory) });
  try {
    await session.bindExtensions({});
    faux.setResponses([fauxAssistantMessage('Validator resumed')]);
    await session.prompt('/validator resume');
    await session.waitForIdle();
    const request = 'Check my saved artifact.';
    const payload = { action: 'create', subject: 'A', metadata: { validation: { files: ['artifact.md'],
      criteria: [{ id: 'R', requirement: request, edges: ['empty file'], check: 'cat artifact.md' }] } } };
    const sibling = { action: 'create', subject: 'B', metadata: { validation: { files: ['summary.md'],
      criteria: [{ id: 'S', requirement: 'Summarize the artifact', edges: [], check: 'cat summary.md' }] } } };
    const setup = `await tools.todo(${JSON.stringify(payload)});
      await tools.todo({action:'update',id:1,status:'in_progress'});
      await tools.bash({command:'cat artifact.md'});
      ${pending ? "await tools.todo({action:'update',id:1,status:'pending'});" : ''}
      await tools.todo(${JSON.stringify(sibling)});`;
    const updates = [complete, { ...complete, id: 2, status: 'in_progress' }];
    if (order === 'start first') updates.reverse();
    const calls = updates.map(update => `tools.todo(${JSON.stringify(update)})`);
    const code = order === 'sequential' ? `${setup} await ${calls[0]}; await ${calls[1]}; text('done');`
      : `${setup} await Promise.allSettled([${calls.join(', ')}]); text('done');`;
    const responses = nested ? [fauxAssistantMessage(fauxToolCall('codemode', { code }))]
      : [fauxAssistantMessage(fauxToolCall('codemode', { code: setup })), fauxAssistantMessage(updates.map(update => fauxToolCall('todo', update)))];
    faux.setResponses([...responses, fauxAssistantMessage('Started B')]);
    const turn = session.prompt(`Parent secret sentinel. ${request}`);
    await Promise.race([queued.promise, turn]);
    const statuses = manager => snapshots(manager).at(-1)?.tasks.map(row => row.status);
    if (pending) {
      const intake = snapshots(session.sessionManager).find(row => row.tasks.length === 2);
      assert.deepEqual(intake.tasks.map(row => row.status), ['pending', 'pending']);
    }
    assert.deepEqual(statuses(session.sessionManager), ['completed', 'pending']);
    assert.deepEqual(agents.launches.map(agent => agent.type), ['todo-validator']);
    const [agent] = agents.launches;
    assert.equal(agents.service.getRecord(agent.id).status, 'queued');
    assert.equal(agent.options.inheritContext, false);
    assert.doesNotMatch(agent.prompt, /Parent secret sentinel|Started B|tools\.todo/);
    await agents.jobs[0]();
    const packet = agents.packet(0);
    assert.equal(packet.task.id, 1);
    assert.ok(JSON.stringify(packet.task).includes(request));
    assert.ok(packet.work.some(e => e.text.trim() === 'Real persisted deliverable'));
    assert.doesNotMatch(agent.prompt, /cat artifact|receipt/);
    if (accept) {
      await agents.verdict(0, 'ALIGNED', 'Artifact check passed');
      await turn;
      assert.deepEqual(statuses(session.sessionManager), ['completed', 'in_progress']);
      return;
    }
    await agents.verdict(0, 'DRIFT', 'Artifact concerns a different task');
    await turn;
    if (nested) {
      const denied = session.sessionManager.getBranch().filter(e => e.type === 'message' && e.message.role === 'toolResult')
        .flatMap(e => e.message.nestedCalls?.calls ?? []).find(call => call.arguments?.id === 2 && call.status === 'error');
      assert.match(denied?.error ?? '', /Codeflare policy.*#1/);
    } else {
      const denied = session.sessionManager.getBranch().filter(e => e.type === 'message' && e.message.role === 'toolResult' && e.message.isError);
      assert.match(JSON.stringify(denied), /Codeflare policy.*#1/);
    }
    assert.deepEqual(statuses(session.sessionManager), ['pending', 'pending']);
    assert.deepEqual(statuses(sdk.SessionManager.open(session.sessionFile, directory)), ['pending', 'pending']);
    assert.ok(session.sessionManager.getBranch().some(e => e.type === 'custom_message' && !e.display && /Artifact concerns a different task/.test(e.content)));
  } finally {
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
  }
}
