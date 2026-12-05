import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { parse as parseYaml } from 'yaml';

const __dirname = dirname(fileURLToPath(import.meta.url));
const readWorkflow = (name) =>
  parseYaml(
    readFileSync(resolve(__dirname, `../../.github/workflows/${name}`), 'utf8'),
  );

describe('REQ-OPS-018/019: protected branch required-check triggers', () => {
  for (const [file, job, requiredContext] of [
    ['codeql.yml', 'gate', 'CodeQL'],
    ['fuzz.yml', 'fuzz', 'Property-based fuzzing'],
  ]) {
    it(`${requiredContext} runs for pull requests to both protected branches`, () => {
      const workflow = readWorkflow(file);

      assert.deepEqual(workflow.on.pull_request.branches, ['main', 'develop']);
      assert.equal(workflow.jobs[job].name, requiredContext === 'CodeQL' ? 'Analyze' : requiredContext);
    });
  }

  it('REQ-OPS-019 AC7: CodeQL init, autobuild, and analyze use one compatible action release', () => {
    const workflow = readWorkflow('codeql.yml');
    const actionRefs = workflow.jobs.analyze.steps
      .map((step) => step.uses)
      .filter((uses) => uses?.startsWith('github/codeql-action/'));
    const versions = actionRefs.map((uses) => uses.split('@')[1]);

    assert.equal(actionRefs.length, 3);
    assert.equal(new Set(versions).size, 1);
  });

  it('scans Actions and both disjoint CodeQL source shards behind the stable Analyze gate', () => {
    const workflow = readWorkflow('codeql.yml');
    assert.deepEqual(workflow.jobs.analyze.strategy.matrix.include, [
      { shard: 'actions', language: 'actions', 'build-mode': 'none', category: '/language:actions' },
      { shard: 'worker', language: 'javascript-typescript', category: '/language:javascript-typescript/worker', config: './.github/codeql/codeql-worker.yml' },
      { shard: 'container-ui', language: 'javascript-typescript', category: '/language:javascript-typescript/container-ui', config: './.github/codeql/codeql-container-ui.yml' },
    ]);
    assert.equal(workflow.jobs.analyze.steps.at(-1).with.category, '${{ matrix.category }}');
    assert.ok([workflow.jobs.gate.needs].flat().includes('analyze'));

    const steps = workflow.jobs.analyze.steps;
    assert.equal(steps.find(step => step.name === 'Initialize CodeQL').with.languages, '${{ matrix.language }}');
    assert.equal(steps.find(step => step.name === 'Initialize CodeQL').with['build-mode'], '${{ matrix.build-mode }}');
    assert.equal(steps.find(step => step.name === 'Autobuild').if, "matrix.language != 'actions'");
    const gate = workflow.jobs.gate.steps[0];
    assert.equal(gate.env.RESULT, '${{ needs.analyze.result }}');
    for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
      const check = spawnSync('bash', ['-e', '-c', gate.run], { env: { ...process.env, RESULT: result } });
      assert.equal(check.status, result === 'success' ? 0 : 1, result);
    }

    const worker = parseYaml(readFileSync(resolve(__dirname, '../../.github/codeql/codeql-worker.yml'), 'utf8'));
    const containerUi = parseYaml(readFileSync(resolve(__dirname, '../../.github/codeql/codeql-container-ui.yml'), 'utf8'));
    assert.deepEqual(worker.paths, ['src/**', 'scripts/**', 'stress/**', '*.mjs', '*.ts']);
    assert.deepEqual(containerUi.paths, ['host/**', 'web-ui/**', 'landing/**', 'openvscode/**', 'preseed/**']);
    assert.ok(
      containerUi['paths-ignore'].includes('host/__fixtures__/impeccable-*/scripts/**'),
      'vendored upstream fixtures must not be analyzed as shipped container code',
    );
  });
});

describe('REQ-OPS-053: dependency-review evidence policy', () => {
  it('REQ-OPS-053: dependency-review evidence policy', () => {
    const workflow = readWorkflow('test.yml');
    const review = workflow.jobs['dependency-review'].steps.find((candidate) =>
      candidate.uses?.startsWith('actions/dependency-review-action@'),
    );
    assert.equal(review.with['license-check'], 'true');
    assert.equal(review.with['vulnerability-check'], 'true');
    assert.equal(review.with['show-openssf-scorecard'], 'true');
    assert.deepEqual(
      review.with['allow-dependencies-licenses'].split(',').map((value) => value.trim()),
      [
        'pkg:npm/@openai/codex-darwin-arm64@0.147.0-darwin-arm64',
        'pkg:npm/@openai/codex-darwin-x64@0.147.0-darwin-x64',
        'pkg:npm/@openai/codex-linux-arm64@0.147.0-linux-arm64',
        'pkg:npm/@openai/codex-linux-x64@0.147.0-linux-x64',
        'pkg:npm/@openai/codex-win32-arm64@0.147.0-win32-arm64',
        'pkg:npm/@openai/codex-win32-x64@0.147.0-win32-x64',
      ],
    );
  });
});

describe('REQ-OPS-021: workflow-file static analysis', () => {
  it('REQ-OPS-021 AC1: audits workflow changes on pull requests and main pushes and gates merges through workflow-audit', () => {
    const zizmor = readWorkflow('zizmor.yml');
    const prChecks = readWorkflow('test.yml');
    const workflowPaths = [
      '.github/workflows/**',
      '.github/actions/**',
      '.github/workflow-tool-pins.json',
      'scripts/ci/workflow-tool-pins.mjs',
    ];

    assert.deepEqual(zizmor.on.pull_request, { paths: workflowPaths });
    assert.deepEqual(zizmor.on.push, { branches: ['main'], paths: workflowPaths });
    assert.deepEqual(prChecks.on.pull_request.branches, ['main', 'develop']);

    const sarifAudit = zizmor.jobs.zizmor.steps.find((candidate) =>
      candidate.uses?.startsWith('zizmorcore/zizmor-action@'),
    );
    assert.deepEqual(
      { uses: sarifAudit?.uses, with: sarifAudit?.with },
      {
        uses: 'zizmorcore/zizmor-action@1b4550e929643b8b26a62303c6bd64814271a4f1',
        with: {
          'online-audits': false,
          version: '${{ steps.zizmor-pin.outputs.version }}',
        },
      },
    );

    const audit = prChecks.jobs['workflow-audit'];
    assert.equal(
      audit.if,
      "needs.changes.outputs.full == 'true' || needs.changes.outputs.workflows == 'true'",
    );
    const pin = audit.steps.find((candidate) => candidate.id === 'zizmor-pin');
    assert.equal(
      pin?.run,
      'node scripts/ci/workflow-tool-pins.mjs github-output zizmor >> "$GITHUB_OUTPUT"',
    );
    const blockingAudit = audit.steps.find(
      (candidate) => candidate.env?.ZIZMOR_VERSION === '${{ steps.zizmor-pin.outputs.version }}',
    );
    assert.deepEqual(blockingAudit?.env, {
      ZIZMOR_VERSION: '${{ steps.zizmor-pin.outputs.version }}',
      ZIZMOR_SHA256: '${{ steps.zizmor-pin.outputs.sha256 }}',
      ZIZMOR_ARCHIVE: '${{ runner.tool_cache }}/codeflare/zizmor-${{ steps.zizmor-pin.outputs.version }}.tar.gz',
      GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
    });
    assert.equal(
      blockingAudit?.run.trimEnd().split('\n').at(-1).trim(),
      '/tmp/zizmor --no-online-audits --format plain .github/',
    );

    const requiredCheck = prChecks.jobs.summary;
    assert.equal(requiredCheck.name, 'test');
    assert.ok(requiredCheck.needs.includes('workflow-audit'));
    const aggregate = requiredCheck.steps.find(
      (candidate) => candidate.env?.RESULTS === '${{ toJSON(needs) }}',
    );
    assert.equal(aggregate?.env.FULL, '${{ needs.changes.outputs.full }}');
    assert.equal(typeof aggregate?.run, 'string');
    const failedAudit = spawnSync('bash', ['-c', aggregate.run], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FULL: 'false',
        RESULTS: JSON.stringify({
          changes: { result: 'success' },
          'workflow-audit': { result: 'failure' },
        }),
      },
    });
    assert.equal(failedAudit.status, 1, failedAudit.stderr || failedAudit.stdout);
    assert.equal(
      failedAudit.stdout.trim().split('\n').at(-1),
      '::error::Failed lanes: workflow-audit',
    );
  });

  it('REQ-OPS-003 AC3: a failed Plan Mode qualification fails required test', () => {
    const summary = readWorkflow('test.yml').jobs.summary;
    assert.equal(summary.name, 'test');
    assert.ok(summary.needs.includes('plan-mode-qualification'));
    const aggregate = summary.steps.find((step) => step.name === 'Aggregate lane results');
    const result = spawnSync('bash', ['-c', aggregate.run], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FULL: 'false',
        RESULTS: JSON.stringify(Object.fromEntries(summary.needs.map((lane) => [lane, {
          result: lane === 'plan-mode-qualification' ? 'failure' : 'success',
        }]))),
      },
    });
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.equal(result.stdout.trimEnd().split('\n').at(-1), '::error::Failed lanes: plan-mode-qualification');
  });
});
