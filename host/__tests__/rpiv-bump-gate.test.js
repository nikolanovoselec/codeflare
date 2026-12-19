import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(join(ROOT, '.github/workflows/bump-shadow-pins.yml'), 'utf8');
const job = workflow.slice(workflow.indexOf('\n  pi-extensions:\n'));
function stepBody(name, publication = false) {
  const step = job.split(`      - name: ${name}\n`)[1]?.split('\n      - name: ')[0];
  const [metadata, script] = step?.split('        run: |\n') ?? [];
  const binding = metadata?.match(/^          GH_TOKEN: (.+)$/m)?.[1];
  assert.equal(binding, publication ? '${{ secrets.GITHUB_TOKEN }}' : undefined);
  assert.ok(script, `Missing workflow script: ${name}`);
  return script.split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
}
const apply = stepBody('Apply bump');
const record = stepBody('Record qualification receipt');
const reconstruct = stepBody('Validate receipt and reconstruct bump');
const publish = stepBody('Push bump branch', true);
const names = ['rpiv-advisor', 'rpiv-ask-user-question', 'rpiv-todo'];

function runBump(failure, packageName = '@juicesharp/rpiv-advisor') {
  const questionnaireLane = packageName === '@juicesharp/rpiv-ask-user-question';
  const advisorLane = packageName === '@juicesharp/rpiv-advisor';
  const current = questionnaireLane ? '2.12.0' : advisorLane ? '2.14.0' : '2.15.0';
  const candidate = failure === 'advisor-version' || failure === 'todo-version' ? '2.16.1' : '2.16.0';
  const questionnaireVersion = questionnaireLane ? candidate : '2.12.0';
  const home = mkdtempSync(join(tmpdir(), 'rpiv-bump-gate-'));
  const repo = join(home, 'repo'); const remote = join(home, 'remote.git');
  const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    mkdirSync(repo);
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    git('init'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture');
    git('remote', 'add', 'origin', remote);
    git('config', `url.file://${remote}.insteadOf`, 'https://x-access-token:fixture@github.com/fixture/repo.git');
    for (const file of ['scripts/ci/apply-pi-extension-pin.mjs', 'scripts/ci/semver-forward.mjs',
      'scripts/ci/pi-extension-receipt.mjs', 'scripts/ci/qualify-pi-extension.sh', 'scripts/patch-rpiv-host-peers.mjs', 'scripts/verify-rpiv-host-peers.mjs',
      'scripts/patch-rpiv-todo-completion.mjs', 'scripts/patch-rpiv-question-timeout.mjs', 'scripts/rpiv-question-timeout.mjs', 'scripts/patch-rpiv-advisor-picker.mjs',
      'scripts/ci/smoke-openvscode-sidebar-image.mjs']) {
      mkdirSync(dirname(join(repo, file)), { recursive: true }); cpSync(join(ROOT, file), join(repo, file));
    }
    write(join(repo, 'scripts/regenerate-npm-package-lock.mjs'), '// Registry/install boundary is fixture-owned.\n');
    write(join(repo, 'scripts/generate-agent-seed.mjs'), '');
    write(join(repo, 'src/lib/agent-seed.generated.ts'), 'fixture\n');
    write(join(repo, 'entrypoint.sh'), 'fixture\n');
    write(join(repo, 'host/__tests__/pi-settings-packages.test.js'), 'fixture\n');
    for (const tree of ['preseed/agents/pi', 'preseed/npm-tools']) {
      write(join(repo, tree, 'package.json'), JSON.stringify({ dependencies: { ...(tree === 'preseed/agents/pi' ? { [packageName]: current } : {}), 'unrelated-agent': '3.0.0' } }, null, tree === 'preseed/npm-tools' ? undefined : 2));
      for (const name of tree === 'preseed/agents/pi' ? names : []) write(join(repo, tree, 'node_modules/@juicesharp', name, 'package.json'),
        JSON.stringify({ name: `@juicesharp/${name}`, dependencies: { typebox: '^1.1.24' } }));
      write(join(repo, tree, 'package-lock.json'), '{}');
      const sdk = join(repo, tree, 'node_modules/@earendil-works/pi-coding-agent');
      write(join(sdk, 'package.json'), '{"type":"module"}');
      const broken = failure === 'extension-api'
        ? tree === 'preseed/agents/pi' ? 'api' : null
        : tree === 'preseed/npm-tools' ? failure : null;
      write(join(sdk, 'dist/index.js'), `import { mkdir, writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      export class DefaultResourceLoader {
        async reload() {}
        getExtensions() { return {
          errors: ${JSON.stringify(broken === 'api' ? [{ error: 'changed upstream API' }] : [])},
          warnings: ${JSON.stringify(broken === 'warning' ? [{ warning: 'duplicate host module' }] : [])},
          extensions: [{ tools: new Map(${JSON.stringify((broken === 'tool' ? ['advisor', 'todo'] : ['advisor', 'ask_user_question', 'todo']).map(name => [name, {}]))}) }]
        }; }
      }
      export const SessionManager = { inMemory() {} };
      export async function createAgentSession() {
        let ui;
        return { session: {
          bindExtensions(options) { ui = options.uiContext; },
          getActiveToolNames() { return ['advisor']; },
          dispose() {},
          async prompt() {
            if (${JSON.stringify(broken === 'advisor-behavior')}) return ui.custom();
            let selected = await ui.select('Advisor Tool', ['1. advisor-qualification/picker-0 — Fixture', 'Next page →']);
            if (selected === 'Next page →') {
              selected = await ui.select('Advisor Tool', ['30. advisor-qualification/picker-29 — Fixture', '← Previous page']);
            }
            const effort = await ui.select('Reasoning Level', ['1. high']);
            if (!effort) return;
            const dir = join(process.env.XDG_CONFIG_HOME, 'rpiv-advisor');
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, 'advisor.json'), JSON.stringify({ modelKey: selected.split(' ')[1], effort: effort.split(' ')[1] }));
            ui.notify('Saved fixture selection', 'info');
          },
        } };
      }`);
    }
    // Authentic transforms plus a mocked SDK prove publication gating, not real-SDK compatibility.
    const localModules = join(ROOT, 'preseed/agents/pi/node_modules');
    const modules = existsSync(localModules) ? localModules : '/opt/codeflare/pi-agent/npm/node_modules';
    const todo = join(repo, 'preseed/agents/pi/node_modules/@juicesharp/rpiv-todo');
    for (const file of ['package.json', 'todo.ts', 'index.ts']) cpSync(join(modules, '@juicesharp/rpiv-todo', file), join(todo, file));
    if (failure === 'todo-version') {
      const file = join(todo, 'package.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file)), version: candidate }));
    } else if (failure === 'todo-source') writeFileSync(join(todo, 'todo.ts'), '// unreviewed source drift');
    const advisor = join(repo, 'preseed/agents/pi/node_modules/@juicesharp/rpiv-advisor');
    const advisorArchive = join(ROOT, `host/__fixtures__/rpiv-advisor-${advisorLane ? '2.16.0' : '2.15.0'}.tgz`);
    assert.equal(createHash('sha256').update(readFileSync(advisorArchive)).digest('hex'),
      advisorLane ? 'e672b6ecc402c92251bd3befb4d9175b9122caed72224d5394d3f621275cb177'
        : '3f5be9ad4e29d0efd70fff8c9d0cce9e127e2de0c264b0fd3b15579ef1715faf');
    execFileSync('tar', ['-xzf', advisorArchive, '-C', advisor, '--strip-components=1', '--no-same-owner']);
    if (failure === 'advisor-version') {
      const path = join(advisor, 'package.json');
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), version: candidate }));
    } else if (failure === 'advisor-source') {
      const path = join(advisor, 'advisor/command.ts');
      writeFileSync(path, readFileSync(path, 'utf8') + '\n// source drift\n');
    }
    const archive = join(ROOT, `host/__fixtures__/rpiv-ask-user-question-${questionnaireVersion}.tgz`);
    const archiveSha256 = questionnaireLane
      ? '4105b14ae16008ab1698e15e0e784419af61058488ea90fef4831ad5454023f3'
      : 'f407893638f1893a3730444f467b4edc1924cf2d206ae584f7525e1e8ae860f6';
    assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'),
      archiveSha256, 'reviewed npm archive integrity contract');
    const questionnaire = join(repo, 'preseed/agents/pi/node_modules/@juicesharp/rpiv-ask-user-question');
    execFileSync('tar', ['-xzf', archive, '-C', questionnaire, '--strip-components=1', '--no-same-owner']);
    if (failure === 'questionnaire') {
      const path = join(questionnaire, 'package.json');
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path)), version: '2.13.0' }));
    } else if (failure === 'questionnaire-source') {
      const path = join(questionnaire, 'state/questionnaire-session.ts');
      writeFileSync(path, readFileSync(path, 'utf8') + '\n// unreviewed source drift\n');
    }
    git('add', '.'); git('commit', '-m', 'fixture');
    // Exercise the real workflow shell; only registry/install effects are replaced.
    const env = { ...process.env, PKG: packageName, CUR: current, LAT: candidate,
      BRANCH: `bump/pi-ext-${packageName.replace('@', '').replace('/', '-')}-${candidate}`,
      GITHUB_REPOSITORY: 'fixture/repo', RUNNER_TEMP: home, GITHUB_OUTPUT: join(home, 'outputs') };
    delete env.GH_TOKEN;
    const options = { cwd: repo, encoding: 'utf8', timeout: 20_000 };
    const run = (script, stepEnv = env) => spawnSync('bash', ['-c', script], { ...options, env: stepEnv });
    let result = run(`npm() { return 0; }\n${apply}`);
    if (result.status === 0) {
      if (failure === 'modified-lock') write(join(repo, 'preseed/agents/pi/package-lock.json'), '{"unexpected":true}');
      result = run(record);
    }
    if (result.status === 0) result = run('npm() { return 0; }; export -f npm; bash scripts/ci/qualify-pi-extension.sh');
    if (result.status === 0) {
      git('restore', '--worktree', '.');
      git('clean', '-fdx'); // This repo is a disposable fixture, not the working checkout.
      result = run(reconstruct);
    }
    if (result.status === 0 && readFileSync(env.GITHUB_OUTPUT, 'utf8').split('\n').includes('ready=true')) {
      result = run(publish, { ...env, GH_TOKEN: 'fixture' });
    }
    const published = git('ls-remote', 'origin', `refs/heads/${env.BRANCH}`).trim();
    const manifests = published ? ['preseed/agents/pi', 'preseed/npm-tools'].map(tree =>
      JSON.parse(execFileSync('git', ['--git-dir', remote, 'show', `refs/heads/${env.BRANCH}:${tree}/package.json`], { encoding: 'utf8' }))) : [];
    const lock = published ? execFileSync('git', ['--git-dir', remote, 'show', `refs/heads/${env.BRANCH}:preseed/agents/pi/package-lock.json`], { encoding: 'utf8' }) : '';
    return { result, published, manifests, lock };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

for (const packageName of names.map(name => `@juicesharp/${name}`)) {
  it(`RPIV bump publishes only after both installation trees pass patched startup (${packageName})`, () => {
    const { result, published, manifests, lock } = runBump(null, packageName);
    assert.equal(lock, '{}', 'qualified lock is committed');
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(published, '');
    assert.deepEqual(manifests.map(manifest => manifest.dependencies), [
      { [packageName]: '2.16.0', 'unrelated-agent': '3.0.0' },
      { 'unrelated-agent': '3.0.0' },
    ], 'the published candidate belongs to the extension tree; shared SDK startup must not require a duplicate installation');
  });

  for (const failure of ['api', 'extension-api', 'warning', 'tool', 'questionnaire', 'questionnaire-source']) {
    it(`RPIV bump leaves the remote branch absent when qualification fails: ${failure} (${packageName})`, () => {
      const { result, published } = runBump(failure, packageName);
      assert.notEqual(result.status, 0);
      assert.equal(published, '', 'an incompatible candidate must never reach the remote');
    });
  }
}

for (const [failure, diagnostic] of [
  ['advisor-version', /RPIV Advisor 2\.16\.1 is not qualified for the Vibe picker/],
  ['advisor-source', /RPIV Advisor Vibe picker layout changed|RPIV Advisor Vibe picker source changed/],
  ['advisor-behavior', /Vibe Advisor must not require the terminal picker/],
]) {
  it(`REQ-AGENT-307 AC1: Shadow Pins rejects incompatible Advisor ${failure} before publication`, () => {
    const { result, published } = runBump(failure);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, diagnostic);
    assert.equal(published, '');
  });
}

it('REQ-OPS-025: rejects candidate-modified locks before publication', () => {
  const { result, published } = runBump('modified-lock');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Qualified bump files differ from reconstruction/);
  assert.equal(published, '');
});

for (const failure of ['todo-version', 'todo-source']) {
  it(`REQ-AGENT-341: Shadow Pins refuses ${failure} before publication`, () => {
    const { result, published } = runBump(failure, '@juicesharp/rpiv-todo');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /RPIV Todo/);
    assert.equal(published, '');
  });
}
