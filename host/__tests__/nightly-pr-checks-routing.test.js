import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parse as parseYaml } from 'yaml';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const prChecks = parseYaml(readFileSync(join(WORKFLOWS, 'test.yml'), 'utf8'));
const nightly = parseYaml(readFileSync(join(WORKFLOWS, 'nightly-pr-checks.yml'), 'utf8'));
const deploy = parseYaml(readFileSync(join(WORKFLOWS, 'deploy.yml'), 'utf8'));
const fuzz = parseYaml(readFileSync(join(WORKFLOWS, 'fuzz.yml'), 'utf8'));
const codeql = parseYaml(readFileSync(join(WORKFLOWS, 'codeql.yml'), 'utf8'));

// The workflow expressions below use the common boolean/property-access subset.
function evaluate(expression, context) {
  const js = expression.trim().replace(/^\$\{\{\s*(.*?)\s*\}\}$/, '$1')
    .replaceAll('.docs-only.', "['docs-only'].");
  return runInNewContext(js, { always: () => true, cancelled: () => false, ...context }, { timeout: 100 });
}

describe('nightly PR Checks routing', () => {
  it('keeps scheduled verification outside the deploy-triggering workflow identity', () => {
    assert.equal(prChecks.name, 'PR Checks');
    assert.equal(prChecks.on.schedule, undefined);
    assert.equal(nightly.name, 'Nightly PR Checks');
    assert.notEqual(nightly.name, prChecks.name);
    assert.deepEqual(nightly.on.schedule, [{ cron: '30 3 * * *' }]);
    assert.deepEqual(deploy.on.workflow_run.workflows, ['PR Checks']);
    assert.ok(!deploy.on.workflow_run.workflows.includes(nightly.name));
  });

  it('calls the canonical full matrix without copying any test lane', () => {
    assert.deepEqual(nightly.permissions, { contents: 'read' });
    assert.deepEqual(Object.keys(nightly.jobs), ['full-matrix']);
    assert.equal(nightly.jobs['full-matrix'].uses, '$/.github/workflows/test.yml');
    assert.equal(nightly.jobs['full-matrix'].secrets, undefined);

    const changes = prChecks.jobs.changes;
    const steps = { docs_skip: { outcome: 'skipped' }, filter: { outcome: 'skipped' } };
    assert.equal(evaluate(changes.outputs.full, { steps }), true);
    const filter = changes.steps.find((step) => step.id === 'filter');
    for (const [event_name, selectsPaths] of [['pull_request', true], ['push', true], ['schedule', false], ['workflow_dispatch', false]]) {
      assert.equal(evaluate(filter.if, { steps, github: { event_name } }), selectsPaths, event_name);
    }
  });

  it('routes the exact production lockfiles through the dependency gate', () => {
    const changes = prChecks.jobs.changes;
    const filter = changes.steps.find((step) => step.id === 'filter');
    const filters = parseYaml(filter.with.filters);

    assert.deepEqual(filters.dependencies, [
      'image/pi-web/package-lock.json',
      'package-lock.json',
      'web-ui/package-lock.json',
      'openvscode/agent-sidebar/package-lock.json',
    ]);
  });

  it('falls back to a checked-out exact diff without weakening lane coverage when the PR files API fails', () => {
    const changes = prChecks.jobs.changes;
    const checkouts = changes.steps.filter(step => step.uses?.startsWith('actions/checkout@') && !step.with.path);
    const filter = changes.steps.find(step => step.id === 'filter');
    const fallback = changes.steps.find(step => step.id === 'filter_fallback');
    for (const [event_name, outcome, depths] of [
      ['pull_request', 'success', []], ['pull_request', 'failure', [2]],
      ['push', 'success', [0]], ['push', 'failure', [0]], ['workflow_dispatch', 'skipped', []],
    ]) {
      const steps = { docs_skip: { outcome: 'skipped' }, filter: { outcome } };
      const selected = checkouts.filter(step => evaluate(step.if, { github: { event_name }, steps }));
      assert.deepEqual(selected.map(step => step.with['fetch-depth']), depths, `${event_name} ${outcome}`);
      if (selected.length) {
        const index = changes.steps.indexOf(selected[0]);
        assert.equal(index < changes.steps.indexOf(filter), event_name === 'push');
        assert.ok(index < changes.steps.indexOf(fallback));
      }
    }
    assert.equal(filter['continue-on-error'], true);
    assert.equal(fallback.if, "steps.filter.outcome == 'failure'");
    assert.equal(fallback.run, 'scripts/ci/path-filter-fallback.sh');
    for (const lane of ['backend', 'webui', 'landing', 'host', 'ide', 'workflows', 'dependencies']) {
      assert.match(changes.outputs[lane], new RegExp(`steps\\.filter_fallback\\.outputs\\.${lane}`));
    }
  });

  it('REQ-OPS-003: executes the fallback against exact commits and emits every lane', () => {
    const repository = mkdtempSync(join(tmpdir(), 'path-filter-fallback-'));
    const output = join(repository, 'github-output');
    const runnerTemp = join(repository, 'runner-temp');
    try {
      execFileSync('git', ['init', '-q'], { cwd: repository });
      execFileSync('git', ['config', 'user.email', 'ci@example.invalid'], { cwd: repository });
      execFileSync('git', ['config', 'user.name', 'CI'], { cwd: repository });
      writeFileSync(join(repository, 'fixture.txt'), 'base\n');
      execFileSync('git', ['add', '.'], { cwd: repository });
      execFileSync('git', ['commit', '-qm', 'base'], { cwd: repository });
      const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
      writeFileSync(join(repository, 'fixture.txt'), 'head\n');
      execFileSync('git', ['commit', '-qam', 'head'], { cwd: repository });
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim();
      writeFileSync(output, '');

      execFileSync(join(ROOT, 'scripts', 'ci', 'path-filter-fallback.sh'), [], {
        cwd: repository,
        env: { ...process.env, BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: output, RUNNER_TEMP: runnerTemp },
      });

      assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'), [
        'backend=true',
        'webui=true',
        'landing=true',
        'host=true',
        'pi=true',
        'ide=true',
        'workflows=true',
        'dependencies=true',
      ]);
      assert.equal(readFileSync(join(runnerTemp, 'changed-files.txt'), 'utf8'), 'fixture.txt\n');

      writeFileSync(output, '');
      const missing = spawnSync(join(ROOT, 'scripts', 'ci', 'path-filter-fallback.sh'), [], {
        cwd: repository,
        encoding: 'utf8',
        env: { ...process.env, BASE_SHA: '0'.repeat(40), HEAD_SHA: head, GITHUB_OUTPUT: output, RUNNER_TEMP: runnerTemp },
      });
      assert.notEqual(missing.status, 0);
      assert.equal(readFileSync(output, 'utf8'), '');

      const malformed = spawnSync(join(ROOT, 'scripts', 'ci', 'path-filter-fallback.sh'), [], {
        cwd: repository,
        encoding: 'utf8',
        env: { ...process.env, BASE_SHA: 'not-a-sha', HEAD_SHA: head, GITHUB_OUTPUT: output, RUNNER_TEMP: runnerTemp },
      });
      assert.notEqual(malformed.status, 0);
      assert.equal(readFileSync(output, 'utf8'), '');

      // A shallow checkout must recover the exact missing base, not silently skip lanes.
      const shallow = join(repository, 'shallow');
      execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(repository).href, shallow]);
      assert.notEqual(spawnSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd: shallow }).status, 0);
      execFileSync(join(ROOT, 'scripts', 'ci', 'path-filter-fallback.sh'), [], {
        cwd: shallow,
        env: { ...process.env, BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: output, RUNNER_TEMP: runnerTemp },
      });
      assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'),
        ['backend', 'webui', 'landing', 'host', 'pi', 'ide', 'workflows', 'dependencies'].map(lane => `${lane}=true`));
      assert.equal(readFileSync(join(runnerTemp, 'changed-files.txt'), 'utf8'), 'fixture.txt\n');
      assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: shallow, encoding: 'utf8' }).trim(), head);
    } finally {
      rmSync(repository, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-003: skips workloads and receipt only on an affirmative docs-only decision', () => {
    const { changes, summary, 'dependency-review': dependency } = prChecks.jobs;
    for (const skip of [true, false]) {
      const github = { event_name: 'pull_request' };
      const steps = {
        docs_skip: { outcome: skip ? 'success' : 'skipped' },
        filter: { outcome: skip ? 'skipped' : 'success', outputs: skip ? {} : { backend: 'true' } },
        filter_fallback: { outputs: {} },
      };
      assert.equal(evaluate(changes.steps.find((step) => step.id === 'filter').if, { steps, github }), !skip);
      assert.equal(evaluate(changes.outputs.full, { steps }), false);
      for (const lane of ['backend', 'webui', 'landing', 'host', 'pi', 'ide', 'workflows', 'dependencies']) {
        assert.equal(evaluate(changes.outputs[lane], { steps }), !skip && lane === 'backend' ? 'true' : undefined);
      }
      const docs_only = String(evaluate(changes.outputs.docs_only, { steps }));
      const needs = { changes: { outputs: { docs_only } }, 'docs-only': { outputs: { skip: skip ? 'true' : '' } } };
      assert.equal(evaluate(dependency.if, { github, needs }), !skip);
      assert.equal(evaluate(summary.if, { needs }), !skip);
      assert.equal(evaluate(fuzz.jobs.fuzz.if, { needs }), !skip);
      assert.equal(evaluate(codeql.jobs.analyze.if, { needs }), !skip);
      assert.equal(evaluate(codeql.jobs.gate.if, { needs }), !skip);
    }
  });

  it('REQ-OPS-177: a workflow with missing proof runs even if the other workflows skip', () => {
    const cases = [
      [prChecks.jobs.changes, 'changes', 'docs_only', [prChecks.jobs.summary]],
      [fuzz.jobs['docs-only'], 'docs-only', 'skip', [fuzz.jobs.fuzz]],
      [codeql.jobs['docs-only'], 'docs-only', 'skip', [codeql.jobs.analyze, codeql.jobs.gate]],
    ];
    const affirmative = { outcome: 'success', outputs: { skip: 'true' } };
    for (const unverified of [{ outcome: 'success', outputs: { skip: '' } }, { ...affirmative, outcome: 'failure' }]) {
      for (const [missing] of cases) {
        for (const [decision, jobId, output, workloads] of cases) {
          const skipStep = decision.steps.find(step => step.id === 'docs_skip');
          const steps = { docs_eval: decision === missing ? unverified : affirmative };
          steps.docs_skip = { outcome: evaluate(skipStep.if, { steps }) ? 'success' : 'skipped' };
          const value = String(evaluate(decision.outputs[output], { steps }));
          const needs = { [jobId]: { outputs: { [output]: value } } };
          for (const workload of workloads) assert.equal(evaluate(workload.if, { needs }), decision === missing);
        }
      }
    }
  });

  it('preserves every direct and reusable PR Checks entry point', () => {
    assert.deepEqual(prChecks.on.push.branches, ['main']);
    assert.deepEqual(prChecks.on.pull_request.branches, ['main', 'develop']);
    assert.ok(prChecks.on.merge_group !== undefined);
    assert.ok(prChecks.on.workflow_dispatch !== undefined);
    assert.ok(prChecks.on.workflow_call !== undefined);
    assert.equal(prChecks.jobs.summary.name, 'test');
  });
});
