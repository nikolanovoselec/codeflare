import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// Release contract: exact runtime files from juicesharp/rpiv-mono#401 at 7fd368c0.
test('REQ-AGENT-341: preparation produces the reviewed upstream runtime, twice, without changing the manifest', t => {
  const { pkg, prepare } = fixture(t);
  const manifest = digest(join(pkg, 'package.json'));
  for (let i = 0; i < 2; i++) {
    prepare();
    assert.equal(digest(join(pkg, 'package.json')), manifest);
    assert.equal(digest(join(pkg, 'todo.ts')), '99547d94999f8d0bd0052b30f83a553336b51f695bb0434e25d40209a9a3f2f7');
    assert.equal(digest(join(pkg, 'index.ts')), 'e4056eab02fa40bcd9cd6a43a557edfe8d378c70d188c0dc1d2d691c57ba21dd');
    assert.equal(digest(join(pkg, 'completion.ts')), '566fecb5c218d25e69ce53df3f592020f434ba9a012c70c31959a9d72c4f61a3');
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

test('REQ-AGENT-341 AC1–6: SDK codemode and the actual isolated Validator reconcile a delayed result on disk', async t => {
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
  copyFileSync(join(preseed, 'extensions/questionnaire-timeout-authorization.ts'), join(path, '../questionnaire-timeout-authorization.ts'));
  for (const file of ['index.ts', 'agent.ts', 'packet.ts']) copyFileSync(join(preseed, 'extensions/todo-validator', file), join(path, file));
  writeFileSync(join(cwd, 'artifact.md'), 'Real persisted deliverable');
  const settingsManager = sdk.SettingsManager.inMemory({ defaultTools: ['+codemode'], codemode: { mode: 'only' }, retry: { enabled: false } });
  const queues = globalThis[Symbol.for('codeflare.pi.validatorQueue')] ??= new WeakMap();
  const jobs = [];
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, additionalExtensionPaths: [entry, join(path, 'index.ts')],
    noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [sdk.createCodemodeExtension(), pi => {
      pi.on('session_start', (_event, ctx) => {
        queues.set(ctx.sessionManager, run => new Promise((resolve, reject) => jobs.push(() => run().then(resolve, reject))));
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
    await session.prompt('/validator resume');
    const request = 'Check my saved artifact.';
    const payload = { action: 'create', subject: 'A', metadata: { validation: { files: ['artifact.md'],
      criteria: [{ id: 'R', requirement: request, edges: ['empty file'], check: 'cat artifact.md' }] } } };
    const code = `await tools.todo(${JSON.stringify(payload)});
      await tools.todo({action:'update',id:1,status:'in_progress'});
      await tools.bash({command:'cat artifact.md'});
      await tools.todo({action:'update',id:1,status:'completed'});
      await tools.todo({action:'create',subject:'B'});
      await tools.todo({action:'update',id:2,status:'in_progress'}); text('done');`;
    faux.setResponses([fauxAssistantMessage(fauxToolCall('codemode', { code })), fauxAssistantMessage('Parent secret sentinel')]);
    await session.prompt(request);
    const statuses = manager => snapshots(manager).at(-1)?.tasks.map(row => row.status);
    assert.deepEqual(statuses(session.sessionManager), ['completed', 'in_progress']);
    assert.equal(jobs.length, 1);
    let received;
    faux.setResponses([context => {
      received = context;
      const packet = JSON.parse(context.messages.at(-1).content[0].text);
      return fauxAssistantMessage(JSON.stringify({ attempt: packet.attempt, findings: [{ id: 'R', verdict: 'PARTIAL',
        reason: 'Missing empty file check', evidence: packet.evidence.map(e => e.id) }] }));
    }]);
    await jobs[0]();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received?.messages.map(m => m.role), ['system', 'user']);
    assert.doesNotMatch(JSON.stringify(received), /Parent secret sentinel/);
    const packet = JSON.parse(received.messages.at(-1).content[0].text);
    assert.equal(packet.criteria[0].requirement, request);
    assert.ok(packet.evidence.some(e => e.kind === 'receipt' && e.ok && e.output.trim() === 'Real persisted deliverable'));
    assert.deepEqual(statuses(session.sessionManager), ['pending', 'in_progress']);
    assert.deepEqual(statuses(sdk.SessionManager.open(session.sessionFile, directory)), ['pending', 'in_progress']);
    assert.ok(session.sessionManager.getBranch().some(e => e.type === 'custom_message' && !e.display && /Missing empty file check/.test(e.content)));
  } finally {
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
  }
});
