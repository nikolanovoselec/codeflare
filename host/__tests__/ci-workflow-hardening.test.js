import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parse as parseYaml } from 'yaml';
import { CHANGED_COVERAGE_LIMITS, evaluateChangedLineCoverage } from '../../scripts/ci/check-coverage-result.mjs';
import { listFrontendTests, selectFrontendGroup } from '../../scripts/ci/select-weighted-frontend-tests.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const WORKFLOWS = join(ROOT, '.github', 'workflows');
const load = (name) => parseYaml(readFileSync(join(WORKFLOWS, name), 'utf8'));
const deploy = load('deploy.yml');
const stress = load('stress-test.yml');
const fuzz = load('fuzz.yml');
const pentest = load('pentest.yml');
const promotion = load('promotion-source.yml');
const release = load('sign-release.yml');
const prChecks = load('test.yml');
const coverageAction = parseYaml(readFileSync(join(ROOT, '.github', 'actions', 'merge-coverage', 'action.yml'), 'utf8'));

const step = (job, name) => job.steps.find((candidate) => candidate.name === name);

describe('deployment workflow safety', () => {
  it('queues same-environment deployments instead of cancelling a mutating run', () => {
    assert.match(deploy.concurrency.group, /deploy-/);
    assert.equal(deploy.concurrency['cancel-in-progress'], false);
  });

  it('REQ-OPS-056 AC7: preserves the established credential through deployment and Worker secret upload', () => {
    const preflight = step(deploy.jobs.deploy, 'Preflight deployment credentials and D1 access');
    const secrets = step(deploy.jobs.deploy, 'Set worker secrets (bulk)');
    const established = '${{ secrets.CLOUDFLARE_API_TOKEN }}';
    assert.equal(preflight.env.CLOUDFLARE_API_TOKEN, established);
    assert.equal(secrets.env.CLOUDFLARE_API_TOKEN, established);

    const directory = mkdtempSync(join(tmpdir(), 'codeflare-secret-bulk-'));
    const capture = join(directory, 'payload.json');
    const fakeNpx = join(directory, 'npx');
    try {
      writeFileSync(fakeNpx, '#!/bin/sh\n[ "$1 $2 $3" = "wrangler secret bulk" ] || exit 2\ncat "$4" > "$CAPTURE_FILE"\n');
      chmodSync(fakeNpx, 0o755);
      const blankSecrets = Object.fromEntries(Object.keys(secrets.env).map((name) => [name, '']));
      const result = spawnSync('bash', ['-e', '-c', secrets.run], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...blankSecrets,
          PATH: `${directory}:${process.env.PATH}`,
          CAPTURE_FILE: capture,
          CLOUDFLARE_API_TOKEN: 'established-token',
          WORKER_NAME: 'test-worker',
          ONBOARDING_MODE: 'inactive',
          SAAS_MODE_VAR: 'inactive',
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(capture, 'utf8')), {
        CLOUDFLARE_API_TOKEN: 'established-token',
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('wires deployment to the behaviorally tested service-user seed boundary', () => {
    const seed = step(deploy.jobs.deploy, 'Seed service user in KV (stress-test identity, optional)');
    assert.equal(seed.run, 'scripts/ci/seed-service-user.sh');
    assert.deepEqual(Object.keys(seed.env).sort(), [
      'CF_ACCESS_CLIENT_SECRET',
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'OAUTH_E2E_TEST_SECRET',
    ]);
  });

  it('limits stress setup to probe credentials and validated target steps', () => {
    const setup = stress.jobs.setup;
    assert.deepEqual(Object.keys(setup.env).sort(), [
      'CF_ACCESS_CLIENT_ID',
      'CF_ACCESS_CLIENT_SECRET',
      'OAUTH_E2E_TEST_SECRET',
    ]);
    assert.deepEqual(setup.steps.map((candidate) => candidate.name ?? candidate.uses), [
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
      'Resolve target',
      'Smoke test',
    ]);
    const resolve = step(setup, 'Resolve target');
    assert.equal(resolve.run, 'node scripts/ci/normalize-https-origin.mjs "$RAW_BASE" base_url');
    assert.equal(setup.outputs.base_url, '${{ steps.target.outputs.base_url }}');
    assert.equal(step(setup, 'Smoke test').env.E2E_BASE_URL, '${{ steps.target.outputs.base_url }}');
  });
});

describe('PR lane selection', () => {
  it('REQ-OPS-045 AC4: runs landing verification when the shared design-ready gate changes', () => {
    const filterStep = prChecks.jobs.changes.steps.find((candidate) => candidate.id === 'filter');
    const filters = parseYaml(filterStep.with.filters);
    const source = 'src/lib/design-ready.ts';
    const matchesSource = (pattern) => pattern === source
      || (pattern.endsWith('/**') && source.startsWith(pattern.slice(0, -2)));
    assert.ok(filters.backend.flat(Infinity).some(matchesSource));
    assert.ok(filters.landing.flat(Infinity).some(matchesSource));
  });

  it('REQ-OPS-045: lends a frontend slot only on overlap and collects every shard', () => {
    for (const [full, backend, webui, workers, frontend] of [
      [true, false, false, 12, 2], [false, true, true, 12, 2],
      [false, true, false, 11, 0], [false, false, true, 0, 3], [false, false, false, 0, 0],
    ]) {
      const needs = { changes: { outputs: { full: String(full), backend: String(backend), webui: String(webui) } } };
      const evaluate = expression => runInNewContext(expression.trim().replace(/^\$\{\{(.*)\}\}$/s, '$1'),
        { needs, fromJSON: JSON.parse }, { timeout: 100 });
      for (const [suite, count] of [['backend', workers], ['frontend', frontend]]) {
        const job = prChecks.jobs[`${suite}-tests`];
        const coverage = prChecks.jobs[`coverage-${suite}`];
        assert.equal(evaluate(job.if), count > 0);
        assert.equal(evaluate(coverage.if), count > 0);
        if (!count) continue;
        const shards = evaluate(job.strategy.matrix.shard);
        assert.deepEqual(shards, Array.from({ length: count }, (_, i) => i + 1));
        assert.ok(job.strategy['max-parallel'] >= count);
        const gate = step(job, 'Run suite (fail-closed gate)').with;
        assert.equal(gate['balance-group'], '${{ matrix.shard }}/${{ strategy.job-total }}');
        assert.equal(gate['artifact-name'], suite + '-shard-${{ matrix.shard }}');
        assert.equal(gate['balance-suite'] ?? 'backend', suite);
        assert.equal(gate.coverage, 'true');
        const merge = coverage.steps.find(candidate => candidate.uses === '$/.github/actions/merge-coverage');
        assert.equal(evaluate(merge.with['expected-shards']), String(count));
        if (suite === 'frontend') {
          const groups = shards.map(index => selectFrontendGroup(`${index}/${count}`));
          assert.ok(groups.every(group => group.length > 0));
          assert.deepEqual(groups.flat().sort(), listFrontendTests());
        }
      }
    }
  });

  it('REQ-OPS-054: routes Landing dependency inputs to the Host integrity guard', () => {
    const filter = prChecks.jobs.changes.steps.find(candidate => candidate.id === 'filter');
    const patterns = parseYaml(filter.with.filters).host.flat(Infinity);
    const selectsHost = path => patterns.some(pattern => matchesGlob(path, pattern));
    for (const path of ['landing/package.json', 'landing/package-lock.json']) {
      assert.ok(selectsHost(path), `Host integrity checks must run for ${path}`);
    }
    assert.equal(selectsHost('landing/README.md'), false);
  });

  it('routes one Chromium smoke to the bundle job on overlap and services on Pi-only runs', () => {
    const browserSmoke = /\bnode\s+scripts\/ci\/smoke-pi-web-system-rows\.mjs\b/;
    const filterStep = prChecks.jobs.changes.steps.find(candidate => candidate.id === 'filter');
    const filters = parseYaml(filterStep.with.filters);
    const actionOnly = '.github/actions/prepare-pi-web/action.yml';
    const selects = lane => filters[lane].flat(Infinity).some(pattern => matchesGlob(actionOnly, pattern));
    for (const [full, backend, pi, expected, label, webui = false] of [
      [true, false, false, ['bundle-size']],
      [false, true, true, ['bundle-size']],
      [false, false, true, ['pi-web/services']],
      [false, false, true, ['pi-web/services'], 'frontend and Pi', true],
      [false, true, false, []],
      [false, false, false, []],
      [false, selects('backend'), selects('pi'), ['bundle-size'], actionOnly],
    ]) {
      const needs = { changes: { outputs: { full: String(full), backend: String(backend), pi: String(pi), webui: String(webui) } } };
      const selected = [];
      for (const [id, job] of Object.entries(prChecks.jobs)) {
        const commands = (job.steps ?? []).filter(candidate => browserSmoke.test(candidate.run ?? ''));
        if (!commands.length || !runInNewContext(job.if, { needs }, { timeout: 100 })) continue;
        const matrix = job.strategy?.matrix;
        const legs = matrix?.include ?? matrix?.lane.map(lane => ({ lane })) ?? [{}];
        for (const leg of legs) {
          for (const command of commands) {
            if (runInNewContext(command.if, { needs, matrix: leg }, { timeout: 100 })) {
              selected.push(matrix ? `${id}/${leg.slug ?? leg.lane}` : id);
            }
          }
        }
      }
      assert.deepEqual(selected, expected, label ?? JSON.stringify({ full, backend, pi }));
      if (label === actionOnly) {
        const piWeb = prChecks.jobs['pi-web'];
        assert.ok(runInNewContext(piWeb.if, { needs }, { timeout: 100 }));
        const lane = piWeb.strategy.matrix.lane.find(value => value === 'services');
        assert.ok(lane, 'Pi Web qualification includes services');
        const prepare = step(piWeb, 'Prepare locked Pi Web artifacts');
        const evaluate = expression => runInNewContext(
          expression.trim().replace(/^\$\{\{\s*(.*?)\s*\}\}$/s, '$1'), { needs, matrix: { lane } }, { timeout: 100 });
        assert.ok(evaluate(prepare.if ?? 'true'), 'services runs preparation');
        assert.equal(evaluate(prepare.with.lane), 'services', 'services qualifies the candidate');
      }
    }
  });

  it('preserves failed artifacts and removes only duplicated coverage from a passed report', () => {
    const suite = parseYaml(readFileSync(join(ROOT, '.github/actions/vitest-suite/action.yml'), 'utf8'));
    const { steps } = suite.runs;
    const run = steps.find(candidate => candidate.name?.startsWith('Run suite ('));
    const compact = steps.find(candidate => candidate.name === 'Remove duplicated coverage from the passed report');
    const upload = steps.find(candidate => candidate.id === 'upload');
    assert.ok(run && compact && upload && steps.indexOf(run) < steps.indexOf(compact) && steps.indexOf(compact) < steps.indexOf(upload));
    // The suite step must return the gate result; a failed step still uploads diagnostics.
    assert.ok(run['continue-on-error'] === undefined || run['continue-on-error'] === false);
    assert.match(run.run.trimEnd(), /\nnode "\$GITHUB_WORKSPACE\/scripts\/ci\/check-vitest-report\.mjs" \\\n\s*"\$status" "\$RUNNER_TEMP\/\$\{NAME\}\.json" "\$RUNNER_TEMP\/\$\{NAME\}\.log" "\$TOLERATE"$/);
    assert.equal(compact.if, "inputs.coverage == 'true'");
    assert.equal(upload.if, 'always()');
    assert.equal(upload.with.name, '${{ inputs.artifact-name }}');
    const artifactBase = '${{ runner.temp }}/${{ inputs.artifact-name }}';
    for (const suffix of ['.json', '.log', '-coverage']) {
      assert.ok(upload.with.path.split('\n').includes(`${artifactBase}${suffix}`));
    }

    const directory = mkdtempSync(join(tmpdir(), 'ci-suite-report-'));
    try {
      const name = 'frontend-shard-1';
      const report = join(directory, `${name}.json`);
      const log = join(directory, `${name}.log`);
      const coverageDir = join(directory, `${name}-coverage`);
      mkdirSync(coverageDir);
      const coverageFile = join(coverageDir, 'coverage-final.json');
      const coverageMap = { '/src/a.ts': { s: { 0: 1 } } };
      for (const [passed, stored] of [[true, null], [true, { '/src/a.ts': { s: { 0: 2 } } }], [true, coverageMap], [false, coverageMap]]) {
        const status = passed ? 'passed' : 'failed';
        const outcomes = {
          numTotalTests: 1, numFailedTests: Number(!passed), numFailedTestSuites: Number(!passed),
          numPendingTests: 0, numTodoTests: 0,
          testResults: [{ name: 'tests/a.test.ts', status, assertionResults: [{ status }] }],
        };
        const original = JSON.stringify({ ...outcomes, coverageMap }, null, 2);
        writeFileSync(report, original);
        const diagnostics = `suite ${status}\n`;
        writeFileSync(log, diagnostics);
        if (stored) writeFileSync(coverageFile, JSON.stringify(stored));
        const gate = spawnSync(process.execPath, [join(ROOT, 'scripts/ci/check-vitest-report.mjs'),
          passed ? '0' : '1', report, log, 'false'], { encoding: 'utf8' });
        assert.equal(gate.status, passed ? 0 : 1, gate.stderr);
        if (gate.status === 0) {
          const result = spawnSync('bash', ['-e', '-c', compact.run], {
            env: { ...process.env, NAME: name, RUNNER_TEMP: directory }, encoding: 'utf8',
          });
          assert.equal(result.status, 0, result.stderr);
        }
        const uploadedReport = readFileSync(report, 'utf8');
        if (passed && stored === coverageMap) assert.deepEqual(JSON.parse(uploadedReport), outcomes);
        else assert.equal(uploadedReport, original);
        assert.equal(readFileSync(log, 'utf8'), diagnostics);
        if (stored) assert.equal(readFileSync(coverageFile, 'utf8'), JSON.stringify(stored));
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('REQ-OPS-179: scheduled cache reclamation', () => {
  it('restricts cache cleanup to the default-branch schedule', () => {
    const cleanup = load('cleanup-pr-caches.yml');
    assert.deepEqual(cleanup.on, { schedule: [{ cron: '17,47 * * * *' }] });
    assert.deepEqual(cleanup.permissions, {});
    const job = cleanup.jobs.cleanup;
    assert.deepEqual(job.permissions, { actions: 'write', contents: 'read', 'pull-requests': 'read' });
    assert.equal(job.steps[0].with['persist-credentials'], false);
    assert.equal(job.steps[0].with.ref, undefined);
  });
});

describe('REQ-OPS-045 AC5 + AC6: immutable PR Checks tool cache', () => {
  const cacheAction = 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
  const fixture = 'verified archive fixture';
  const fixtureSha256 = createHash('sha256').update(fixture).digest('hex');
  const cases = [
    {
      name: 'zizmor',
      job: 'workflow-audit',
      cache: 'Cache zizmor archive',
      install: 'Run zizmor (checksum-pinned binary)',
      key: '${{ runner.os }}-${{ runner.arch }}-zizmor-${{ steps.zizmor-pin.outputs.version }}-${{ steps.zizmor-pin.outputs.sha256 }}',
      env: (archive) => ({
        ZIZMOR_VERSION: 'test',
        ZIZMOR_SHA256: fixtureSha256,
        ZIZMOR_ARCHIVE: archive,
        GH_TOKEN: 'test',
      }),
    },
    {
      name: 'actionlint',
      job: 'workflow-audit',
      cache: 'Cache actionlint archive',
      install: 'Run actionlint (checksum-pinned binary)',
      key: '${{ runner.os }}-${{ runner.arch }}-actionlint-${{ steps.actionlint-pin.outputs.version }}-${{ steps.actionlint-pin.outputs.sha256 }}',
      env: (archive) => ({
        ACTIONLINT_VERSION: 'test',
        ACTIONLINT_SHA256: fixtureSha256,
        ACTIONLINT_ARCHIVE: archive,
        SHELLCHECK_OPTS: '--severity=error',
      }),
    },
    {
      name: 'rclone',
      job: 'host-tests',
      cache: 'Cache rclone archive',
      install: 'Install rclone for sync-filter behavioral tests',
      key: '${{ runner.os }}-${{ runner.arch }}-rclone-v${{ steps.rclone-pin.outputs.version }}-${{ steps.rclone-pin.outputs.sha256 }}',
      env: (archive) => ({
        RCLONE_RELEASE_VERSION: 'test',
        RCLONE_SHA256: fixtureSha256,
        RCLONE_ARCHIVE: archive,
      }),
    },
  ];

  const writeCommand = (directory, name, body) => {
    const path = join(directory, name);
    writeFileSync(path, `#!/bin/sh\nset -eu\n${body}\n`);
    chmodSync(path, 0o755);
  };

  const prepareCommands = (root) => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeCommand(bin, 'curl', `
      printf 'download\\n' >> "$EVENT_LOG"
      output=''
      while [ "$#" -gt 0 ]; do
        if [ "$1" = '-o' ]; then shift; output="$1"; fi
        shift
      done
      printf '%s' "$FIXTURE" > "$output"
    `);
    writeCommand(bin, 'gh', 'printf \'attest\\n\' >> "$EVENT_LOG"');
    writeCommand(bin, 'tar', `
      printf 'extract\\n' >> "$EVENT_LOG"
      for argument in "$@"; do target="$argument"; done
      printf '#!/bin/sh\\ncat >/dev/null\\nprintf "execute\\\\n" >> "$EVENT_LOG"\\n' > "/tmp/$target"
      chmod 0755 "/tmp/$target"
    `);
    writeCommand(bin, 'unzip', `
      printf 'extract\\n' >> "$EVENT_LOG"
      destination=''
      while [ "$#" -gt 0 ]; do
        if [ "$1" = '-d' ]; then shift; destination="$1"; fi
        shift
      done
      binary="$destination/rclone-v\${RCLONE_RELEASE_VERSION}-linux-amd64/rclone"
      mkdir -p "$(dirname "$binary")"
      cat > "$binary" <<'RCLONE_FIXTURE'
#!/bin/sh
set -eu
if [ "\${RCLONE_VERSION+x}" = x ]; then exit 91; fi
printf 'execute\\n' >> "$EVENT_LOG"
RCLONE_FIXTURE
      chmod 0755 "$binary"
    `);
    writeCommand(bin, 'sudo', `
      printf 'install\\n' >> "$EVENT_LOG"
      if [ "$#" -ne 5 ] || [ "$1" != install ] || [ "$2" != -m ] \\
        || [ "$3" != 0755 ] || [ "$5" != /usr/local/bin/rclone ]; then
        exit 64
      fi
      cp "$4" "$INSTALLED_RCLONE"
      chmod "$3" "$INSTALLED_RCLONE"
    `);
    writeCommand(bin, 'rclone', 'exec "$INSTALLED_RCLONE" "$@"');
    writeCommand(bin, 'apt-get', 'printf \'apt-get\\n\' >> "$EVENT_LOG"; exit 99');
    return bin;
  };

  const runInstaller = ({ tool, archive, root, bin }) => {
    const install = step(prChecks.jobs[tool.job], tool.install);
    const workflowEnv = Object.fromEntries(
      Object.entries(install.env ?? {}).map(([key, value]) => [key, String(value)]),
    );
    const env = {
      ...process.env,
      ...workflowEnv,
      ...tool.env(archive),
      PATH: `${bin}:${process.env.PATH}`,
      EVENT_LOG: join(root, 'events.log'),
      FIXTURE: fixture,
      INSTALLED_RCLONE: join(root, 'installed-rclone'),
      RUNNER_TEMP: join(root, 'runner-temp'),
    };
    if (!Object.hasOwn(workflowEnv, 'RCLONE_VERSION')) delete env.RCLONE_VERSION;

    return spawnSync('bash', ['-c', install.run], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
    });
  };

  it('uses exact platform and integrity cache identities without rclone environment collisions', () => {
    for (const tool of cases) {
      const cache = step(prChecks.jobs[tool.job], tool.cache);
      assert.equal(cache.uses, cacheAction, tool.name);
      assert.equal(cache.with.key, tool.key, tool.name);
      assert.match(cache.with.path, /\$\{\{ runner\.tool_cache \}\}/, tool.name);
    }

    const rclone = step(prChecks.jobs['host-tests'], 'Install rclone for sync-filter behavioral tests');
    assert.equal(rclone.env.RCLONE_VERSION, undefined);
    assert.equal(rclone.env.RCLONE_RELEASE_VERSION, '${{ steps.rclone-pin.outputs.version }}');
  });

  it('REQ-OPS-045 AC5: downloads a missing archive once and reuses the valid archive', () => {
    for (const tool of cases) {
      const root = mkdtempSync(join(tmpdir(), `codeflare-${tool.name}-cache-`));
      try {
        mkdirSync(join(root, 'runner-temp'));
        const bin = prepareCommands(root);
        const archive = join(root, `${tool.name}.archive`);
        const events = join(root, 'events.log');

        const miss = runInstaller({ tool, archive, root, bin });
        assert.equal(miss.status, 0, `${tool.name} miss: ${miss.stderr}`);
        assert.match(readFileSync(events, 'utf8'), /^download\n(?:attest\n)?extract\n(?:install\n)?(?:execute\n)+$/);

        writeFileSync(events, '');
        const hit = runInstaller({ tool, archive, root, bin });
        assert.equal(hit.status, 0, `${tool.name} hit: ${hit.stderr}`);
        assert.match(readFileSync(events, 'utf8'), /^(?:attest\n)?extract\n(?:install\n)?(?:execute\n)+$/);
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(`/tmp/${tool.name}`, { force: true });
      }
    }
  });

  it('REQ-OPS-045 AC6: rejects a corrupted restored archive before extraction or execution', () => {
    for (const tool of cases) {
      const root = mkdtempSync(join(tmpdir(), `codeflare-${tool.name}-corrupt-`));
      try {
        mkdirSync(join(root, 'runner-temp'));
        const bin = prepareCommands(root);
        const archive = join(root, `${tool.name}.archive`);
        const events = join(root, 'events.log');
        writeFileSync(archive, 'corrupted');
        writeFileSync(events, '');

        const result = runInstaller({ tool, archive, root, bin });
        assert.notEqual(result.status, 0, tool.name);
        assert.equal(readFileSync(events, 'utf8'), '', tool.name);
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(`/tmp/${tool.name}`, { force: true });
      }
    }
  });
});

describe('least-privilege workflow boundaries', () => {
  it('grants no repository permission to the source-policy check', () => {
    assert.deepEqual(promotion.permissions, {});
  });

  it('grants pentest source access only to jobs that check out scripts', () => {
    assert.deepEqual(pentest.permissions, {});
    assert.deepEqual(pentest.jobs.target.permissions, { contents: 'read' });
    assert.deepEqual(pentest.jobs.tls.permissions, { contents: 'read' });
    for (const name of ['security-headers', 'auth-gate', 'info-disclosure', 'injection', 'http-methods']) {
      assert.equal(pentest.jobs[name].permissions, undefined, name);
    }
  });

  it('exposes the release token only to steps that invoke GitHub release APIs', () => {
    const job = release.jobs.sign;
    assert.equal(job.env?.GH_TOKEN, undefined);
    assert.equal(step(job, 'Validate release source').env.GH_TOKEN, '${{ github.token }}');
    assert.equal(step(job, 'Upload signed release assets').env.GH_TOKEN, '${{ github.token }}');
    for (const name of ['Build deterministic release archive', 'Install Cosign', 'Sign release assets', 'Attest release assets']) {
      assert.equal(step(job, name).env?.GH_TOKEN, undefined, name);
    }
  });
});

describe('REQ-OPS-022 AC6: bounded changed-production-line LCOV gate', () => {
  const productionDiff = (path, range = '1,5') => [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -0,0 +${range} @@`,
    '+changed',
  ].join('\n');
  const lcov = (path, hits) => [
    'TN:',
    `SF:${path}`,
    ...hits.map(([line, count]) => `DA:${line},${count}`),
    'end_of_record',
  ].join('\n');

  it('REQ-OPS-022 AC6: accepts a practical 80% changed-line floor without requiring 100%', () => {
    const result = evaluateChangedLineCoverage({
      diff: productionDiff('src/example.ts'),
      lcov: lcov('src/example.ts', [[1, 1], [2, 1], [3, 1], [4, 1], [5, 0]]),
      packageRoot: '.',
      threshold: 80,
    });

    assert.equal(result.ok, true);
    assert.equal(result.covered, 4);
    assert.equal(result.total, 5);
    assert.equal(result.percentage, 80);
  });

  it('REQ-OPS-022 AC6: fails when changed executable production lines fall below the package floor', () => {
    const result = evaluateChangedLineCoverage({
      diff: productionDiff('web-ui/src/example.tsx', '10,2'),
      lcov: lcov('web-ui/src/example.tsx', [[10, 1], [11, 0]]),
      packageRoot: 'web-ui',
      threshold: 70,
    });

    assert.equal(result.ok, false);
    assert.match(result.message, /50%.*70%/);
  });

  it('REQ-OPS-022 AC6: uses the destination path and changed destination lines for a rename', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 90%',
      'rename from src/old.ts',
      'rename to src/new.ts',
      '--- a/src/old.ts',
      '+++ b/src/new.ts',
      '@@ -4 +4 @@',
      '-old()',
      '+updated()',
    ].join('\n');
    const result = evaluateChangedLineCoverage({
      diff,
      lcov: lcov('src/new.ts', [[4, 1]]),
      packageRoot: '.',
      threshold: 80,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.files, ['src/new.ts']);
  });

  it('REQ-OPS-022 AC6: treats deletions and test-only changes as having no changed production evidence', () => {
    const deletion = [
      'diff --git a/src/retired.ts b/src/retired.ts',
      'deleted file mode 100644',
      '--- a/src/retired.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-retired()',
    ].join('\n');
    const testOnly = productionDiff('src/__tests__/example.test.ts');

    assert.equal(evaluateChangedLineCoverage({ diff: deletion, lcov: null, packageRoot: '.', threshold: 80 }).ok, true);
    assert.equal(evaluateChangedLineCoverage({ diff: testOnly, lcov: null, packageRoot: '.', threshold: 80 }).ok, true);
  });

  it('REQ-OPS-022 AC6: omits only explicitly manual-validation production files', () => {
    const diff = `${productionDiff('web-ui/src/components/admin/ReportsPage.tsx')}\n${productionDiff('web-ui/src/api/client.ts')}`;
    const result = evaluateChangedLineCoverage({
      diff,
      lcov: lcov('web-ui/src/api/client.ts', [[1, 1], [2, 1], [3, 1], [4, 1], [5, 1]]),
      packageRoot: 'web-ui',
      threshold: 70,
      excludedFiles: ['web-ui/src/components/admin/ReportsPage.tsx'],
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.files, ['web-ui/src/api/client.ts']);
  });

  it('REQ-OPS-022 AC6: fails closed on missing, malformed, or file-incomplete LCOV required by a production change', () => {
    const diff = productionDiff('src/example.ts');
    const cases = [
      null,
      'SF:src/example.ts\nDA:not-a-line\nend_of_record',
      lcov('src/different.ts', [[1, 1]]),
    ];

    for (const evidence of cases) {
      const result = evaluateChangedLineCoverage({ diff, lcov: evidence, packageRoot: '.', threshold: 80 });
      assert.equal(result.ok, false);
    }
  });

  it('REQ-OPS-022 AC6: fails closed when the bounded diff or LCOV input limit is exceeded', () => {
    const diff = `${productionDiff('src/example.ts')}\n${'x'.repeat(300)}`;
    const report = `${lcov('src/example.ts', [[1, 1]])}\n${'x'.repeat(300)}`;

    assert.equal(evaluateChangedLineCoverage({ diff, lcov: report, packageRoot: '.', threshold: 80, maxDiffBytes: 100 }).ok, false);
    assert.equal(evaluateChangedLineCoverage({ diff: productionDiff('src/example.ts'), lcov: report, packageRoot: '.', threshold: 80, maxLcovBytes: 100 }).ok, false);
  });

  it('REQ-OPS-022 AC6: checks the exact base tree in a shallow checkout without a merge base', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'coverage-shallow-'));
    const source = join(fixture, 'source');
    const origin = join(fixture, 'origin.git');
    const checkout = join(fixture, 'checkout');
    const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

    try {
      mkdirSync(join(source, 'src'), { recursive: true });
      assert.equal(git(source, ['init', '--initial-branch=review']).status, 0);
      assert.equal(git(source, ['config', 'user.name', 'Coverage Test']).status, 0);
      assert.equal(git(source, ['config', 'user.email', 'coverage@example.invalid']).status, 0);
      writeFileSync(join(source, 'src/example.ts'), 'export const value = 1;\n');
      assert.equal(git(source, ['add', 'src/example.ts']).status, 0);
      assert.equal(git(source, ['commit', '-m', 'base']).status, 0);
      const base = git(source, ['rev-parse', 'HEAD']).stdout.trim();

      writeFileSync(join(source, 'src/example.ts'), 'export const value = 2;\n');
      assert.equal(git(source, ['commit', '-am', 'head']).status, 0);
      assert.equal(git(fixture, ['init', '--bare', origin]).status, 0);
      assert.equal(git(source, ['remote', 'add', 'origin', origin]).status, 0);
      assert.equal(git(source, ['push', 'origin', 'HEAD:refs/heads/review']).status, 0);
      assert.equal(git(fixture, ['clone', '--depth=1', '--branch=review', `file://${origin}`, checkout]).status, 0);
      assert.notEqual(git(checkout, ['cat-file', '-e', `${base}^{commit}`]).status, 0);

      const fetchBase = coverageAction.runs.steps.find((candidate) => candidate.name === 'Fetch changed-line base commit');
      const fetched = spawnSync('bash', ['-c', fetchBase.run], {
        cwd: checkout,
        encoding: 'utf8',
        env: { ...process.env, CHANGED_BASE: base },
      });
      assert.equal(fetched.status, 0, fetched.stderr);
      assert.equal(git(checkout, ['cat-file', '-e', `${base}^{commit}`]).status, 0);
      assert.notEqual(git(checkout, ['merge-base', base, 'HEAD']).status, 0);

      const log = join(checkout, 'coverage.log');
      const report = join(checkout, 'lcov.info');
      writeFileSync(log, 'All files | 100 | 100 | 100 | 100 |\n');
      writeFileSync(report, 'SF:src/example.ts\nDA:1,1\nend_of_record\n');
      const checked = spawnSync(
        process.execPath,
        [join(ROOT, 'scripts/ci/check-coverage-result.mjs'), log, '0', 'false', report, base, '.', '80'],
        { cwd: checkout, encoding: 'utf8' },
      );

      assert.equal(checked.status, 0, checked.stderr);
      assert.match(checked.stdout, /changed production line coverage 100%/);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-022 AC6: excludes generated TypeScript before buffering the package source diff', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'coverage-artifact-'));
    const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

    try {
      mkdirSync(join(fixture, 'src'), { recursive: true });
      assert.equal(git(fixture, ['init', '--initial-branch=review']).status, 0);
      assert.equal(git(fixture, ['config', 'user.name', 'Coverage Test']).status, 0);
      assert.equal(git(fixture, ['config', 'user.email', 'coverage@example.invalid']).status, 0);
      writeFileSync(join(fixture, 'src/example.ts'), 'export const value = 1;\n');
      assert.equal(git(fixture, ['add', '.']).status, 0);
      assert.equal(git(fixture, ['commit', '-m', 'base']).status, 0);
      const base = git(fixture, ['rev-parse', 'HEAD']).stdout.trim();

      // One changed production line beside a regenerated artifact whose own diff is larger
      // than the checker's entire diff bound. The evaluator can never consult that file, so
      // buffering it only cost the job its budget: the whole-repository request died with
      // ENOBUFS and reported it as an unreadable pull-request diff.
      writeFileSync(join(fixture, 'src/example.ts'), 'export const value = 2;\n');
      mkdirSync(join(fixture, 'src/lib'), { recursive: true });
      const artifact = 'export const generated = "payload";\n'.repeat(400_000);
      writeFileSync(join(fixture, 'src/lib/agent-seed.generated.ts'), artifact);
      assert.equal(git(fixture, ['add', '.']).status, 0);
      assert.equal(git(fixture, ['commit', '-m', 'head']).status, 0);
      // Measured from what was written rather than from a second `git diff`: reading a diff
      // this size back through spawnSync is the exact failure under test, so the guard would
      // truncate at ENOBUFS and trip on itself before reaching the assertion it exists for.
      assert.ok(
        artifact.length > CHANGED_COVERAGE_LIMITS.maxDiffBytes,
        `fixture artifact must exceed the ${CHANGED_COVERAGE_LIMITS.maxDiffBytes}-byte bound, got ${artifact.length}`,
      );

      const log = join(fixture, 'coverage.log');
      const report = join(fixture, 'lcov.info');
      writeFileSync(log, 'All files | 100 | 100 | 100 | 100 |\n');
      writeFileSync(report, 'SF:src/example.ts\nDA:1,1\nend_of_record\n');
      const checked = spawnSync(
        process.execPath,
        [join(ROOT, 'scripts/ci/check-coverage-result.mjs'), log, '0', 'false', report, base, '.', '80'],
        { cwd: fixture, encoding: 'utf8' },
      );

      assert.equal(checked.status, 0, checked.stderr);
      assert.match(checked.stdout, /changed production line coverage 100%/);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-022 AC6: enforces the floor for a package rooted below the repository root', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'coverage-package-root-'));
    const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

    try {
      mkdirSync(join(fixture, 'web-ui/src'), { recursive: true });
      assert.equal(git(fixture, ['init', '--initial-branch=review']).status, 0);
      assert.equal(git(fixture, ['config', 'user.name', 'Coverage Test']).status, 0);
      assert.equal(git(fixture, ['config', 'user.email', 'coverage@example.invalid']).status, 0);
      writeFileSync(join(fixture, 'web-ui/src/example.ts'), 'export const first = 1;\nexport const second = 1;\n');
      assert.equal(git(fixture, ['add', '.']).status, 0);
      assert.equal(git(fixture, ['commit', '-m', 'base']).status, 0);
      const base = git(fixture, ['rev-parse', 'HEAD']).stdout.trim();

      writeFileSync(join(fixture, 'web-ui/src/example.ts'), 'export const first = 2;\nexport const second = 2;\n');
      assert.equal(git(fixture, ['commit', '-am', 'head']).status, 0);

      const log = join(fixture, 'web-ui/coverage.log');
      const report = join(fixture, 'web-ui/lcov.info');
      writeFileSync(log, 'All files | 100 | 100 | 100 | 100 |\n');
      // Both changed lines are production lines; only the first is covered.
      writeFileSync(report, 'SF:web-ui/src/example.ts\nDA:1,1\nDA:2,0\nend_of_record\n');
      // Run from the package directory, which is where the composite action puts the
      // checker. A package-relative pathspec would resolve under web-ui/web-ui here, match
      // nothing, and report a clean 100% instead of the miss below.
      const checked = spawnSync(
        process.execPath,
        [join(ROOT, 'scripts/ci/check-coverage-result.mjs'), log, '0', 'false', report, base, 'web-ui', '80'],
        { cwd: join(fixture, 'web-ui'), encoding: 'utf8' },
      );

      assert.equal(checked.status, 1);
      assert.match(checked.stderr, /changed production line coverage 50% is below the 80% package floor \(1\/2\)/);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-022 AC6: fails when fetch succeeds without resolving the exact base commit', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'coverage-unresolved-base-'));
    const fakeBin = join(fixture, 'bin');
    const gitLog = join(fixture, 'git.log');
    const base = '0123456789abcdef0123456789abcdef01234567';

    try {
      mkdirSync(fakeBin);
      const fakeGit = join(fakeBin, 'git');
      writeFileSync(fakeGit, [
        '#!/bin/sh',
        'printf "%s\\n" "$*" >> "$FAKE_GIT_LOG"',
        '[ "$1" = "fetch" ] && exit 0',
        '[ "$1" = "cat-file" ] && exit 1',
        'exit 99',
        '',
      ].join('\n'));
      chmodSync(fakeGit, 0o755);

      const fetchBase = coverageAction.runs.steps.find((candidate) => candidate.name === 'Fetch changed-line base commit');
      const fetched = spawnSync('/bin/bash', ['-c', fetchBase.run], {
        cwd: fixture,
        encoding: 'utf8',
        env: {
          ...process.env,
          CHANGED_BASE: base,
          FAKE_GIT_LOG: gitLog,
          PATH: `${fakeBin}:${process.env.PATH}`,
        },
      });

      assert.equal(fetched.status, 1);
      assert.equal(fetched.stdout, '::error::unable to resolve the exact changed-base commit\n');
      assert.equal(fetched.stderr, '');
      assert.deepEqual(readFileSync(gitLog, 'utf8').trim().split('\n'), [
        `cat-file -e ${base}^{commit}`,
        `fetch --no-tags --depth=1 origin ${base}`,
        `cat-file -e ${base}^{commit}`,
      ]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-022 AC5/AC6: merges affected package matrix coverage with package-specific changed-line floors', () => {
    for (const [jobName, matrixJob, inputs] of [
      ['coverage-backend', 'backend-tests', {
        'artifact-prefix': 'backend-shard',
        slug: 'backend',
        'package-root': '.',
        'changed-base': '${{ github.event.pull_request.base.sha }}',
        'changed-line-threshold': '80',
        'statements-threshold': '0',
        'branches-threshold': '80',
        'functions-threshold': '89',
        'lines-threshold': '89',
      }],
      ['coverage-frontend', 'frontend-tests', {
        'artifact-prefix': 'frontend-shard',
        slug: 'frontend',
        'package-root': 'web-ui',
        'changed-base': '${{ github.event.pull_request.base.sha }}',
        'changed-line-threshold': '70',
        'changed-line-exclusions': 'web-ui/src/components/admin/ActivityPage.tsx, web-ui/src/components/admin/AdministrationLayout.tsx, web-ui/src/components/admin/AdministrationOverview.tsx, web-ui/src/components/admin/AnalyticsPage.tsx, web-ui/src/components/admin/AnalyticsUserDetail.tsx, web-ui/src/components/admin/EnvironmentAreaFields.tsx, web-ui/src/components/admin/EnvironmentIndex.tsx, web-ui/src/components/admin/ReportsPage.tsx, web-ui/src/components/admin/environment-areas.ts',
        'statements-threshold': '75',
        'branches-threshold': '63',
        'functions-threshold': '75',
        'lines-threshold': '77',
      }],
    ]) {
      const job = prChecks.jobs[jobName];
      assert.deepEqual(job.needs, ['changes', matrixJob]);
      const merges = job.steps.filter(candidate => candidate.uses === '$/.github/actions/merge-coverage');
      assert.equal(merges.length, 1);
      const { 'expected-shards': count, ...policy } = merges[0].with;
      assert.ok(count); // Evaluated for each route above.
      assert.deepEqual(policy, inputs);
    }
  });
});

describe('shared CI components', () => {
  it('installs every fuzz package tree before its corresponding suite', () => {
    const steps = fuzz.jobs.fuzz.steps;
    const installs = steps.filter((candidate) => candidate.uses === '$/.github/actions/install-deps');
    assert.deepEqual(installs.map((candidate) => candidate.with), [
      { directory: '.', 'key-prefix': 'root', 'save-cache': 'false' },
      { directory: 'web-ui', 'key-prefix': 'webui', 'save-cache': 'false' },
      { directory: 'host', 'key-prefix': 'fuzz-host' },
    ]);
    for (const [directory, suite] of [
      ['.', 'Run backend fuzz tests (extended iterations)'],
      ['web-ui', 'Run frontend fuzz tests'],
      ['host', 'Run host fuzz tests'],
    ]) {
      const installIndex = steps.findIndex((candidate) => candidate.with?.directory === directory);
      const suiteIndex = steps.findIndex((candidate) => candidate.name === suite);
      assert.ok(installIndex >= 0 && installIndex < suiteIndex, `${directory} dependencies must precede ${suite}`);
    }
    assert.doesNotMatch(JSON.stringify(steps), /npm ci/);
  });

  it('normalizes the pentest target once and fans six probes out from that output', () => {
    const target = pentest.jobs.target;
    assert.equal(target.outputs.target, '${{ steps.normalize.outputs.target }}');
    assert.equal(
      step(target, 'Normalize target URL').run,
      'node scripts/ci/normalize-https-origin.mjs "$RAW_TARGET" target',
    );
    const probes = ['security-headers', 'tls', 'auth-gate', 'info-disclosure', 'injection', 'http-methods'];
    for (const name of probes) {
      const job = pentest.jobs[name];
      assert.equal(job.needs, 'target', name);
      assert.equal(job.env.TARGET, '${{ needs.target.outputs.target }}', name);
      assert.equal(step(job, 'Normalize target URL'), undefined, name);
    }
  });
});
