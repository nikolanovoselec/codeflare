// Isolated CI worker. Import only public SDK entry points and the Codeflare
// helper seam. Never import upstream's private stores/handlers or Pi's loader.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { importPiExtension } from './pi-extension-module.mjs';

const [scenario, home, repo] = process.argv.slice(2);
const deps = join(repo, 'preseed/agents/pi/node_modules');
const agentDir = join(home, '.pi/agent'), cwd = join(home, 'workspace');
const work = join(home, 'Vault/Memory/Sessions', process.env.SESSION_ID);
const memoryDir = join(work, 'global');
const workspaceMemoryDir = join(work, 'Projects/workspace');
const paths = { user: join(memoryDir, 'USER.md'), global: join(memoryDir, 'MEMORY.md'),
  workspace: join(workspaceMemoryDir, 'MEMORY.md'), lesson: join(memoryDir, 'failures.md') };
const facts = JSON.parse(readFileSync(join(home, 'facts.json'), 'utf8'));
const markdown = () => Object.fromEntries(Object.entries(paths).map(([name, path]) => [name, readFileSync(path, 'utf8')]));
function readMarkdownWhileSaving(key) {
  try {
    return readFileSync(paths[key], 'utf8');
  } catch (error) {
    // Hermes may move the old file aside before publishing its replacement.
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}
const text = message => typeof message.content === 'string' ? message.content
  : (message.content ?? []).map(part => part.type === 'text' ? part.text : '').join('\n');
const wireText = body => body.messages.map(text).join('\n');
const generatedCanary = 'Generated notification canary: prefer fictional units.';
const permissionBoundary = 'HERMES_PERMISSION_BOUNDARY: analysis only; no deployment authorization.';
async function until(predicate, description) {
  for (let i = 0; i < 300; i++) {
    if (await predicate()) return;
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

const native = new DatabaseSync(':memory:');
assert.equal(native.prepare('SELECT 6 * 7 AS answer').get().answer, 42);
native.close();
const skills = scenario.startsWith('skills-');
const sdkRoot = join(deps, '@earendil-works/pi-coding-agent');
const sdk = await import(pathToFileURL(join(sdkRoot, 'dist/index.js')).href);
sdk.initTheme();
const { default: stock } = await import(pathToFileURL(join(home, 'stock.mjs')).href);
const { attachHermesMemoryToForeground } = await importPiExtension('hermes-memory-runtime');
const registry = {}, errors = [], requests = [], sessions = [], primaryMemoryWrites = [], notifications = [];
const liveIndex = scenario === 'live-index' || scenario === 'web-live-index';
let sequence = 0, reviewSaved = false, correctionSaved = false;
let contextPhase = 'ordinary', contextReply = 0;
let childMode = false;
let skillCalls = [];
let expectedModel = 'fixture';

function completion(content, toolCall) {
  const chunk = (delta, finish_reason) => ({ id: 'hermes-fixture-completion', object: 'chat.completion.chunk',
    created: 0, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] });
  const response = toolCall ? [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `skill-fixture-${requests.length}`, type: 'function',
    function: { name: toolCall.name, arguments: JSON.stringify(toolCall.args) } }] }, null), chunk({}, 'tool_calls')]
    : [chunk({ role: 'assistant', content }, null), chunk({}, 'stop')];
  return new Response(response
    .map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'Content-Type': 'text/event-stream' } });
}
const providerFailures = [];
globalThis.fetch = async (input, init) => {
  try {
    const request = new Request(input, init), url = new URL(request.url);
    assert.equal(url.origin, 'https://hermes-fixture.invalid', 'external model/network access forbidden');
    assert.equal(url.pathname, '/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('authorization'), 'Bearer synthetic-hermes-key');
    const body = await request.json();
    requests.push(body);
    assert.equal(body.model, expectedModel, 'foreground and review use the current configured model');
    assert.equal(body.stream, true);
    if (['cold', 'warm', 'recall', 'managed', 'large', 'web'].includes(scenario)) assert.fail('index initialization/search must not call a provider');
    const lastUser = text(body.messages.findLast(message => message.role === 'user') ?? {});
    if (scenario === 'manual') {
      const target = lastUser.match(/target: '(memory|user|failure|project)'/)?.[1];
      assert.ok(target, 'only manual consolidation may request the fixture provider');
      assert.match(wireText(body), /- action: "add" \| "remove"$/m, 'direct consolidation offers only add and remove');
      assert.equal(body.tools?.length ?? 0, 0);
      const oldText = lastUser.split('\n').find(line => line.startsWith('RedundantQuartz '));
      assert.ok(oldText);
      if (target === 'failure') {
        const global = lastUser.includes(facts.lesson);
        assert.notEqual(global, lastUser.includes('WorkspaceQuartz'), 'never combine failure scopes in a model request');
        const retained = global ? facts.lesson : 'WorkspaceQuartz: check manifests.';
        return completion(JSON.stringify({ operations: [
          { action: 'remove', target, old_text: oldText.trim() },
          { action: 'remove', target, old_text: retained },
          { action: 'add', target, category: 'failure', content: retained,
            ...(global ? { failure_reason: 'Document Bearer ' + 'example-only-'.repeat(2) + 'placeholder' } : {}) },
        ] }));
      }
      return completion(JSON.stringify({ operations: [{ action: 'remove', target, old_text: oldText.trim() }] }));
    }
    if (lastUser.includes('--- User Correction to Save ---')) {
      assert.equal(childMode, false, 'helper prompts cannot start correction extraction');
      assert.ok(lastUser.includes(facts.user), 'correction review receives the existing fact');
      assert.ok(lastUser.includes(facts.corrected), 'correction review receives the genuine new preference');
      return completion(JSON.stringify({ operations: [{ action: 'replace', target: 'user', old_text: facts.user, content: facts.corrected }] }));
    }
    if (lastUser.includes('--- Conversation to Review ---')) {
      assert.equal(childMode, false, 'helper prompts cannot start automatic review');
      // Context-only task prompts contain no new durable facts. Keep legitimate
      // stock background review enabled without inventing a memory operation.
      if (scenario === 'context') return completion(JSON.stringify({ operations: [] }));
      assert.ok(['capture', 'web-capture'].includes(scenario));
      assert.ok(!wireText(body).includes(generatedCanary), 'generated notification is not user input to memory review');
      for (const key of ['user', 'global', 'workspace', 'lesson']) assert.ok(lastUser.includes(facts[key]), `review payload contains ${key} evidence`);
      assert.equal(body.tools?.length ?? 0, 0, 'direct review is a side-channel completion, not primary tool dispatch');
      return completion(JSON.stringify({ operations: [
        { action: 'add', target: 'user', content: facts.user },
        { action: 'add', target: 'memory', content: facts.global },
        { action: 'add', target: 'project', content: facts.workspace },
        { action: 'add', target: 'failure', content: facts.lesson, category: 'failure' },
      ] }));
    }
    if (scenario === 'context') {
      if (contextPhase === 'overflow') {
        return Response.json({ error: { message: 'maximum context length exceeded', type: 'invalid_request_error', code: 'context_length_exceeded' } }, { status: 400 });
      }
      if (contextPhase === 'summary') {
        assert.ok(wireText(body).includes('HERMES_TASK_EVIDENCE'), 'real compaction receives the conversation to summarize');
        return completion('The user requested HERMES_TASK_EVIDENCE analysis. Continue the unfinished analysis.');
      }
      if (contextPhase === 'retry') {
        assertNoAutomaticFacts(body);
        assert.ok(wireText(body).includes('HERMES_TASK_EVIDENCE'), 'the pending task survives real compaction');
        contextPhase = 'finished';
      }
      // Enough real history for compaction, without faking session internals.
      return completion(`HERMES_TASK_EVIDENCE response ${++contextReply}: ` + 'calibration detail '.repeat(160));
    }
    // The foreground model only emits text. The stock reviewer parses its own
    // separate wire completion and performs all file/SQLite mutations itself.
    if (skillCalls.length) return completion(null, skillCalls.shift());
    return completion(`Foreground fixture acknowledgement ${++sequence}.`);
  } catch (error) {
    providerFailures.push(error);
    throw error;
  }
};

function assertNoAutomaticFacts(body) {
  for (const key of ['user', 'corrected', 'global', 'workspace', 'lesson', 'roleCanary']) {
    assert.ok(!wireText(body).includes(facts[key]), `stored ${key} canary must not enter provider context without search`);
  }
  assert.ok(body.messages.some(message => message.role === 'system' && text(message).includes(permissionBoundary)),
    'ordinary prompt permission boundaries remain intact');
  assert.ok(body.messages.some(message => message.role === 'system' && text(message).includes('memory_search')),
    'native retrieval policy remains present when full-file data is absent');
  for (const name of ['memory_search', 'memory_add', 'memory_replace', 'memory_remove']) {
    assert.ok(body.tools.some(tool => tool.function?.name === name), `${name} remains available to the foreground`);
  }
}

function assertNoSizeWarnings() {
  const sizeWarnings = notifications.filter(({ level, message }) => ['warning', 'error'].includes(level)
    && /memory.*(?:degraded|budget|size limit)|(?:USER|MEMORY)\.md.*(?:large|limit|size|budget)/i.test(message));
  assert.deepEqual(sizeWarnings, [], 'valid large policy-only stores do not emit the former per-request size warning');
}

async function start({ parentSession, context = false, managed = false, web = false,
  sessionCwd = managed ? join(cwd, 'unrelated-clone') : cwd } = {}) {
  let loader, queryResult;
  const additionalExtensionPaths = managed ? [skills ? join(agentDir, 'extensions/hermes-memory-runtime.ts')
    : join(repo, 'preseed/agents/pi/extensions/hermes-memory-runtime.ts')] : [];
  if (skills) additionalExtensionPaths.push(join(agentDir, 'extensions/capability.ts'));
  if (context) {
    const compactRoot = join(deps, 'pi-smart-compact');
    const compact = JSON.parse(readFileSync(join(compactRoot, 'package.json'), 'utf8'));
    additionalExtensionPaths.push(join(repo, 'preseed/agents/pi/extensions/00-smart-compact-config.ts'),
      ...compact.pi.extensions.map(entry => join(compactRoot, entry)));
  }
  const settingsManager = sdk.SettingsManager.inMemory({ packages: [], cacheWarming: 'off',
    ...(skills ? { skills: [`-${join(agentDir, "skills/excluded-governed/SKILL.md")}`] } : {}),
    compaction: { enabled: context, reserveTokens: 256, keepRecentTokens: 256 }, retry: { enabled: false } });
  loader = new sdk.DefaultResourceLoader({ cwd: sessionCwd, agentDir, settingsManager, noExtensions: true, noSkills: !skills,
    noPromptTemplates: true, noThemes: true, noContextFiles: true,
    additionalExtensionPaths,
    extensionFactories: [...(managed ? [] : [async pi => {
      await attachHermesMemoryToForeground(registry, pi, stock);
    }]), pi => {
      if (context) pi.on('before_agent_start', event => ({ systemPrompt: event.systemPrompt + '\n' + permissionBoundary }));
      pi.on('tool_call', event => {
        if (['memory_add', 'memory_replace', 'memory_remove'].includes(event.toolName)) {
          primaryMemoryWrites.push(event.toolName);
          return { block: true, reason: 'This qualification permits no primary memory writes' };
        }
      });
      pi.registerCommand('hermes-native-tool', {
        description: 'CI-only explicit invocation of a public stock memory tool',
        async handler(args, ctx) {
          const { name, params } = JSON.parse(args);
          if (skills) assert.ok(['skill_manage', 'capability'].includes(name));
          else {
            assert.ok(['memory_add', 'memory_replace', 'memory_remove'].includes(name));
            assert.ok(liveIndex || ['large', 'web'].includes(scenario), 'automatic capture qualification never invokes primary writes');
          }
          const definitions = loader.getExtensions().extensions.map(extension => extension.tools.get(name)).filter(Boolean);
          assert.equal(definitions.length, 1);
          queryResult = await definitions[0].definition.execute('hermes-native-tool', params, undefined, undefined, ctx);
        },
      });
      pi.registerCommand('hermes-native-search', {
        description: 'CI-only direct invocation of the real stock read-only definition',
        async handler(args, ctx) {
          // getExtensions() is the public ResourceLoader snapshot. This is NOT
          // model-issued dispatch; it proves zero-provider native search.
          const { name, params } = JSON.parse(args);
          assert.ok(name === 'memory_search' || (liveIndex && name === 'session_search'));
          const definitions = loader.getExtensions().extensions.map(extension => extension.tools.get(name)).filter(Boolean);
          assert.equal(definitions.length, 1);
          queryResult = await definitions[0].definition.execute('hermes-native-search', params, undefined, undefined, ctx);
        },
      });
    }] });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  if (context) assert.ok(loader.getExtensions().extensions.some(extension => extension.commands.has('smart-compact')),
    'the composed native context fixture must load the installed Smart Compact command');
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(home, 'auth.json'), modelsPath: join(home, 'models.json') });
  modelRuntime.registerProvider('hermes-fixture', { baseUrl: 'https://hermes-fixture.invalid/v1', api: 'openai-completions',
    apiKey: 'synthetic-hermes-key', models: [{ id: 'fixture', name: 'Hermes qualification', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000000, maxTokens: 4096 },
      { id: 'fixture-after-switch', name: 'Changed Hermes qualification', reasoning: false, input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000000, maxTokens: 4096 }] });
  const model = modelRuntime.getModel('hermes-fixture', expectedModel);
  assert.ok(model);
  const services = { cwd: sessionCwd, agentDir, resourceLoader: loader, settingsManager, modelRuntime, diagnostics: [] };
  const sessionManager = liveIndex
    ? sdk.SessionManager.create(sessionCwd, join(agentDir, 'sessions/fixture'))
    : sdk.SessionManager.inMemory(sessionCwd, parentSession ? { parentSession } : undefined);
  const create = async () => ({ ...await sdk.createAgentSessionFromServices({ services, model, sessionManager, noTools: 'builtin',
    ...(skills ? { customTools: [sdk.createReadToolDefinition(sessionCwd)] } : {}) }), services });
  const runtime = web ? await sdk.createAgentSessionRuntime(create, { cwd: sessionCwd, agentDir, sessionManager }) : undefined;
  const session = runtime?.session ?? (await create()).session;
  sessions.push(session);
  if (managed) process.title = 'pi';
  await session.bindExtensions({ mode: web ? 'rpc' : managed ? 'tui' : 'print', onError: error => errors.push(error),
    ...(context || liveIndex || scenario === 'manual' ? { uiContext: {
      notify(message, level = 'info') { notifications.push({ message: String(message), level }); },
      setStatus() {}, setWidget() {}, confirm: async () => true,
    } } : {}),
  });
  assert.deepEqual(errors, []);
  return {
    session,
    discoveredSkills: () => loader.getSkills().skills,
    close: () => runtime?.dispose(),
    nextModel: modelRuntime.getModel('hermes-fixture', 'fixture-after-switch'),
    async mutate(name, params, expectSuccess = true) {
      queryResult = undefined;
      await session.prompt(`/hermes-native-tool ${JSON.stringify({ name, params })}`);
      assert.ok(queryResult, 'explicit command executed the public stock mutation');
      assert.equal(queryResult.isError ?? false, false);
      if (name !== 'capability') {
        assert.equal(queryResult.details.success, expectSuccess, JSON.stringify(queryResult));
      }
      return queryResult;
    },
    async search(params, name = 'memory_search') {
      queryResult = undefined;
      await session.prompt(`/hermes-native-search ${JSON.stringify({ name, params })}`);
      assert.ok(queryResult, 'public command executed actual stock search');
      assert.equal(queryResult.isError ?? false, false);
      assert.equal(queryResult.details.success, true, JSON.stringify(queryResult));
      return queryResult;
    },
  };
}
const databasePath = join(memoryDir, 'sessions.db');
function openDatabase() {
  assert.ok(existsSync(databasePath), 'eager initialization produced the native database');
  const db = new DatabaseSync(databasePath, { timeout: 5000 });
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  return db;
}
async function promptText(f, prompt) {
  let last;
  const unsubscribe = f.session.subscribe(event => {
    if (event.type === 'message_end' && event.message.role === 'assistant') last = event.message;
  });
  try { await f.session.prompt(prompt); }
  finally { unsubscribe(); }
  assert.ok(last, 'this prompt must emit a new assistant response, not reuse an earlier completion');
  assert.equal(last.stopReason, 'stop', JSON.stringify(last));
  assert.match(text(last), scenario === 'context' ? /^HERMES_TASK_EVIDENCE response \d+:/ : /^Foreground fixture acknowledgement \d+\.$/);
}
async function verifySearch(f, { corrected = false } = {}) {
  let matches = 0;
  for (const [key, target] of [['user', 'user'], ['global', 'memory'], ['workspace', 'project'], ['lesson', 'failure']]) {
    const fact = key === 'user' && corrected ? facts.corrected : facts[key];
    let result;
    await until(async () => {
      result = await f.search({ query: fact.split(' ')[0].replace(':', ''), target, ...(target === 'project' ? { project: 'workspace' } : {}) });
      return result.details.count !== 0;
    }, `${target} fact to become searchable after Markdown persistence`);
    assert.equal(result.details.count, 1, JSON.stringify(result));
    assert.ok(result.details.output.includes(fact));
    assert.ok(result.details.output.includes(target === 'project' ? 'scope=project:workspace' : 'scope=global') || target === 'failure');
    matches++;
  }
  const missing = await f.search({ query: facts.excluded.split(' ')[0] });
  assert.equal(missing.details.count, 0, 'unrelated clone facts are not imported');
  return { matches, excludedMatches: missing.details.count };
}

async function run() {
  if (skills) {
    const web = scenario !== 'skills-classic';
    if (web) {
      process.env.CODEFLARE_PI_WEB_DAEMON = '1';
      const helper = await start({ managed: true, web: true, parentSession: join(agentDir, 'sessions/root.jsonl') });
      assert.deepEqual(helper.session.getAllTools().map(tool => tool.name)
        .filter(name => /^(?:skill_manage$|memory_|session_search$)/.test(name)), [], 'helpers have no Hermes skill or fact tools');
    }
    const f = await start({ managed: true, web, sessionCwd: join(cwd, web ? 'web-repo' : 'classic-repo') });
    assert.ok(f.session.getActiveToolNames().includes('skill_manage'), 'managed foreground exposes native skill management');
    const tool = f.session.getAllTools().find(tool => tool.name === 'skill_manage');
    assert.match(tool.parameters.properties.scope.description, /Both .*global.*project.*owner-wide library/);
    assert.match(tool.description, /Both inputs save to the same owner-wide library/);
    assert.ok(tool.promptGuidelines.some(line => line.includes('Both inputs save owner-wide')));
    const root = join(agentDir, 'pi-hermes-memory/skills');
    const name = 'calibration-ledger';
    const id = `global:${name}`;
    const path = join(root, name, 'SKILL.md');
    const expected = new Map([
      [name, path],
      ['governed-fixture', join(agentDir, 'skills/alternate-governed-directory/SKILL.md')],
      ['excluded-governed', join(root, 'excluded-governed/SKILL.md')],
    ]);
    if (scenario === 'skills-web') {
      expected.set('cobalt-notes', join(root, 'cobalt-notes/SKILL.md'));
      expected.set('amber-checklist', join(root, 'amber-checklist/SKILL.md'));
    }
    const verifyDiscovery = async phase => {
      for (const [skill, file] of expected) {
        assert.deepEqual(f.discoveredSkills().filter(item => item.name === skill).map(item => item.filePath), [file], phase);
      }
      await promptText(f, `Check skill discovery at ${phase}.`);
      for (const [skill, file] of expected) {
        const found = await f.mutate('capability', { query: `skill:${skill}` });
        assert.equal(found.details.recommended?.filePath, file, phase);
      }
    };
    await verifyDiscovery('startup');
    const shadowed = join(root, 'governed-fixture/SKILL.md');
    const beforeShadowed = readFileSync(shadowed, 'utf8');
    const governedFile = expected.get('governed-fixture');
    const beforeGoverned = readFileSync(governedFile, 'utf8');
    const numberedLearned = join(root, 'numbered-learned/SKILL.md');
    const numberedGoverned = join(agentDir, 'skills/numbered-governed/SKILL.md');
    assert.equal(f.discoveredSkills().find(skill => skill.name === 'numbered-learned')?.filePath, numberedLearned);
    assert.equal(f.discoveredSkills().find(skill => skill.name === '123')?.filePath, numberedGoverned);
    const beforeNumberedLearned = readFileSync(numberedLearned, 'utf8');
    const beforeNumberedGoverned = readFileSync(numberedGoverned, 'utf8');
    for (const args of [{ action: 'patch', section: 'Procedure' }, { action: 'update' }]) {
      const currentConflict = await f.mutate('skill_manage', { ...args, skill_id: 'global:governed-fixture', content: 'Use the revised procedure.' }, false);
      assert.match(currentConflict.details.error, /A governed skill has this name/);
      assert.equal(readFileSync(shadowed, 'utf8'), beforeShadowed);
      assert.equal(readFileSync(governedFile, 'utf8'), beforeGoverned);
      const savedConflict = await f.mutate('skill_manage', { ...args, skill_id: 'global:numbered-learned', content: 'Use the revised procedure.' }, false);
      assert.match(savedConflict.details.error, /A governed skill has this name/);
      assert.equal(readFileSync(numberedLearned, 'utf8'), beforeNumberedLearned);
      assert.equal(readFileSync(numberedGoverned, 'utf8'), beforeNumberedGoverned);
    }
    if (scenario === 'skills-web') {
      await f.mutate('skill_manage', { action: 'delete', skill_id: 'global:numbered-learned' });
      assert.equal(existsSync(numberedLearned), false);
      assert.equal(readFileSync(numberedGoverned, 'utf8'), beforeNumberedGoverned);
    }
    const saveAndUse = async (args, slug, body) => {
      skillCalls = [
        { name: 'skill_manage', args },
        { name: 'capability', args: { query: `skill:${slug}` } },
        { name: 'read', args: { path: join(root, slug, 'SKILL.md') } },
      ];
      await promptText(f, 'Save and find the procedure in this run.');
      assert.deepEqual(skillCalls, []);
      const file = join(root, slug, 'SKILL.md');
      const results = requests.at(-1).messages.filter(message => message.role === 'tool').slice(-3);
      const saved = JSON.parse(text(results[0]));
      assert.equal(saved.success, true);
      assert.equal(saved.path, file);
      assert.equal(saved.skillId, `global:${slug}`);
      assert.equal(saved.scope, 'global');
      assert.ok(text(results[1]).includes(`Next: read(${JSON.stringify(file)})`), 'capability finds the saved skill in the same model run');
      if (args.description) assert.ok(text(results[1]).includes(args.description), 'capability sees the current description');
      assert.ok(text(results[2]).includes(body), 'the next read uses the current skill body without a reload');
    };
    await saveAndUse({ action: 'update', skill_id: 'global:excluded-governed', content: '# Edit eligible learned winner' },
      'excluded-governed', '# Edit eligible learned winner');
    const longSlug = `${'a'.repeat(63)}-`;
    await saveAndUse({ action: 'create', scope: 'global', name: `${longSlug}tail`, description: 'Label fluorescent spectra.', content: '# Compare spectra' },
      longSlug, '# Compare spectra');
    expected.set(longSlug, join(root, longSlug, 'SKILL.md'));
    for (const [action, slug] of [['patch', 'late-patch'], ['update', 'late-update']]) {
      const directory = join(root, slug);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'SKILL.md'), `---\nname: ${slug}\ndescription: Inspect the newly available fixture.\n---\n# Before revision\n`);
      assert.ok(!f.discoveredSkills().some(skill => skill.name === slug));
      await saveAndUse({ action, skill_id: `global:${slug}`, ...(action === 'patch' ? { section: 'Procedure' } : {}),
        content: 'Immediate revised procedure.' }, slug, 'Immediate revised procedure.');
      expected.set(slug, join(directory, 'SKILL.md'));
    }
    const repair = join(root, 'repair-fixture/SKILL.md');
    mkdirSync(join(root, 'repair-fixture'), { recursive: true });
    writeFileSync(repair, '---\nname: repair-fixture\ndescription: Note: malformed YAML\n---\n# Keep this body\n');
    await f.mutate('skill_manage', { action: 'update', skill_id: 'global:repair-fixture', description: 'Repair the metadata header.' });
    const repaired = readFileSync(repair, 'utf8');
    assert.equal(sdk.parseFrontmatter(repaired).frontmatter.description, 'Repair the metadata header.');
    assert.match(repaired, /# Keep this body/);
    await f.mutate('skill_manage', { action: 'delete', skill_id: 'global:governed-fixture' }, false);
    assert.equal(readFileSync(shadowed, 'utf8'), beforeShadowed);
    assert.equal(readFileSync(governedFile, 'utf8'), beforeGoverned);
    for (const [scope, slug, description] of web ? [
      ['global', 'cedar-inventory', 'Verify the cedar inventory.'],
      ['project', 'marble-survey', 'Review the marble survey.'],
    ] : [
      ['global', 'cobalt-notes', 'Read the cobalt notes.'],
      ['project', 'amber-checklist', 'Review the amber checklist.'],
    ]) {
      await f.mutate('skill_manage', { action: 'create', name: 'reserved-governed', description, scope, content: '# Must not save' }, false);
      assert.equal(existsSync(join(root, 'reserved-governed/SKILL.md')), false);
      await saveAndUse({ action: 'create', name: slug, description, scope, content: '# New procedure' }, slug, '# New procedure');
      const file = join(root, slug, 'SKILL.md');
      expected.set(slug, file);
    }
    if (scenario === 'skills-web') {
      for (const slug of ['cobalt-notes', 'amber-checklist']) {
        await f.mutate('skill_manage', { action: 'patch', skill_id: `global:${slug}`, section: 'Verification', content: 'Verified in another checkout.' });
        assert.match(readFileSync(expected.get(slug), 'utf8'), /Verified in another checkout/);
      }
      await saveAndUse({ action: 'update', skill_id: 'global:cobalt-notes', content: '# Updated in another repository' }, 'cobalt-notes', '# Updated in another repository');
    }
    const surface = web ? 'Pi Web' : 'Classic Pi';
    await saveAndUse({ action: 'patch', skill_id: id, section: 'Procedure', content: `Patched in ${surface}.` }, name, `Patched in ${surface}.`);
    await saveAndUse({ action: 'update', skill_id: id, description: `Ledger procedure updated in ${surface}.`, content: `# Updated in ${surface}` }, name, `# Updated in ${surface}`);
    const edited = sdk.parseFrontmatter(readFileSync(path, 'utf8')).frontmatter;
    assert.equal(edited.metadata.owner, 'observatory');
    assert.equal(edited['allowed-tools'], 'read');
    assert.equal(existsSync(join(f.session.sessionManager.getCwd(), '.agents/skills')), false);
    await f.session.reload();
    await verifyDiscovery('reload');
    assert.equal(existsSync(join(workspaceMemoryDir, 'skills', name, 'SKILL.md')), false);
    return { verified: true };
  }
  if (liveIndex) {
    const web = scenario === 'web-live-index';
    if (web) process.env.CODEFLARE_PI_WEB_DAEMON = '1';
    const f = await start({ managed: true, web });
    assert.ok((await f.search({ query: facts.global.split(' ')[0] })).details.output.includes(facts.global));
    const marker = 'TranscriptQuartz';
    await promptText(f, `${marker} is searchable before shutdown.`);
    const db = openDatabase();
    try {
      await until(() => db.prepare('SELECT rowid FROM message_fts WHERE message_fts MATCH ?').get(marker),
        'the live foreground transcript to become searchable');
    } finally { db.close(); }
    await until(async () => {
      const indexed = await f.search({ query: marker }, 'session_search');
      return indexed.details.count === 1 && indexed.content.some(part =>
        part.type === 'text' && part.text.includes(`${marker} is searchable before shutdown.`));
    }, 'session_search to return the persisted message before shutdown');
    await f.session.prompt('/memory-index-sessions');
    assert.ok(notifications.some(n => /session indexing complete/i.test(n.message)));
    assert.equal(existsSync(join(agentDir, 'pi-hermes-memory/sessions.db')), false, 'no agent-wide history database');
    assert.equal((await f.search({ query: marker }, 'session_search')).details.count, 1);
    assert.equal((await f.search({ query: facts.excluded.split(' ')[0] }, 'session_search')).details.count, 0);
    await promptText(f, 'BeforeReloadQuartz remains searchable when the index drains.');
    await f.session.reload();
    const drained = openDatabase();
    const manager = f.session.sessionManager;
    const transcript = manager.getSessionFile();
    assert.ok(transcript);
    const recovered = 'InterruptedQuartz';
    // Simulate the durable receipt and complete on-disk entry left by an
    // interrupted pass; the new owner has not initialized Hermes yet.
    try {
      assert.ok(drained.prepare('SELECT rowid FROM message_fts WHERE message_fts MATCH ?').get('BeforeReloadQuartz'));
      assert.equal(drained.prepare('UPDATE session_files SET size = -1 WHERE path = ?').run(transcript).changes, 1);
      appendFileSync(transcript, JSON.stringify({ type: 'message', id: 'recovery1', timestamp: new Date().toISOString(),
        message: { role: 'user', content: `${recovered} was saved before the interruption.` } }) + '\n');
      assert.equal(drained.prepare('SELECT rowid FROM message_fts WHERE message_fts MATCH ?').get(recovered), undefined);
      assert.ok((await f.search({ query: facts.global.split(' ')[0] })).details.output.includes(facts.global));
      await until(() => drained.prepare(`SELECT rowid FROM message_fts WHERE message_fts MATCH ?
        AND EXISTS (SELECT 1 FROM session_files WHERE path = ? AND size >= 0)`).get(recovered, transcript),
      'managed initialization to recover the current transcript before another conversation turn');
    } finally { drained.close(); }
    await f.session.reload();
    const stale = 'RestoredQuartz';
    appendFileSync(transcript, JSON.stringify({ type: 'message', id: 'recovery2', timestamp: new Date().toISOString(),
      message: { role: 'user', content: `${stale} predates this foreground binding.` } }) + '\n');
    assert.ok((await f.search({ query: facts.global.split(' ')[0] })).details.output.includes(facts.global));
    const restored = openDatabase();
    try {
      await until(() => restored.prepare(`SELECT rowid FROM message_fts WHERE message_fts MATCH ?
        AND EXISTS (SELECT 1 FROM session_files WHERE path = ? AND size >= 0)`).get(stale, transcript),
      'first use to index the bound transcript even without an interrupted receipt or another turn');
      assert.equal((await f.search({ query: stale }, 'session_search')).details.count, 1);
    } finally { restored.close(); }
    await promptText(f, 'AfterReloadQuartz is indexed by the new foreground owner.');
    const reopened = openDatabase();
    try {
      await until(() => reopened.prepare('SELECT rowid FROM message_fts WHERE message_fts MATCH ?').get('AfterReloadQuartz'),
        'the first post-reload entry to be searchable');
    } finally { reopened.close(); }
    if (web) {
      const marker = 'WebForegroundQuartz';
      const fact = `${marker} is saved from the bound Web session.`;
      assert.equal((await f.mutate('memory_add', { target: 'project', content: fact })).details.warning, undefined);
      assert.ok(markdown().workspace.includes(fact));
      assert.ok((await f.search({ query: marker, target: 'project' })).details.output.includes(fact));
      await f.close();
      return { searchableBeforeShutdown: true };
    }
    const input = join(home, 'overlap.jsonl');
    const ts = new Date().toISOString();
    const header = { type: 'session', id: 'overlap-fixture', timestamp: ts, cwd };
    writeFileSync(input, [header, ...Array.from({ length: 6000 }, (_, i) => ({
      type: 'message', id: `overlap${i}`, timestamp: ts,
      message: { role: 'user', content: `overlap ${i} ` + 'alpha bravo charlie delta echo foxtrot golf hotel '.repeat(24) },
    }))].map(row => JSON.stringify(row) + '\n').join(''));
    const writer = new Worker(join(agentDir, 'npm/node_modules/pi-hermes-memory/src/handlers/codeflare-live-index-worker.mjs'));
    async function publishOverlap() {
      const job = { input, database: databasePath, sessionId: header.id };
      // Match the live coordinator's single retry for a busy or changed index.
      for (let attempt = 0; ; attempt++) {
        writer.postMessage(job);
        const [result] = await once(writer, 'message');
        if (!result.error) return;
        if (!result.retry || attempt > 0) throw new Error(result.error);
        await delay(125);
      }
    }
    const overlap = openDatabase();
    try {
      const rows = overlap.prepare('SELECT COUNT(*) AS count FROM messages WHERE session_id = ?');
      const count = () => rows.get(header.id).count;
      const complete = publishOverlap();
      void complete.catch(() => {});
      await until(() => count() > 0 && count() < 6000, 'a rebuild to publish its first batch');
      for (let i = 0; i < 10; i++) {
        const token = `ForegroundQuartz${i}`;
        const fact = `${token} remains writable during transcript indexing.`;
        const saved = await f.mutate('memory_add', { target: 'project', content: fact });
        assert.ok(markdown().workspace.includes(fact));
        assert.equal(saved.details.warning, undefined, JSON.stringify(saved.details));
        assert.ok((await f.search({ query: token, target: 'project' })).details.output?.includes(fact),
          'the foreground save must be searchable, not just written to Markdown');
        if (i === 0) assert.ok(count() < 6000, 'the first fact becomes searchable before the final batch');
      }
      await complete;
      assert.equal(count(), 6000);
    } finally { overlap.close(); await writer.terminate(); }
    return { searchableBeforeShutdown: true };
  }
  if (scenario === 'capture' || scenario === 'web-capture') {
    const web = scenario === 'web-capture';
    if (web) process.env.CODEFLARE_PI_WEB_DAEMON = '1';
    const f = await start({ managed: true, web });
    for (const name of ['memory_search', 'memory_add', 'memory_replace']) assert.ok(f.session.getActiveToolNames().includes(name));
    await f.session.sendCustomMessage({ customType: 'subagent-notification', content: generatedCanary, display: false });
    await promptText(f, `For this observatory work: ${facts.user}`);
    assert.ok(wireText(requests.at(-1)).includes(generatedCanary), 'the ordinary foreground request receives the generated notification');
    await promptText(f, `The calibration reference is: ${facts.global}`);
    await promptText(f, `The current shared workspace uses: ${facts.workspace} Prior import finding: ${facts.lesson}`);
    await until(() => Object.keys(paths).every(key => readMarkdownWhileSaving(key)?.includes(facts[key])),
      'background review to save all four genuine facts');
    reviewSaved = true;
    await verifySearch(f);
    expectedModel = 'fixture-after-switch';
    await f.session.setModel(f.nextModel);
    await promptText(f, `Actually, use this preference instead: ${facts.corrected}`);
    await until(() => {
      const user = readMarkdownWhileSaving('user');
      return user?.includes(facts.corrected) && !user.includes(facts.user);
    }, 'stock correction replacement');
    correctionSaved = true;
    assert.deepEqual(primaryMemoryWrites, []);
    assert.ok(!f.session.messages.some(message => message.role === 'assistant' && message.content.some(part => part.type === 'toolCall')),
      'no primary model tool call can account for the durable writes');
    const before = markdown();
    const helper = await start({ managed: true, web, parentSession: join(agentDir, 'sessions/root.jsonl') });
    childMode = true;
    assert.equal(helper.session.getActiveToolNames().some(name => name.startsWith('memory_')), false);
    for (let i = 0; i < 4; i++) await promptText(helper, `Helper review task ${i}. Do not learn this task as user facts. ${facts.excluded}`);
    const helperBodies = requests.slice(-4);
    for (const body of helperBodies) for (const key of ['corrected', 'global', 'workspace']) assert.ok(!wireText(body).includes(facts[key]));
    assert.deepEqual(markdown(), before);
    return { reviewSaved, correctionSaved, primaryMemoryWrites, childHasMemoryTools: false, childLeakedContext: false, childChangedMarkdown: false };
  }
  if (scenario === 'manual') {
    const f = await start({ managed: true });
    const before = markdown();
    await f.session.prompt('/memory-maintenance pause');
    assert.ok(notifications.some(n => /maintenance paused/i.test(n.message)));
    await f.session.prompt('/memory-maintenance status');
    assert.ok(notifications.some(n => /state: paused/i.test(n.message)));
    assert.equal(existsSync(databasePath), false, 'cold maintenance controls do not initialize storage');
    // A fresh store has no prior snapshots or ledger history for this entry.
    const snapshot = join(workspaceMemoryDir, `.MEMORY.md.recovery-${Date.now()}-12345678-abcd-4321-8765-123456789abc`);
    writeFileSync(snapshot, 'SnapshotOnlyQuartz appeared only in the recovery copy.');
    await f.session.prompt('/memory-reconcile');
    const report = notifications.find(n => /stores scanned: 2/i.test(n.message));
    assert.match(report?.message, /snapshot-only entries: 1\b/i);
    assert.match(report.message, /unknown provenance: 1\b/i);
    assert.deepEqual(markdown(), before);
    assert.equal((await f.search({ query: 'SnapshotOnlyQuartz', target: 'project' })).details.count, 0);
    assert.equal(requests.length, 0);
    await f.session.prompt('/memory-consolidate');
    const after = markdown();
    for (const key of Object.keys(paths)) {
      assert.ok(after[key].length < before[key].length);
      if (key !== 'lesson') assert.equal(after[key].trim(), facts[key], `retained ${key} fact`);
    }
    const failures = after.lesson.trim().split('\n§\n');
    assert.equal(failures.length, 2);
    assert.ok(failures.some(line => line.includes(facts.lesson) && line.includes('Bearer example-only-example-only-placeholder')));
    for (const [fact, project] of [[facts.lesson, null], ['WorkspaceQuartz: check manifests.', 'workspace']]) {
      const entry = failures.find(line => line.includes(fact));
      assert.ok(entry, `retained ${fact}`);
      assert.equal(entry.includes('project64=d29ya3NwYWNl'), project !== null);
      const result = await f.search({ query: fact.split(':')[0], target: 'failure', project });
      assert.equal(result.details.count, 1, JSON.stringify(result));
      assert.ok(result.details.output.includes(project ? 'scope=project:workspace' : 'scope=global'));
    }
    for (const dir of [memoryDir, workspaceMemoryDir]) {
      const ledger = readFileSync(join(dir, '.memory-ledger.jsonl'), 'utf8');
      assert.doesNotMatch(ledger, /RedundantQuartz/);
      assert.ok(ledger.trim().split('\n').some(line => JSON.parse(line).op === 'remove'));
    }
    await f.session.prompt('/memory-maintenance resume');
    assert.ok(notifications.some(n => /maintenance resumed/i.test(n.message)));
    await f.session.reload();
    assert.equal((await f.search({ query: 'RedundantQuartz' })).details.count, 0);
    assert.deepEqual(markdown(), after, 'manual consolidation survives reload');
    return { compacted: Object.keys(after).length };
  }
  if (scenario === 'large') {
    const before = markdown();
    const f = await start({ managed: true });
    assert.equal(f.session.sessionManager.getCwd(), join(cwd, 'unrelated-clone'));
    for (const [key, target] of [['user', 'user'], ['global', 'memory'], ['workspace', 'project']]) {
      assert.ok(before[key].length > 5000, `${target} starts above the former injection limit`);
      const original = await f.search({ query: facts[key].split(' ')[0], target });
      assert.equal(original.details.count, 1);
      assert.ok(original.details.output.includes(facts[key]));
      if (target === 'project') assert.ok(original.details.output.includes('scope=project:workspace'), 'clone cwd still recalls shared workspace');
      const token = `Probe${facts[key].split(' ')[0]}`;
      const added = `${token} calibration record is amber.`;
      const replaced = `${token} calibration record is violet.`;
      await f.mutate('memory_add', { target, content: added });
      let found = await f.search({ query: token, target });
      assert.equal(found.details.count, 1);
      assert.ok(found.details.output.includes(added));
      await f.mutate('memory_replace', { target, old_text: added, content: replaced });
      found = await f.search({ query: token, target });
      assert.equal(found.details.count, 1);
      assert.ok(found.details.output.includes(replaced));
      assert.ok(!found.details.output.includes(added));
      await f.mutate('memory_remove', { target, old_text: replaced });
      assert.equal((await f.search({ query: token, target })).details.count, 0, 'removed entries cannot be recalled');
      assert.equal(markdown()[key], before[key], 'add/replace/remove restores the original large Markdown byte-for-byte');
      assert.ok((await f.search({ query: facts[key].split(' ')[0], target })).details.output.includes(facts[key]));
    }
    assert.deepEqual(markdown(), before);
    for (const dir of [memoryDir, workspaceMemoryDir]) {
      assert.equal(existsSync(join(dir, '.overflow-episodes.json')), false, 'no automatic sweep is armed');
      const ledger = readFileSync(join(dir, '.memory-ledger.jsonl'), 'utf8');
      assert.doesNotMatch(ledger, /calibration record/);
      const ops = ledger.trim().split('\n').map(line => JSON.parse(line).op);
      assert.ok(ops.includes('ack') && ops.includes('remove'));
    }
    assert.equal(requests.length, 0, 'search/CRUD over a large policy-only store needs no consolidation/provider');
    return { searchableScopes: 3, crudScopes: 3, originalsPreserved: true, providerRequests: requests.length };
  }
  if (scenario === 'context') {
    // Keep the canaries stable: stock search reads SQLite, reconciled at initialization
    // and by native mutations, not by watching arbitrary live Markdown edits.
    // Native large-store CRUD and automatic correction have separate scenarios.
    const initialMarkdown = markdown();
    const f = await start({ context: true, managed: true });
    assert.equal(f.session.sessionManager.getCwd(), join(cwd, 'unrelated-clone'));
    assert.ok(initialMarkdown.user.length > 5000, 'initial request starts with a valid over-limit store');
    await promptText(f, 'HERMES_TASK_EVIDENCE: analyze the calibration procedure.');
    assertNoAutomaticFacts(requests.at(-1));
    assertNoSizeWarnings();
    assert.ok(markdown().user.length > 5000);
    await promptText(f, 'HERMES_TASK_EVIDENCE: continue the ordinary analysis.');
    assertNoAutomaticFacts(requests.at(-1));
    assertNoSizeWarnings();
    const beforeUserTurns = f.session.messages.filter(message => message.role === 'user').length;
    let compactionResult;
    // Native compaction may summarize both history and a split-turn prefix.
    // Only its public completion event moves the provider into retry mode.
    const unsubscribe = f.session.subscribe(event => {
      if (event.type === 'compaction_start') contextPhase = 'summary';
      if (event.type === 'compaction_end') {
        compactionResult = event;
        contextPhase = event.willRetry ? 'retry' : 'compaction-failed';
      }
    });
    // The automatic retry must not expose stored facts or full-file data
    // without explicit recall and without any further user prompt.
    contextPhase = 'overflow';
    await promptText(f, 'HERMES_TASK_EVIDENCE: finish the interrupted analysis.');
    unsubscribe();
    assert.deepEqual(providerFailures, []);
    assert.ok(compactionResult?.result, compactionResult?.errorMessage ?? 'the public compaction event must report a result');
    assert.equal(compactionResult.aborted, false);
    assert.equal(compactionResult.willRetry, true);
    assert.equal(contextPhase, 'finished');
    assert.ok(f.session.sessionManager.getEntries().some(entry => entry.type === 'compaction'), 'real SDK recorded compaction');
    assert.ok(f.session.messages.filter(message => message.role === 'user').length <= beforeUserTurns + 1,
      'automatic continuation required no new user prompt');
    const persistedReferenceCopies = f.session.sessionManager.getEntries().filter(entry => entry.type === 'message'
      && [facts.user, facts.corrected, facts.global, facts.workspace].some(fact => text(entry.message).includes(fact))).length;
    assert.equal(persistedReferenceCopies, 0, 'unsolicited stored facts are not persisted to the session tree');
    assertNoAutomaticFacts(requests.at(-1));
    assertNoSizeWarnings();
    assert.ok(markdown().user.length > 5000);
    assert.deepEqual(markdown(), initialMarkdown, 'requests and compaction preserve all original Markdown byte-for-byte');
    const beforeSearch = requests.length;
    const recalled = await f.search({ query: facts.user.split(' ')[0], target: 'user' });
    assert.equal(recalled.details.count, 1);
    assert.ok(recalled.details.output.includes(initialMarkdown.user), 'explicit native search returns the complete large stored entry');
    assert.ok(recalled.details.output.includes(facts.roleCanary), 'role-like stored text stays retrievable as tool data, not unsolicited system authority');
    assert.equal(requests.length, beforeSearch, 'read-only explicit search needs no model request');
    return { initialAndSubsequentWithoutFacts: true, compactedAndRetried: true, postCompactionWithoutFacts: true,
      sizeWarnings: 0, explicitSearchReturnedFact: true, persistedReferenceCopies };
  }
  if (scenario === 'web') {
    process.env.CODEFLARE_PI_WEB_DAEMON = '1';
    const child = await start({ managed: true, web: true, parentSession: join(agentDir, 'sessions/root.jsonl') });
    assert.equal(child.session.getActiveToolNames().includes('memory_add'), false);
    const foreground = await start({ managed: true, web: true });
    assert.ok(foreground.session.getActiveToolNames().includes('memory_add'));
    const result = await verifySearch(foreground);
    const webFact = 'WebQuartz marks the foreground handoff.';
    await foreground.mutate('memory_add', { target: 'project', content: webFact });
    assert.ok(markdown().workspace.includes(webFact));
    await foreground.session.reload();
    assert.ok(foreground.session.getActiveToolNames().includes('memory_add'), 'reload releases the old owner before binding its replacement');
    const saved = await foreground.search({ query: 'WebQuartz', target: 'project' });
    assert.ok(saved.details.output.includes(webFact));
    await foreground.close();
    const next = await start({ managed: true, web: true });
    assert.ok(next.session.getActiveToolNames().includes('memory_add'), 'the next foreground attaches after the writer retires');
    assert.ok((await next.search({ query: 'WebQuartz', target: 'project' })).details.output.includes(webFact));
    assert.deepEqual(requests, []);
    assert.equal(existsSync(join(home, '.cache/pi-hermes-memory/owners', `${process.pid}.json`)), false,
      'the shared daemon is not a Classic process shutdown target');
    return result;
  }
  assert.ok(['cold', 'warm', 'recall', 'managed'].includes(scenario));
  if (scenario === 'cold') assert.equal(existsSync(databasePath), false, 'fixture begins with canonical Markdown only');
  const f = await start({ managed: true });
  const databaseOpenedAtStartup = existsSync(databasePath);
  if (scenario === 'managed') {
    assert.equal(f.session.sessionManager.getCwd(), join(cwd, 'unrelated-clone'), 'memory scope must not change the real session cwd');
    const helper = await start({ managed: true, parentSession: join(agentDir, 'sessions/root.jsonl') });
    assert.equal(helper.session.getActiveToolNames().some(name => name.startsWith('memory_')), false,
      'the default adapter keeps an in-process child from acquiring the foreground package');
  }
  const result = await verifySearch(f, { corrected: scenario === 'recall' });
  const legacyMatches = scenario === 'cold'
    ? (await f.search({ query: 'LegacyWorkspaceImportCanary', target: 'project' })).details.count : undefined;
  const db = openDatabase();
  try {
    const excluded = db.prepare('SELECT count(*) AS count FROM messages WHERE content LIKE ?').get(`%${facts.excluded}%`);
    assert.equal(excluded.count, 0, 'historical transcript backfill remains disabled');
    const rows = db.prepare('SELECT target, project, content FROM memories').all();
    for (const key of ['global', 'workspace', 'lesson']) assert.ok(rows.some(row => row.content.includes(facts[key])));
    if (scenario === 'cold') {
      assert.equal(readFileSync(paths.workspace, 'utf8'), facts.workspace);
      assert.ok(!rows.some(row => row.content.includes('LegacyWorkspaceImportCanary')));

      const legacyDir = join(agentDir, 'legacy-pilot');
      const legacyFile = join(legacyDir, 'MEMORY.md');
      const legacyFact = 'LegacyRepairCanary is outside the admitted root.';
      mkdirSync(legacyDir);
      writeFileSync(legacyFile, legacyFact);
      const repairFact = 'AdmittedRepairCanary is inside the admitted root.';
      const repairDir = join(work, 'Projects/admitted-pilot');
      const repairFile = join(repairDir, 'MEMORY.md');
      mkdirSync(repairDir);
      writeFileSync(repairFile, repairFact);
      const countRows = db.prepare('SELECT COUNT(*) AS count FROM memories WHERE instr(content, ?) > 0');
      await f.session.prompt('/memory-sync-markdown');
      assert.equal(countRows.get('AdmittedRepairCanary').count, 1);
      assert.equal(countRows.get('LegacyRepairCanary').count, 0);
      assert.equal((await f.search({ query: 'AdmittedRepairCanary' })).details.count, 1);
      assert.equal((await f.search({ query: 'LegacyRepairCanary' })).details.count, 0);
      assert.equal(readFileSync(legacyFile, 'utf8'), legacyFact);
      rmSync(repairDir, { recursive: true });
      await f.session.prompt('/memory-sync-markdown');
      assert.equal(countRows.get('AdmittedRepairCanary').count, 0);
      assert.equal(countRows.get('LegacyRepairCanary').count, 0);
      assert.equal((await f.search({ query: 'AdmittedRepairCanary' })).details.count, 0);

      // A fixture-owned marker proves reopening reuses the existing native
      // database rather than rebuilding a lookalike with the same facts.
      db.exec('CREATE TABLE hermes_native_warm_marker (value TEXT NOT NULL)');
      db.prepare('INSERT INTO hermes_native_warm_marker VALUES (?)').run(facts.global);
      writeFileSync(join(home, 'warm-inode.json'), JSON.stringify({ ino: statSync(databasePath).ino }));
    }
    if (scenario === 'warm') {
      assert.equal(statSync(databasePath).ino, JSON.parse(readFileSync(join(home, 'warm-inode.json'), 'utf8')).ino);
      assert.equal(db.prepare('SELECT value FROM hermes_native_warm_marker').get().value, facts.global);
    }
  } finally { db.close(); }
  assert.equal(requests.length, 0);
  const ownerRegistered = scenario === 'managed' && existsSync(join(home, '.cache/pi-hermes-memory/owners', `${process.pid}.json`));
  return { ...result, legacyMatches, databaseOpenedAtStartup, providerRequests: requests.length, reusedNativeDatabase: scenario === 'warm', recalledCorrection: scenario === 'recall', ownerRegistered };
}

try {
  const result = await run();
  assert.deepEqual(providerFailures, []);
  assert.deepEqual(errors, []);
  console.log(`HERMES_NATIVE_RESULT=${JSON.stringify(result)}`);
  for (const session of sessions) session.dispose();
  // There is no public SDK shutdown emitter. Exit this isolated worker only
  // after all observed writes/search assertions finish; no graceful-flush claim.
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
