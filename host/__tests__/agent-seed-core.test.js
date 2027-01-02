import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eligibleSkillSnapshot, searchCapabilities } from '../../preseed/agents/pi/extensions/capability-helpers.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const coreUrl = pathToFileURL(join(repoRoot, 'scripts/agent-seed-core.mjs')).href;
const wrapperUrl = pathToFileURL(join(repoRoot, 'scripts/generate-agent-seed.mjs')).href;
const generatedPath = join(repoRoot, 'src/lib/agent-seed.generated.ts');

// REQ-AGENT-147: the image generator and the private release workflow share
// one side-effect-free compiler. These tests cross the public module boundary;
// deleting the core, restoring import-time generation, or changing generated
// bytes makes them fail.
describe('shared agent seed compiler', () => {
  const hermesTools = [
    { name: 'memory_search', description: 'Search extended memory store for relevant entries.' },
    ...['memory_add', 'memory_replace', 'memory_remove'].map(name => ({
      name, description: 'Save durable information to persistent memory that survives across sessions. Do NOT save task progress.',
    })),
    { name: 'session_search', description: 'Search across past Pi coding sessions for relevant conversation context.' },
    { name: 'skill_manage', description: 'Manage reusable procedures and patterns as Pi-native skills that survive across sessions. After completing a complex task, create a skill. View full content or list.' },
  ];

  it('REQ-AGENT-096 AC2: distinguishes task lists from managing reusable skills', () => {
    const tools = [
      { name: 'todo', description: 'Manage a task list for tracking multi-step progress. Actions: create, update, list, get, delete, clear.' },
      ...hermesTools,
    ];
    for (const query of ['manage my task list', 'tool:manage tasks', 'list tasks']) {
      assert.deepEqual(searchCapabilities({ query, tools })[0]?.nextAction, { action: 'activate-tool', name: 'todo' }, query);
    }
    for (const query of ['manage my skills', 'skill_manage']) {
      assert.equal(searchCapabilities({ query, tools })[0]?.name, 'skill_manage', query);
    }
    assert.deepEqual(searchCapabilities({ query: 'skill:manage my task list', tools }), []);
  });

  it('REQ-MEM-035 AC1/AC6: advanced Pi receives the memory owner and explicit native tool guidance', async () => {
    const { compileAgentSeed } = await import(coreUrl);
    const compiled = await compileAgentSeed({ rootDir: repoRoot });
    const owner = compiled.documents.find(document => document.key === '.pi/agent/extensions/hermes-memory-runtime.ts');
    assert.ok(owner, 'the stock-memory foreground owner must reach the generated Pi inventory');
    assert.deepEqual(owner.modes, ['advanced'], 'default sessions retain their existing memory behavior');
    const instructions = compiled.documents.find(document => document.key === '.pi/agent/AGENTS.md' && document.modes.includes('advanced'));
    assert.ok(instructions, 'advanced Pi must receive generated operational guidance');
    for (const tool of ['memory_search', 'memory_add', 'memory_replace', 'memory_remove']) {
      assert.ok(instructions.content.includes(tool), `native memory instructions must name ${tool}`);
    }
    assert.match(instructions.content, /never (?:persist|save) session-only directions.*temporary branch choices.*task state/i);
    assert.match(instructions.content, /verify changes/i);
    assert.match(instructions.content, /capability[^\n]*memory_search|memory_search[^\n]*capability/,
      'the tool-activation contract must be visible before optional memory schemas are active');
  });
  it('REQ-AGENT-081 AC2: generated seed delivers no retired todo source override or install hook', async () => {
    const { compileAgentSeed } = await import(coreUrl);
    const compiled = await compileAgentSeed({ rootDir: repoRoot });
    // Intentional generated-artifact retirement contract: upstream task state
    // must not be replaced by a managed source payload or installation hook.
    assert.deepEqual(compiled.documents.filter(({ key }) => key.includes('rpiv-todo-session-isolation')), []);
    const piManifest = JSON.parse(await readFile(join(repoRoot, 'preseed/agents/pi/package.json'), 'utf8'));
    assert.equal(piManifest.scripts?.postinstall, undefined);
  });
  it('REQ-AGENT-095: routes the selected Pi inventory without exposing explicit-only workflows', async () => {
    const { compileAgentSeed } = await import(coreUrl);
    const { documents } = await compileAgentSeed({ rootDir: repoRoot });
    const dir = await mkdtemp(join(tmpdir(), 'agent-skill-discovery-'));
    try {
      for (const mode of ['default', 'advanced']) {
        const root = join(dir, mode);
        const loaded = [];
        for (const { key, content, modes } of documents) {
          if (!modes.includes(mode) || !key.startsWith('.pi/agent/')) continue;
          const path = key.slice('.pi/agent/'.length);
          const name = path.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1];
          if (!name && path !== 'capability-skill-policy.json') continue;
          const filePath = join(root, path);
          await mkdir(dirname(filePath), { recursive: true });
          await writeFile(filePath, content);
          if (!name) continue;
          const metadata = content.split('\n---\n', 1)[0];
          const raw = metadata.match(/^description: (.+)$/m)[1];
          loaded.push({
            name, filePath, description: raw.startsWith('"') ? JSON.parse(raw) : raw,
            disableModelInvocation: /^disable-model-invocation: true$/m.test(metadata),
            sourceInfo: { scope: 'user', origin: 'top-level' },
          });
        }
        const skills = eligibleSkillSnapshot(loaded, true, root);
        const search = query => searchCapabilities({ query: `skill:${query}`, tools: [], skills });
        for (const { name, filePath } of skills) {
          assert.deepEqual(search(name)[0]?.nextAction, { action: 'read-skill', path: filePath });
        }
        for (const name of ['skill-authoring', 'review', 'review-scope', 'advisor', 'sdd-init', 'tdd-enforce']) {
          assert.ok(!search(name).some(match => match.name === name), `${mode}: exposed ${name}`);
        }
        assert.deepEqual(search(''), []);
        assert.deepEqual(search('xyzzynonexistent'), []);
        const routes = [
          ['deploy', 'ship'], ['GitHub access denied', 'deploy-credentials'],
          ['deploy-credentials', 'deploy-credentials'], ['implementation plans', 'planning'],
        ];
        if (mode === 'advanced') routes.push(['list R2 objects', 'wrangler'], ['read Worker logs', 'cloudflare']);
        for (const [query, expected] of routes) {
          const result = search(query)[0];
          assert.equal(result?.name, expected, `${mode}: ${query}`);
          assert.equal(result.nextAction.path, join(root, 'skills', expected, 'SKILL.md'));
        }

        // REQ-AGENT-350: absent from the eager catalog, but recommended through capability.
        assert.equal(loaded.find(skill => skill.name === 'execution-graph')?.disableModelInvocation, true, mode);
        const tools = [
          { name: 'todo', description: 'Manage a task list for tracking multi-step progress. Actions: create, update (change status/fields/dependencies), list, get, delete, clear.' },
          { name: 'graphify_query', description: 'Run an explicitly requested knowledge graph query.' },
          { name: 'todo_loop_block', description: 'Block execution until a reply or event.' },
          ...(mode === 'advanced' ? [...hermesTools,
            { name: 'smart_recall', description: "Search this project's memory in the local SQLite graph." },
            { name: 'smart_save_memory', description: 'Save or resolve one durable project fact by ref.' },
          ] : []),
        ];
        const recommend = query => searchCapabilities({ query, tools, skills })[0];
        if (mode === 'advanced') {
          for (const query of ['skill:hermes-memory', 'Hermes memory scope', 'Hermes memory recovery',
            'Hermes memory', 'verify a missing Hermes entry', 'ambiguous Hermes matches']) {
            assert.deepEqual(recommend(query)?.nextAction, {
              action: 'read-skill', path: join(root, 'skills/hermes-memory/SKILL.md'),
            }, query);
          }
          for (const [query, name] of [['delete saved memory', 'memory_remove'], ['recall saved preferences', 'memory_search'],
            ['remember a preference', 'memory_add'], ['correct a saved fact', 'memory_replace'],
            ['forget a preference', 'memory_remove'], ['project continuity', 'smart_recall'],
            ['search indexed conversations', 'session_search'], ['tool:memory_remove', 'memory_remove']]) {
            assert.equal(recommend(query)?.name, name, query);
          }
        } else {
          assert.ok(!skills.some(skill => skill.name === 'hermes-memory'));
        }
        for (const query of ['shellcheck', 'ShellCheck', 'actionlint', 'lint GitHub Actions workflows', 'local lint', 'Vitest', 'Node tests', 'syntax check',
          'parse YAML', 'parse JSON', 'shell-syntax', 'ts-syntax', 'oxlint', 'eslint', 'prettier', 'biome check', 'lock-consistency', 'pi-preseed', 'node-test', 'operator-build',
          'missing test dependencies', 'safe local test setup']) {
          assert.deepEqual(recommend(query)?.nextAction, {
            action: 'read-skill', path: join(root, 'skills/safe-local-checks/SKILL.md'),
          }, `${mode}: ${query}`);
        }
        for (const query of ['Show execution graph.', 'task graph', 'Tasks & Graphs', 'task dependencies', 'visualize progress',
          'what is blocking execution', 'skill:execution-graph', 'Can you show my task dependencies?']) {
          assert.deepEqual(recommend(query)?.nextAction, {
            action: 'read-skill', path: join(root, 'skills/execution-graph/SKILL.md'),
          }, `${mode}: ${query}`);
        }
        assert.equal(recommend('query the knowledge graph')?.name, 'graphify_query');
        for (const query of ['graphify', 'show repository graph', 'query the knowledge graph']) {
          assert.ok(!search(query).some(match => match.name === 'execution-graph'), `${mode}: ${query}`);
        }
        assert.equal(recommend('manage my task list')?.name, 'todo');
        assert.equal(recommend('watch CI checks')?.name, 'ci-monitoring');
        assert.equal(recommend('open pull request')?.name, 'pr-workflow');
        assert.equal(recommend('tool:actionlint'), undefined);

        for (const query of [
          'skill:operator-authoring',
          'Build a Codeflare operator for invoice triage',
          'Create an hourly Renovate PR reviewer for my repository',
          'Build a private Dispatcher for an onboarding user',
          'Can my Enterprise operator use a connected MCP portal?',
          'Update my Dispatcher to skip prereleases',
          'Connect an existing operator to Codeflare',
          'Diagnose a denied Dispatcher run',
          'Could a Dispatcher give me a digest of stable releases every 24 hours?',
        ]) {
          for (const match of [recommend(query), search(query.replace(/^skill:/, ''))[0]]) {
            assert.deepEqual(match?.nextAction, {
              action: 'read-skill', path: join(root, 'skills/operator-authoring/SKILL.md'),
            }, `${mode}: ${query}`);
          }
        }
        // Skill-only search excludes registered tools from term frequencies.
        assert.deepEqual(search('Diagnose a denied Dispatcher run')[0]?.nextAction, {
          action: 'read-skill', path: join(root, 'skills/operator-authoring/SKILL.md'),
        }, mode);
        if (mode === 'advanced') assert.equal(search('Diagnose Browser Run navigation')[0]?.name, 'browser-run');
        assert.equal(recommend('Create a website for my bakery')?.name, 'ship', mode);
        for (const query of ['Build a Kubernetes operator for my cluster', 'Run the existing Review operator on this PR',
          'Review this Renovate PR', 'Configure Renovate to open PRs every hour']) {
          assert.notEqual(recommend(query)?.name, 'operator-authoring', `${mode}: ${query}`);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('projects one operator router with private, management and administration guides in both modes', async () => {
    const { compileAgentSeed } = await import(coreUrl);
    const { documents } = await compileAgentSeed({ rootDir: repoRoot });
    const roots = ['.claude', '.codex', '.config/opencode', '.gemini', '.pi/agent'];
    const paths = ['SKILL.md', 'references/brief.md', 'references/contract.md', 'templates/release-brief.md',
      'references/verify.md', 'references/connect.md', 'references/diagnose.md', 'references/manage.md', 'references/administration.md'];
    const expected = roots.flatMap(root => paths.map(path => `${root}/skills/operator-authoring/${path}`)).sort();
    const pi = JSON.parse(await readFile(join(repoRoot, 'preseed/agents/pi/manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(pi).filter(key => key.startsWith('skills/operator-authoring/')), []);
    for (const mode of ['default', 'advanced']) {
      const delivered = documents.filter(doc => doc.modes.includes(mode) && doc.key.includes('/skills/operator-authoring/'));
      assert.deepEqual(delivered.map(doc => doc.key).sort(), expected, mode);
      for (const doc of delivered) assert.ok(doc.content.trim(), `${mode}: ${doc.key}`);
    }
  });

  it('preserves the first fourteen tour destinations and appends Operators', async () => {
    const { compileAgentSeed } = await import(coreUrl);
    const { documents } = await compileAgentSeed({ rootDir: repoRoot });
    const destinations = ['sdd', 'boundary-reviews', 'curation', 'durable-ephemeral', 'terminals', 'browser-ide',
      'zero-trust', 'interceptors', 'secure-web-gateway', 'mcp-portals', 'ai-gateway', 'browser-run',
      'agentic-primitives', 'design', 'operators'];
    // The published menu is a content contract. Only a Pi session can establish which pages a reply loads.
    for (const mode of ['default', 'advanced']) {
      const pages = new Map(documents.filter(doc => doc.modes.includes(mode)).map(doc => [doc.key, doc.content]));
      for (const root of ['.claude', '.codex', '.config/opencode', '.gemini', '.pi/agent']) {
        const tour = `${root}/skills/codeflare-capabilities/`;
        const routes = pages.get(`${tour}SKILL.md`).match(/^\d+\. `references\/[^`]+\.md`$/gm);
        assert.deepEqual(routes, destinations.map((name, i) => `${i + 1}. \`references/${name}.md\``), `${mode}: ${root}`);
        assert.match(pages.get(`${tour}references/overview.md`), /^15\. Operators$/m);
        for (const name of destinations) assert.ok(pages.get(`${tour}references/${name}.md`)?.trim(), `${mode}: ${root}/${name}`);
      }
    }
  });

  it('imports without generating or rewriting the committed image artifact', async () => {
    const before = await stat(generatedPath);
    const beforeBytes = await readFile(generatedPath);

    const core = await import(`${coreUrl}?import-contract=${Date.now()}`);

    assert.equal(typeof core.compileAgentSeed, 'function');
    assert.equal(typeof core.generateAgentSeed, 'function');
    assert.equal(typeof core.computeAgentRuntimeHash, 'function');
    const after = await stat(generatedPath);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(await readFile(generatedPath), beforeBytes);
  });

  it('keeps the CLI wrapper import side-effect free', async () => {
    const before = await stat(generatedPath);
    const beforeBytes = await readFile(generatedPath);

    const wrapper = await import(`${wrapperUrl}?import-contract=${Date.now()}`);

    assert.equal(typeof wrapper.main, 'function');
    const after = await stat(generatedPath);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.deepEqual(await readFile(generatedPath), beforeBytes);
  });

  it('generates byte-identical image output through the shared core', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-seed-core-'));
    try {
      const outputFile = join(dir, 'agent-seed.generated.ts');
      const { generateAgentSeed } = await import(coreUrl);

      const compiled = await generateAgentSeed({ rootDir: repoRoot, outputFile, log: () => undefined });

      assert.equal(compiled.retiredKeys.includes('.pi/agent/mcp.json'), false,
        'generated retirement contract must preserve legacy adapter credentials before migration');
      const migration = compiled.documents.find(({ key }) => key === '.pi/agent/extensions/00-mcp-adapter-config.ts');
      assert.ok(migration, 'image generated artifact must deliver the adapter filename migration');
      assert.deepEqual([...migration.modes].sort(), ['advanced', 'default']);
      assert.match(compiled.runtimeHash, /^[0-9a-f]{64}$/);
      assert.match(compiled.source, new RegExp(`export const PRESEED_RUNTIME_DEPENDENCY_HASH = '${compiled.runtimeHash}';`));
      const licenses = compiled.documents.filter((document) => document.key.endsWith('/LICENSE'));
      assert.ok(licenses.length >= 2);
      assert.ok(licenses.every((document) => document.contentType === 'text/plain; charset=utf-8'));
      // REQ-AGENT-095: delivery preserves original invocation eligibility,
      // even though native catalog visibility is independently suppressed.
      for (const mode of ['default', 'advanced']) {
        const installed = compiled.documents.filter((document) => (
          /^\.pi\/agent\/skills\/[^/]+\/SKILL\.md$/.test(document.key) && document.modes.includes(mode)
        )).length;
        const policies = compiled.documents.filter((document) => (
          document.key === '.pi/agent/capability-skill-policy.json' && document.modes.includes(mode)
        ));
        assert.equal(policies.length, 1);
        const policy = JSON.parse(policies[0].content);
        assert.equal(policy.version, 1);
        assert.equal(policy.skills.length, installed);
        assert.equal(new Set(policy.skills.map((skill) => skill.name)).size, installed);
        assert.equal(new Set(policy.skills.map((skill) => skill.path)).size, installed);
        for (const skill of policy.skills) {
          assert.equal(typeof skill.modelInvocable, 'boolean');
          assert.equal(skill.path, `skills/${skill.name}/SKILL.md`);
          assert.equal(compiled.documents.filter((document) => (
            document.key === `.pi/agent/${skill.path}` && document.modes.includes(mode)
          )).length, 1);
        }
        assert.equal(policy.skills.find((skill) => skill.name === 'codeflare-capabilities').modelInvocable, true);
        // Generated delivery contract: the Pi-native planning skill is eligible
        // in both modes without exporting Pi-only instructions to other agents.
        assert.deepEqual(policy.skills.find((skill) => skill.name === 'planning'), {
          name: 'planning', path: 'skills/planning/SKILL.md', modelInvocable: true,
        });
        assert.equal(policy.skills.find((skill) => skill.name === 'advisor').modelInvocable, false);
        assert.equal(policy.skills.find((skill) => skill.name === 'graphify')?.modelInvocable, mode === 'advanced' ? true : undefined);
      }
      assert.deepEqual(compiled.documents.filter(({ key }) => key.includes('/skills/planning/'))
        .map(({ key, modes }) => ({ key, modes })), [{
          key: '.pi/agent/skills/planning/SKILL.md', modes: ['default', 'advanced'],
        }]);
      // REQ-AGENT-014/341: Pi discovers one directory entry in each mode, with
      // the native Validator role and evidence helper in both profiles.
      for (const mode of ['default', 'advanced']) {
        const delivered = compiled.documents.filter(document => document.modes.includes(mode));
        assert.deepEqual(delivered.map(({ key }) => key)
          .filter(key => key.startsWith('.pi/agent/extensions/todo-validator/')).sort(), [
          '.pi/agent/extensions/todo-validator/index.ts',
          '.pi/agent/extensions/todo-validator/packet.ts',
        ]);
        assert.ok(delivered.some(({ key }) => key === '.pi/agent/agents/todo-validator.md'));
        assert.ok(delivered.some(({ key }) => key === '.pi/agent/skills/rpiv-todo/SKILL.md'));
      }
      const planningNotice = compiled.documents.find(({ key }) => key === '.pi/agent/skills/_licenses/superpowers-MIT.txt');
      assert.deepEqual(planningNotice.modes, ['default', 'advanced']);
      assert.equal(planningNotice.contentType, 'text/plain; charset=utf-8');
      const humanizeDocuments = compiled.documents
        .filter((document) => document.key.includes('/skills/humanize/'))
        .map(({ key, modes }) => ({ key, modes }))
        .sort((left, right) => left.key.localeCompare(right.key));
      assert.deepEqual(humanizeDocuments, [
        '.claude/skills/humanize/reference/findings.md',
        '.claude/skills/humanize/SKILL.md',
        '.codex/skills/humanize/reference/findings.md',
        '.codex/skills/humanize/SKILL.md',
        '.config/opencode/skills/humanize/reference/findings.md',
        '.config/opencode/skills/humanize/SKILL.md',
        '.gemini/skills/humanize/reference/findings.md',
        '.gemini/skills/humanize/SKILL.md',
        '.pi/agent/skills/humanize/reference/findings.md',
        '.pi/agent/skills/humanize/SKILL.md',
      ].map((key) => ({ key, modes: ['advanced'] })));
      // Keep failures bounded rather than printing both multi-megabyte seed payloads.
      assert.ok((await readFile(outputFile)).equals(await readFile(generatedPath)), 'generated image seed is stale');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('binds the release ABI to every managed npm runtime lock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-runtime-hash-'));
    const lockPaths = [
      'preseed/npm-tools/package-lock.json',
      'preseed/agents/claude/browser-run-mcp/package-lock.json',
      'preseed/agents/pi/package-lock.json',
    ];
    const baseline = '{"lockfileVersion":3,"packages":{}}\n';
    try {
      for (const relativePath of lockPaths) {
        const lockPath = join(dir, relativePath);
        await mkdir(dirname(lockPath), { recursive: true });
        await writeFile(lockPath, baseline);
      }
      const { computeAgentRuntimeHash } = await import(coreUrl);
      const first = await computeAgentRuntimeHash(dir);

      assert.match(first, /^[0-9a-f]{64}$/);
      for (const relativePath of lockPaths) {
        const lockPath = join(dir, relativePath);
        await writeFile(lockPath, '{"lockfileVersion":3,"packages":{"node_modules/example":{"version":"1.0.0"}}}\n');
        assert.notEqual(await computeAgentRuntimeHash(dir), first, `${relativePath} must participate in compatibility`);
        await writeFile(lockPath, baseline);
        assert.equal(await computeAgentRuntimeHash(dir), first, 'unchanged runtime locks retain compatibility');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
