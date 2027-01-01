// Behavioral tests for the two fail-closed CI gates that decide whether a test
// run counts as green. They run under plain Node (they spawn the gate scripts as
// subprocesses and build temp trees), so they are listed in
// vitest.node-suite.mjs rather than the Workers pool.
//
// REQ-OPS-003: PR checks run lint, test, typecheck and security audit.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { CLOUDFLARE_TEST_OPTIONS } from '../../../vitest.config';
import { NODE_SUITE_FILES, nodeSuiteFiles } from '../../../vitest.node-suite.mjs';
import { sharedCacheEnabled } from '../../../scripts/ci/container-build-cache-policy.mjs';
import { SUITES } from '../../../scripts/ci/suites.mjs';
import { assignWeightedFiles, selectBackendGroup } from '../../../scripts/ci/select-weighted-backend-tests.mjs';
import { updateCodeServerPins } from '../../../scripts/ci/update-code-server-pins.mjs';
import { updateSilverBulletPins } from '../../../scripts/ci/update-silverbullet-pins.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPLETENESS = join(REPO, 'scripts/ci/check-suite-completeness.mjs');
const REPORT_GATE = join(REPO, 'scripts/ci/check-vitest-report.mjs');
const COVERAGE_GATE = join(REPO, 'scripts/ci/check-coverage-result.mjs');
const COVERAGE_MERGER = join(REPO, 'scripts/ci/merge-shard-coverage.mjs');
const WEIGHTED_SELECTOR = join(REPO, 'scripts/ci/select-weighted-backend-tests.mjs');
const CODE_SERVER_PIN_UPDATER = join(REPO, 'scripts/ci/update-code-server-pins.mjs');
const SILVERBULLET_PIN_UPDATER = join(REPO, 'scripts/ci/update-silverbullet-pins.mjs');
const SHADOW_PINS_WORKFLOW = join(REPO, '.github/workflows/bump-shadow-pins.yml');

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'suite-gates-'));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

type CacheStep = {
  name?: string;
  id?: string;
  run?: string;
  uses?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  'continue-on-error'?: boolean;
};
type WorkflowPermissions = Record<string, string>;
type CacheJob = {
  permissions?: WorkflowPermissions;
  steps?: CacheStep[];
  needs?: string | string[];
  strategy?: { 'max-parallel'?: number };
  if?: string;
  'timeout-minutes'?: number;
};
type CacheWorkflow = {
  permissions?: WorkflowPermissions;
  jobs: Record<string, CacheJob>;
};

const PERMISSION_LEVEL = { none: 0, read: 1, write: 2 } as const;

function requiredReusableWorkflowPermissions(workflow: CacheWorkflow) {
  const required: WorkflowPermissions = {};
  for (const job of Object.values(workflow.jobs)) {
    for (const [scope, level] of Object.entries(job.permissions ?? workflow.permissions ?? {})) {
      if (!(level in PERMISSION_LEVEL)) throw new Error(`unsupported ${scope} permission: ${level}`);
      const existing = required[scope];
      if (
        !existing
        || PERMISSION_LEVEL[level as keyof typeof PERMISSION_LEVEL]
          > PERMISSION_LEVEL[existing as keyof typeof PERMISSION_LEVEL]
      ) {
        required[scope] = level;
      }
    }
  }
  return required;
}

function readCacheWorkflowContract() {
  const testWorkflow = parseYaml(
    readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8'),
  ) as CacheWorkflow;
  const imageWorkflow = parseYaml(
    readFileSync(join(REPO, '.github/workflows/container-image.yml'), 'utf8'),
  ) as { jobs: Record<string, CacheJob> };
  const deployWorkflow = parseYaml(
    readFileSync(join(REPO, '.github/workflows/deploy.yml'), 'utf8'),
  ) as { jobs: Record<string, CacheJob> };
  return {
    testWorkflow,
    imageJob: imageWorkflow.jobs.image,
    deployWorkflow,
  };
}

function cacheBuildCommand(steps: CacheStep[] | undefined, name: string) {
  return steps?.find((step) => step.name === name)?.run ?? '';
}

function sharedCacheLogin(steps: CacheStep[] | undefined) {
  return steps?.find((step) => step.name === 'Log in to GHCR for shared BuildKit cache');
}

function cachePrefixedArguments(args: string[]) {
  return args.filter((arg) => arg.startsWith('--cache-'));
}

function valuesFollowing(args: string[], flag: string) {
  return args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : []);
}

function captureDockerBuildArguments(command: string, cacheEnabled: boolean, label: string) {
  const bin = join(work, 'bin');
  const docker = join(bin, 'docker');
  const argsFile = join(work, `${label}-${cacheEnabled}.args`);
  const githubOutput = join(work, `${label}-${cacheEnabled}.output`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(docker, '#!/usr/bin/env bash\nset -euo pipefail\nprintf \'%s\\n\' "$@" > "$DOCKER_ARGS_FILE"\n');
  chmodSync(docker, 0o755);
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-euo', 'pipefail', '-c', command],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        CACHE_ENABLED: String(cacheEnabled),
        CODING_AGENTS: 'claude-code,codex,copilot,antigravity,opencode,pi',
        DOCKER_ARGS_FILE: argsFile,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_REPOSITORY: 'owner/codeflare',
        IMAGE: 'complete-image:test',
        IMAGE_NAME: 'registry.example/codeflare',
        REF: '0123456789012345678901234567890123456789',
        TAG: 'in-test',
      },
    },
  );
  expect(result.status, `${label}: ${result.stderr}`).toBe(0);
  return readFileSync(argsFile, 'utf8').trim().split('\n');
}

function touch(root: string, relPath: string) {
  const p = join(root, relPath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, '');
}

/** A tree whose only backend test files are `files` (plus the Node suite). */
function tree(files: string[]) {
  const root = join(work, 'tree');
  mkdirSync(root, { recursive: true });
  for (const f of [...NODE_SUITE_FILES, ...files]) touch(root, f);
  return root;
}

/** A vitest JSON report naming `files` as collected, each with one assertion. */
function report(artifactDir: string, name: string, files: string[]) {
  const p = join(work, 'artifacts', artifactDir);
  mkdirSync(p, { recursive: true });
  writeFileSync(
    join(p, name),
    JSON.stringify({
      numTotalTests: files.length,
      numFailedTests: 0,
      numFailedTestSuites: 0,
      testResults: files.map((f) => ({
        // An absolute path under the tree the gate is run against, which is what
        // vitest actually writes. The old synthetic `/checkout/` prefix only
        // worked because the gate located the suite directory by searching for
        // `/<dir>/` inside the string; now that it relativises against cwd — the
        // exact operation, and the one production does — a fabricated prefix
        // outside the run directory produces `../../..` paths and matches
        // nothing. The fixture was the unfaithful half.
        name: join(work, 'tree', f),
        startTime: 0,
        endTime: 10,
        assertionResults: [{ status: 'passed' }],
      })),
    }),
  );
}

function runCompleteness(lanes: Record<string, string>, cwd: string, artifactRoot = 'artifacts') {
  // The gate requires a result for EVERY suite lane, because an absent key is
  // indistinguishable from a skipped lane and would disarm that suite silently.
  // Default the lanes a given test is not exercising to 'skipped' (inert: no
  // reports + skipped is the documented pass) so each case stays focused on one
  // suite without the others failing it for an unrelated reason — and, more
  // importantly, so the cases that assert exit 1 still fail for the defect under
  // test rather than for a missing key.
  const allLanes = Object.fromEntries(SUITES.map((s: { lane: string }) => [s.lane, 'skipped']));
  return spawnSync(
    process.execPath,
    [COMPLETENESS, join(work, artifactRoot), JSON.stringify({ ...allLanes, ...lanes })],
    { cwd, encoding: 'utf8' },
  );
}

describe('REQ-OPS-003 AC6: Browser IDE extension suite ownership', () => {
  it('REQ-OPS-003: native engine and compatibility transforms select host verification', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    const filterSource = testWorkflow.jobs.changes.steps?.find((step) => step.id === 'filter')?.with?.filters;
    const filters = parseYaml(filterSource as string) as Record<string, unknown[]>;
    const patterns = flattenPatterns(filters.host);
    for (const path of ['image/impeccable-engine.json', 'image/impeccable-engine-legacy.json', 'image/impeccable-engine-4.4.0.json', 'image/impeccable-engine-4.5.0.json', 'scripts/patch-impeccable-engine.py', 'scripts/impeccable-launcher.mjs', 'scripts/update-impeccable-skill.mjs', 'scripts/patch-pi-plan-mode-tool-policy.mjs']) {
      expect(matchesAny(path, patterns), path).toBe(true);
    }
    for (const path of ['preseed/agents/claude/skills/impeccable/scripts/live-browser.js', 'preseed/agents/pi/skills/impeccable/scripts/live-browser.js', 'scripts/update-impeccable-skill.mjs']) {
      expect(matchesAny(path, flattenPatterns(filters.webui)), path).toBe(true);
    }
    expect(testWorkflow.jobs.summary.needs).toContain('impeccable-engine');
  });

  it('REQ-OPS-058 AC6-AC7: configures the native source regression without a container build and with a one-minute probe timeout', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    const job = testWorkflow.jobs['impeccable-engine'];

    expect(job['timeout-minutes']).toBe(2);
    expect(job.steps).toEqual([
      {
        uses: expect.stringMatching(/^actions\/checkout@[0-9a-f]{40}$/),
        with: {
          'persist-credentials': false,
          ref: '${{ github.event.pull_request.head.sha || github.sha }}',
        },
      },
      {
        ...(job.steps?.[1]?.name === undefined ? {} : { name: expect.any(String) }),
        uses: expect.stringMatching(/^actions\/cache@[0-9a-f]{40}$/),
        with: { path: '${{ runner.temp }}/impeccable-source', key: expect.stringContaining('impeccable-source-') },
      },
      {
        name: 'Verify the pinned patched engine source',
        env: { CI_ARCHIVE_DIR: '${{ runner.temp }}/impeccable-source' },
        'timeout-minutes': 1,
        run: 'python3 scripts/ci/impeccable-engine-source.py',
      },
    ]);
  });

  it('routes owned Browser IDE paths through the workflow classifier while leaving docs-only changes inert', () => {
    const workflow = parseYaml(readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8')) as {
      jobs: { changes: { steps: Array<{ id?: string; with?: { filters?: string } }> } };
    };
    const filterSource = workflow.jobs.changes.steps.find((step) => step.id === 'filter')?.with?.filters;
    expect(filterSource).toBeTypeOf('string');
    const filters = parseYaml(filterSource!) as Record<string, unknown[]>;
    const idePatterns = flattenPatterns(filters.ide);
    const hostPatterns = flattenPatterns(filters.host);

    expect(matchesAny('openvscode/agent-sidebar/src/extension.ts', idePatterns)).toBe(true);
    // code-server coupled-pin PRs update Dockerfile and must run the packaged IDE lane.
    expect(matchesAny('Dockerfile', idePatterns)).toBe(true);
    expect(matchesAny('scripts/ci/smoke-openvscode-sidebar-image.mjs', idePatterns)).toBe(true);
    expect(matchesAny('scripts/browser-ide-ui-state.py', idePatterns)).toBe(true);
    expect(matchesAny('scripts/browser-ide-ui-state.py', hostPatterns)).toBe(true);
    expect(matchesAny('preseed/agents/pi/extensions/sidebar-approval.ts', idePatterns)).toBe(true);
    expect(matchesAny('.github/workflows/test.yml', idePatterns)).toBe(true);
    expect(matchesAny('documentation/lanes/container.md', idePatterns)).toBe(false);
  });

  it('routes every real Pi runtime verifier input through its dedicated owner', () => {
    const workflow = parseYaml(readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8')) as {
      jobs: { changes: { steps: Array<{ id?: string; with?: { filters?: string } }> } };
    };
    const source = workflow.jobs.changes.steps.find((step) => step.id === 'filter')?.with?.filters;
    const filters = parseYaml(source!) as Record<string, unknown[]>;
    const piPatterns = flattenPatterns(filters.pi);
    for (const path of [
      'Dockerfile',
      '.dockerignore',
      'openvscode/agent-sidebar/package.json',
      'openvscode/agent-sidebar/package-lock.json',
      'scripts/qualify-pi-mcp.mjs',
      'host/__tests__/pi-mcp-stock.test.js',
      'host/__fixtures__/pi-mcp-extension-server.mjs',
      'preseed/agents/pi/test/adapter-proxy.test.mjs',
      'preseed/agents/pi/package-lock.json',
      'preseed/agents/pi/test/runtime-projection.test.mjs',
      'src/lib/agent-seed.generated.ts',
      'scripts/materialize-agent-seed.mjs',
      'scripts/measure-pi-runtime-context.mjs',
      'scripts/pi-prompt-contract.mjs',
      'scripts/verify-pi-prompt.mjs',
    ]) expect(matchesAny(path, piPatterns), `${path} must select Pi checks`).toBe(true);
    expect(matchesAny('scripts/fix-broken-sourcemaps.js', piPatterns), 'a postinstall-only change must select Pi checks').toBe(true);
    expect(matchesAny('documentation/lanes/container.md', piPatterns)).toBe(false);
  });

  it('installs a pristine lock-matched Pi prompt runtime without executing package scripts', () => {
    const workflow = parseYaml(readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8')) as {
      jobs: { 'pi-prompt': { steps: Array<{ run?: string; 'working-directory'?: string }> } };
    };
    const install = workflow.jobs['pi-prompt'].steps.find(
      (step) => step['working-directory'] === 'preseed/agents/pi' && step.run,
    );
    expect(install?.run).toBeTypeOf('string');

    const packageDirectory = join(work, 'preseed/agents/pi');
    const staleRuntime = join(packageDirectory, 'node_modules/cached-patched-runtime');
    mkdirSync(staleRuntime, { recursive: true });
    writeFileSync(join(staleRuntime, 'package.json'), JSON.stringify({ name: 'cached-patched-runtime', version: '1.0.0' }));
    const manifest = {
      name: 'pi-ci-install-fixture', version: '1.0.0',
      scripts: { install: `node -e "require('node:fs').writeFileSync('lifecycle-ran', 'yes')"` },
    };
    const lock = {
      name: manifest.name, version: manifest.version, lockfileVersion: 3,
      packages: { '': { name: manifest.name, version: manifest.version, hasInstallScript: true } },
    };
    writeFileSync(join(packageDirectory, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(packageDirectory, 'package-lock.json'), JSON.stringify(lock));
    const result = spawnSync('bash', ['-e', '-c', install!.run!], {
      cwd: packageDirectory,
      encoding: 'utf8',
      env: {
        ...process.env, npm_config_offline: 'true', npm_config_cache: join(work, 'npm-cache'),
        npm_config_ignore_scripts: 'false',
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(staleRuntime)).toBe(false);
    expect(existsSync(join(packageDirectory, 'lifecycle-ran'))).toBe(false);
    expect(JSON.parse(readFileSync(join(packageDirectory, 'package-lock.json'), 'utf8'))).toEqual(lock);
  });

  it('preserves the shared cached installer package-script opt-out', () => {
    const action = parseYaml(readFileSync(join(REPO, '.github/actions/install-deps/action.yml'), 'utf8')) as {
      runs: { steps: Array<{ id?: string; uses?: string; if?: string; run?: string; with?: { path?: string } }> };
    };
    const cache = action.runs.steps.find((step) => step.id === 'cache');
    const npmInstall = action.runs.steps.find((step) => step.if === "steps.cache.outputs.cache-hit != 'true'");
    expect(cache?.uses).toMatch(/^actions\/cache\/restore@/);
    expect(cache?.with?.path).toBe('${{ inputs.directory }}/node_modules');
    expect(npmInstall?.run).toBeTypeOf('string');

    const fakeBin = join(work, 'bin');
    const argsLog = join(work, 'timeout-args');
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, 'timeout'), '#!/bin/sh\nprintf "%s\\n" "$*" > "$ARGS_LOG"\n');
    chmodSync(join(fakeBin, 'timeout'), 0o755);
    const executeInstall = (ignoreScripts: string) => spawnSync('bash', ['-c', npmInstall!.run!], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        ARGS_LOG: argsLog,
        DIR: 'preseed/agents/pi',
        IGNORE_SCRIPTS: ignoreScripts,
        PATH: `${fakeBin}:${process.env.PATH}`,
      },
    });
    expect(executeInstall('true').status).toBe(0);
    expect(readFileSync(argsLog, 'utf8')).toContain('npm ci --prefer-offline --no-audit --no-fund --ignore-scripts');
    expect(executeInstall('false').status).toBe(0);
    expect(readFileSync(argsLog, 'utf8')).not.toContain('--ignore-scripts');
  });

  it('audits production lockfiles without depending on restored node_modules trees', () => {
    const workflow = parseYaml(readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8')) as {
      jobs: {
        quality: { steps: Array<{ name?: string; run?: string; if?: string; 'working-directory'?: string; 'timeout-minutes'?: number }> };
        'browser-ide': { steps: Array<{ name?: string; run?: string; if?: string; 'working-directory'?: string; 'timeout-minutes'?: number }> };
      };
    };
    const audits = workflow.jobs.quality.steps.filter((step) => step.name?.startsWith('Security audit'));
    const dependencyGate = "github.event_name == 'workflow_dispatch'";
    expect(audits).toEqual([
      { name: 'Security audit (backend)', if: dependencyGate, run: 'npm audit --package-lock-only --audit-level=high --omit=dev', 'timeout-minutes': 1 },
      { name: 'Security audit (frontend)', if: dependencyGate, run: 'npm audit --package-lock-only --audit-level=high --omit=dev', 'working-directory': 'web-ui', 'timeout-minutes': 1 },
    ]);
    expect(workflow.jobs['browser-ide'].steps.find((step) => step.name === 'Audit pinned extension dependencies')).toEqual({
      name: 'Audit pinned extension dependencies',
      if: dependencyGate,
      'timeout-minutes': 1,
      env: { GH_TOKEN: '${{ github.token }}' },
      run: [
        'audit_status=0',
        'npm audit --package-lock-only --audit-level=high --json > "$RUNNER_TEMP/browser-ide-npm-audit.json" || audit_status=$?',
        'node ../../scripts/ci/check-browser-ide-audit.mjs "$RUNNER_TEMP/browser-ide-npm-audit.json" "$audit_status"',
        '',
      ].join('\n'),
      'working-directory': 'openvscode/agent-sidebar',
    });
  });

  it('registers every owned extension test file for fail-closed report reconciliation', () => {
    expect(SUITES).toContainEqual({
      name: 'browser-ide',
      lane: 'browser-ide',
      dir: 'openvscode',
      extensions: ['.test.ts', '.test.mjs'],
      exclude: [],
      artifacts: ['browser-ide'],
    });
  });

  it('REQ-OPS-002 AC7 + REQ-OPS-003 AC7: PR Checks never build images and deployment runs every packaged smoke gate', () => {
    const { testWorkflow, imageJob } = readCacheWorkflowContract();
    const summary = testWorkflow.jobs.summary;
    expect(testWorkflow.jobs['browser-ide-image-reuse']).toBeUndefined();
    expect(testWorkflow.jobs['browser-ide-image']).toBeUndefined();
    expect(JSON.stringify(testWorkflow)).not.toMatch(/docker buildx build|Build complete image/);
    const requiredJobs = Array.isArray(summary.needs) ? summary.needs : [summary.needs];
    expect(requiredJobs).not.toContain('browser-ide-image-reuse');
    expect(requiredJobs).not.toContain('browser-ide-image');

    const deploymentCommands = imageJob.steps?.flatMap((step) => step.run ?? []).join('\n') ?? '';
    expect(deploymentCommands).toContain('docker buildx build');
    const steps = imageJob.steps ?? [];
    const stepNames = steps.map((step) => step.name);
    const smokeSteps = [
      'Verify packaged native Pi Chat and official Claude',
      'Measure idle code-server resources',
      'Verify real code-server through the session proxy',
    ];
    for (const name of smokeSteps) {
      const index = stepNames.indexOf(name);
      expect(index).toBeGreaterThan(stepNames.indexOf('Build container image'));
      expect(index).toBeLessThan(stepNames.indexOf('Scan image, generate SBOM, and prepare push tooling'));
      expect(index).toBeLessThan(stepNames.indexOf('Push image'));
      expect(steps[index]?.if).toBe("steps.reuse.outputs.reused != 'true'");
    }
    const packaged = steps.find((step) => step.name === smokeSteps[0])?.run ?? '';
    const resources = steps.find((step) => step.name === smokeSteps[1])?.run ?? '';
    const proxy = steps.find((step) => step.name === smokeSteps[2])?.run ?? '';
    expect(packaged).toContain('/opt/codeflare/openvscode/smoke-openvscode-sidebar-image.mjs');
    expect(resources).toMatch(/cold readiness exceeded|process ceiling exceeded|Agent process started|Official Claude process started/);
    expect(proxy).toMatch(/prefixed_http=ready|prefixed_ws=ready|root-scoped initial asset URL/);
  });

  it('REQ-OPS-029 AC1: writes reusable exact-tree evidence only after matrix and merge gates', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    const summary = testWorkflow.jobs.summary as { needs?: string[]; steps?: Array<{ name?: string; run?: string; uses?: string }> };
    expect(summary.needs).toEqual(expect.arrayContaining([
      'backend-tests', 'backend-node-tests', 'frontend-tests', 'host-tests', 'pi-prompt', 'pi-web',
      'coverage-backend', 'coverage-frontend',
    ]));
    const names = summary.steps?.map((step) => step.name) ?? [];
    const reconcile = names.indexOf('Reconcile suite coverage against the tree');
    const write = names.indexOf('Write exact tested-tree receipt');
    const upload = names.indexOf('Upload exact tested-tree receipt');
    expect(reconcile).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(reconcile);
    expect(upload).toBeGreaterThan(write);
    expect(summary.steps?.[write]?.run).toContain('codeflare.pr-checks-receipt.v3');
    expect(summary.steps?.[write]?.run).toContain("git rev-parse 'HEAD^{tree}'");
  });

  it('REQ-OPS-045 AC2: starts every affected workload directly after classification', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    const directWorkloads = [
      'quality', 'typecheck', 'workflow-audit', 'bundle-size',
      'backend-tests', 'backend-node-tests', 'frontend-tests', 'landing-tests', 'pi-prompt', 'pi-web',
      'plan-mode-qualification', 'host-tests', 'browser-ide',
    ];
    for (const name of directWorkloads) expect(testWorkflow.jobs[name].needs).toBe('changes');
  });

  it('REQ-OPS-045 AC3: exposes every backend, frontend, and host matrix leg concurrently', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    // ci-workflow-hardening also verifies each affected and full-run allocation.
    for (const [name, maximum] of [['backend-tests', 12], ['frontend-tests', 3]] as const) {
      expect(testWorkflow.jobs[name].strategy?.['max-parallel']).toBe(maximum);
    }
    for (const name of ['backend-node-tests', 'host-tests']) {
      const strategy = (testWorkflow.jobs[name] as {
        strategy?: { 'max-parallel'?: number; matrix?: { include?: unknown[] } };
      }).strategy;
      expect(strategy?.matrix?.include?.length).toBeGreaterThan(0);
      expect(strategy?.['max-parallel']).toBe(strategy?.matrix?.include?.length);
    }
  });

  it('REQ-OPS-045 AC3: records per-file collection and execution cost', async () => {
    const reporterUrl = pathToFileURL(join(REPO, 'scripts/ci/backend-timing-reporter.mjs')).href;
    const { default: BackendTimingReporter } = await import(reporterUrl);
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await new BackendTimingReporter().onTestRunEnd([{
        moduleId: join(REPO, 'src/__tests__/example.test.ts'),
        diagnostic: () => ({ environmentSetupDuration: 2, prepareDuration: 3,
          collectDuration: 17, setupDuration: 4, duration: 9 }),
      }], [], 'passed');
      const record = output.mock.calls.map(([chunk]) => String(chunk)).find(line => line.startsWith('BACKEND_TIMING '));
      expect(JSON.parse(record!.slice('BACKEND_TIMING '.length))).toEqual({
        file: 'src/__tests__/example.test.ts', totalMs: 35,
        componentsMs: { environment: 2, prepare: 3, collect: 17, setup: 4, tests: 9 },
      });
    } finally {
      output.mockRestore();
    }
  });

  it('balances backend files by measured weight and registers every Host and Pi Web leg', () => {
    const weightedFiles = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'];
    const weights = { 'a.test.ts': 100, 'b.test.ts': 1, 'c.test.ts': 1, 'd.test.ts': 1 };
    expect(assignWeightedFiles(weightedFiles, weights, 2)).toEqual([
      ['a.test.ts'],
      ['b.test.ts', 'c.test.ts', 'd.test.ts'],
    ]);
    expect(assignWeightedFiles(weightedFiles, weights, 2, 100)).toEqual([
      ['a.test.ts', 'd.test.ts'],
      ['b.test.ts', 'c.test.ts'],
    ]);

    const collect = (directory: string, output: string[] = []): string[] => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) collect(path, output);
        else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
          output.push(relative(REPO, path).replaceAll('\\', '/'));
        }
      }
      return output;
    };
    const nodeFiles = new Set(NODE_SUITE_FILES);
    const expectedWorkers = collect(join(REPO, 'src')).filter((file) => !nodeFiles.has(file)).sort();
    const { testWorkflow } = readCacheWorkflowContract();
    const backend = testWorkflow.jobs['backend-tests'];
    const inputs = backend.steps?.find(step => step.uses === '$/.github/actions/vitest-suite')?.with;
    expect(inputs?.script).toBe('test:worker');
    expect(inputs?.['pre-run'] ?? '').toBe('');
    expect(inputs?.coverage).toBe('true');
    for (const count of [11, 12]) {
      const groups = Array.from({ length: count }, (_, index) => selectBackendGroup(`${index + 1}/${count}`));
      expect(groups.every(files => files.length > 0)).toBe(true);
      expect(groups.flat().sort()).toEqual(expectedWorkers);
      expect(new Set(groups.flat()).size).toBe(expectedWorkers.length);
    }
    const selected = spawnSync(process.execPath, [WEIGHTED_SELECTOR, '1/12'], { cwd: REPO, encoding: 'utf8' });
    expect(selected.status, selected.stderr).toBe(0);
    expect(selected.stdout.trim().split('\n')).toEqual(selectBackendGroup('1/12'));

    const node = testWorkflow.jobs['backend-node-tests'] as {
      strategy: { matrix: { include: Array<Record<string, string>> } };
    };
    expect(node.strategy.matrix.include).toEqual([
      { slug: 'native', group: 'native' },
      { slug: 'flue', group: 'flue' },
      { slug: 'rest', group: 'rest' },
    ]);
    expect(nodeSuiteFiles('native')).toEqual(['src/__tests__/operators/loader-runtime.test.ts']);
    expect(nodeSuiteFiles('flue')).toEqual([
      'src/__tests__/operators/loader-flue.test.ts',
      'src/__tests__/operators/loader-flue-1.test.ts',
      'src/__tests__/operators/loader-flue-2.test.ts',
    ]);
    const nodeGroups = ['native', 'flue', 'rest'].map(group => nodeSuiteFiles(group));
    expect(nodeGroups.every(group => group.length > 0)).toBe(true);
    expect(nodeGroups.flat().sort()).toEqual([...NODE_SUITE_FILES].sort());
    expect(new Set(nodeGroups.flat()).size).toBe(NODE_SUITE_FILES.length);
    expect(() => nodeSuiteFiles('unknown')).toThrow('Unsupported Node test group');

    const host = testWorkflow.jobs['host-tests'] as {
      strategy: { matrix: { include: Array<{ shards: string }> } };
    };
    expect(host.strategy.matrix.include.map((leg) => leg.shards)).toEqual([
      '1/6', '2/6', '3/6', '4/6', '5/6', '6/6',
    ]);
    const piWeb = testWorkflow.jobs['pi-web'] as { strategy: { matrix: { lane: string[] } } };
    expect(piWeb.strategy.matrix.lane).toEqual(['services', 'handoff', 'handoff-retry']);

    const action = parseYaml(readFileSync(join(REPO, '.github/actions/vitest-suite/action.yml'), 'utf8')) as {
      runs: { steps: Array<{ name?: string; run?: string }> };
    };
    const notice = action.runs.steps.find((step) => step.name === 'Point at the report and the local repro');
    const rendered = spawnSync('bash', ['-c', notice!.run!], {
      cwd: REPO,
      encoding: 'utf8',
      env: {
        ...process.env,
        NAME: 'backend-shard-1',
        ARTIFACT_URL: 'https://example.invalid/report',
        DIR: '.',
        SCRIPT: 'test:worker',
        SHARD: '',
        BALANCE_GROUP: '1/11',
      },
    });
    expect(rendered.status, rendered.stderr).toBe(0);
    expect(rendered.stdout).toContain('select-weighted-backend-tests.mjs 1/11');
    expect(rendered.stdout).toContain('npm run test:worker -- "${tests[@]}"');

    const frontend = testWorkflow.jobs['frontend-tests'] as { steps: CacheStep[] };
    expect(frontend.steps.some((step) => step.name === 'Build frontend')).toBe(false);
    const frontendBuild = testWorkflow.jobs['frontend-build'] as CacheJob;
    expect(frontendBuild.steps?.some((step) => step.name === 'Build frontend')).toBe(true);
    expect((testWorkflow.jobs.summary?.needs as string[])).toContain('frontend-build');
  });

  it('REQ-OPS-022 AC5: merges affected package coverage only after matrix tests', () => {
    const { testWorkflow } = readCacheWorkflowContract();
    for (const [name, matrix] of [['coverage-backend', 'backend-tests'], ['coverage-frontend', 'frontend-tests']] as const) {
      const job = testWorkflow.jobs[name] as { needs?: string[]; steps?: Array<{ uses?: string }> };
      expect(job.needs).toEqual(['changes', matrix]);
      expect(job.steps?.some((step) => step.uses === '$/.github/actions/merge-coverage')).toBe(true);
    }
  });

  it('REQ-OPS-031 AC3: PR Checks never authenticate to the container cache', () => {
    const { testWorkflow, imageJob } = readCacheWorkflowContract();
    expect(JSON.stringify(testWorkflow)).not.toContain('container-build-cache:linux-amd64');
    expect(JSON.stringify(testWorkflow)).not.toContain('Log in to GHCR for shared BuildKit cache');
    expect(sharedCacheLogin(imageJob.steps)).toMatchObject({
      uses: 'docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550',
      with: {
        registry: 'ghcr.io',
        username: '${{ github.actor }}',
        password: '${{ secrets.GITHUB_TOKEN }}',
      },
    });
  });

  it('REQ-OPS-031 AC1 + AC2 + AC5: deployment alone imports and publishes the shared cache', () => {
    const { imageJob, deployWorkflow } = readCacheWorkflowContract();
    const deployment = cacheBuildCommand(imageJob.steps, 'Build container image');
    const expectedFrom = 'type=registry,ref=ghcr.io/owner/codeflare/container-build-cache:linux-amd64';
    const expectedTo = `${expectedFrom},mode=max,oci-mediatypes=true,image-manifest=true,ignore-error=true`;
    const deploymentArgs = captureDockerBuildArguments(deployment, true, 'ac1-deployment');
    expect(cachePrefixedArguments(deploymentArgs)).toEqual(['--cache-from', '--cache-to']);
    expect(valuesFollowing(deploymentArgs, '--cache-from')).toEqual([expectedFrom]);
    expect(valuesFollowing(deploymentArgs, '--cache-to')).toEqual([expectedTo]);
    expect(imageJob.permissions?.packages).toBe('write');
    expect(deployWorkflow.jobs.container.permissions?.packages).toBe('write');
  });

  it('REQ-OPS-029 AC2: inline deploy verification grants every reusable-workflow permission', () => {
    const { deployWorkflow, testWorkflow } = readCacheWorkflowContract();

    expect(deployWorkflow.jobs.verify.permissions).toEqual(
      requiredReusableWorkflowPermissions(testWorkflow),
    );
  });

  it('REQ-OPS-031 AC4: cache login unavailability cannot block deployment image builds', () => {
    expect(sharedCacheEnabled('success')).toBe(true);
    expect(sharedCacheEnabled('failure')).toBe(false);
    expect(sharedCacheEnabled('skipped')).toBe(false);

    const { imageJob } = readCacheWorkflowContract();
    const login = sharedCacheLogin(imageJob.steps);
    const availability = imageJob.steps?.find((step) => step.name === 'Resolve shared cache availability');
    expect(login).toMatchObject({ id: 'cache-login', 'continue-on-error': true });
    expect(availability).toMatchObject({
      id: 'cache',
      env: { LOGIN_OUTCOME: '${{ steps.cache-login.outcome }}' },
    });
    const args = captureDockerBuildArguments(
      cacheBuildCommand(imageJob.steps, 'Build container image'),
      false,
      'ac8-deployment',
    );
    expect(args).toEqual(expect.arrayContaining(['buildx', 'build', '--load']));
    expect(cachePrefixedArguments(args)).toEqual([]);
  });

  it('fails closed on coverage evidence and bounds the backend crash exception', () => {
    const table = ' All files | 100 | 100 | 100 | 100 |\n';
    const passed = ' Test Files  1 passed (1)\n Tests  2 passed (2)\n';
    const crash = '[vitest-pool]: Worker cloudflare-pool emitted error.\n';
    const cases = [
      { name: 'complete success', log: table, status: 0, tolerate: false, expected: 0 },
      { name: 'missing table', log: `${passed}${crash}`, status: 1, tolerate: true, expected: 1 },
      { name: 'failed tests', log: `${table} Tests 1 failed | 2 passed\n${crash}`, status: 1, tolerate: true, expected: 1 },
      { name: 'threshold miss', log: `${table}ERROR: Coverage for lines (79%) does not meet global threshold (80%)\n${crash}`, status: 1, tolerate: true, expected: 1 },
      { name: 'bounded backend crash', log: `${table}${passed}${crash}`, status: 1, tolerate: true, expected: 0 },
      { name: 'crash plus unrelated failure', log: `${table}${passed} Errors  2 errors\n${crash}`, status: 1, tolerate: true, expected: 1 },
      { name: 'untolerated frontend crash', log: `${table}${passed}${crash}`, status: 1, tolerate: false, expected: 1 },
      { name: 'unknown backend failure', log: table, status: 2, tolerate: true, expected: 2 },
    ];

    for (const fixture of cases) {
      const log = join(work, `${fixture.name.replaceAll(' ', '-')}.log`);
      writeFileSync(log, fixture.log);
      const result = spawnSync(
        process.execPath,
        [COVERAGE_GATE, log, String(fixture.status), String(fixture.tolerate)],
        { encoding: 'utf8' },
      );
      expect(result.status, fixture.name).toBe(fixture.expected);
    }
  });

  it('REQ-OPS-022 AC1+AC2+AC4: merges exact shard evidence before enforcing package coverage', () => {
    const artifacts = join(work, 'coverage-artifacts');
    const output = join(work, 'coverage-output');
    const source = join(work, 'src', 'covered.ts');
    const coverage = (first: number, second: number) => ({
      [source]: {
        path: source,
        statementMap: {
          0: { start: { line: 1, column: 0 }, end: { line: 1, column: null } },
          1: { start: { line: 2, column: 0 }, end: { line: 2, column: 1 } },
        },
        fnMap: { 0: { name: 'covered', decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }, loc: { start: { line: 1, column: 0 }, end: { line: 2, column: 1 } }, line: 1 } },
        branchMap: { 0: { line: 1, type: 'if', locations: [
          { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } },
          { start: {}, end: {} },
        ] } },
        s: { 0: first, 1: second },
        f: { 0: first + second },
        b: { 0: [first, second] },
      },
    });
    for (const [name, payload] of [['shard-1', coverage(1, 0)], ['shard-2', coverage(0, 1)]] as const) {
      const dir = join(artifacts, name, 'coverage');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'coverage-final.json'), JSON.stringify(payload));
    }

    const merged = spawnSync(process.execPath, [
      COVERAGE_MERGER, artifacts, output, '2', 'shard', '80', '80', '80', '80',
    ], { encoding: 'utf8' });
    expect(merged.status, merged.stderr).toBe(0);
    expect(merged.stdout).toContain('Merged 2 shard coverage reports');
    expect(readFileSync(join(output, 'lcov.info'), 'utf8')).toContain('DA:2,1');

    // Same function identity, different bundler label: merge complementary hits
    // without counting the uncalled alias as a second, uncovered function.
    for (const [firstName, secondName] of [['covered', 'covered_2'], ['covered_2', 'covered']] as const) {
      const first = coverage(1, 0);
      const second = coverage(0, 1);
      first[source].fnMap[0].name = firstName;
      second[source].fnMap[0].name = secondName;
      first[source].f[0] = 0;
      second[source].f[0] = 1;
      writeFileSync(join(artifacts, 'shard-1', 'coverage', 'coverage-final.json'), JSON.stringify(first));
      writeFileSync(join(artifacts, 'shard-2', 'coverage', 'coverage-final.json'), JSON.stringify(second));
      const aliased = spawnSync(process.execPath, [
        COVERAGE_MERGER, artifacts, output, '2', 'shard', '80', '80', '80', '80',
      ], { encoding: 'utf8' });
      expect(aliased.status, aliased.stderr).toBe(0);
      expect(aliased.stdout).toContain('All files | 100 | 100 | 100 | 100 |');
      expect(readFileSync(join(output, 'lcov.info'), 'utf8')).toContain('DA:1,1');
      expect(readFileSync(join(output, 'lcov.info'), 'utf8')).toContain('DA:2,1');
    }

    const uncalledFirst = coverage(1, 0);
    const uncalledSecond = coverage(0, 1);
    uncalledFirst[source].f[0] = 0;
    uncalledSecond[source].f[0] = 0;
    uncalledSecond[source].fnMap[0].name = 'covered_2';
    writeFileSync(join(artifacts, 'shard-1', 'coverage', 'coverage-final.json'), JSON.stringify(uncalledFirst));
    writeFileSync(join(artifacts, 'shard-2', 'coverage', 'coverage-final.json'), JSON.stringify(uncalledSecond));
    const uncalled = spawnSync(process.execPath, [
      COVERAGE_MERGER, artifacts, output, '2', 'shard', '80', '80', '80', '80',
    ], { encoding: 'utf8' });
    expect(uncalled.status).toBe(1);
    expect(uncalled.stderr).toContain('Coverage for functions (0%) does not meet global threshold (80%)');

    type CoverageFixture = ReturnType<typeof coverage>[string];
    const incompatibleMaps: Array<[string, (record: CoverageFixture) => void, string]> = [
      ['function declaration', (record) => { record.fnMap[0].decl.end.column = 2; }, 'fnMap'],
      ['function body', (record) => { record.fnMap[0].loc.end.line = 3; }, 'fnMap'],
      ['function metadata', (record) => { record.fnMap[0].line = 2; }, 'fnMap'],
      ['function counter identity', (record) => {
        const functions: Record<string, typeof record.fnMap[0]> = record.fnMap;
        const hits: Record<string, number> = record.f;
        functions['1'] = record.fnMap[0];
        hits['1'] = record.f[0];
        delete functions['0'];
        delete hits['0'];
      }, 'fnMap'],
      ['statement', (record) => { record.statementMap[1].end.column = 2; }, 'statementMap'],
      ['branch', (record) => { record.branchMap[0].locations[0].end.column = 2; }, 'branchMap'],
    ];
    for (const [name, mutate, map] of incompatibleMaps) {
      const different = coverage(0, 1);
      different[source].fnMap[0].name = 'covered_2';
      mutate(different[source]);
      writeFileSync(join(artifacts, 'shard-1', 'coverage', 'coverage-final.json'), JSON.stringify(coverage(1, 0)));
      writeFileSync(join(artifacts, 'shard-2', 'coverage', 'coverage-final.json'), JSON.stringify(different));
      const incompatible = spawnSync(process.execPath, [
        COVERAGE_MERGER, artifacts, output, '2', 'shard', '80', '80', '80', '80',
      ], { encoding: 'utf8' });
      expect(incompatible.status, name).toBe(1);
      expect(incompatible.stderr, name).toContain(`${map} differs between shards`);
    }

    const incomplete = spawnSync(process.execPath, [
      COVERAGE_MERGER, artifacts, join(work, 'incomplete'), '3', 'shard', '0', '0', '0', '0',
    ], { encoding: 'utf8' });
    expect(incomplete.status).toBe(1);
    expect(incomplete.stderr).toContain('expected 3 shard coverage reports, found 2');

    const duplicateRoot = join(work, 'duplicate-coverage');
    for (const nested of ['first', 'second']) {
      const dir = join(duplicateRoot, 'shard-1', nested);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'coverage-final.json'), JSON.stringify(coverage(1, 0)));
    }
    const duplicate = spawnSync(process.execPath, [
      COVERAGE_MERGER, duplicateRoot, join(work, 'duplicate'), '2', 'shard', '0', '0', '0', '0',
    ], { encoding: 'utf8' });
    expect(duplicate.status).toBe(1);
    expect(duplicate.stderr).toContain('expected exactly one coverage report for shard-1');
    expect(duplicate.stderr).toContain('expected exactly one coverage report for shard-2');

    const partialRoot = join(work, 'partial-coverage');
    const partialReport = join(partialRoot, 'shard-1', 'coverage', 'coverage-final.json');
    mkdirSync(join(partialRoot, 'shard-1', 'coverage'), { recursive: true });
    type MutableCoverage = {
      statementMap: Record<string, { start: { line: number; column: number }; end: { line: number; column: number } }>;
      fnMap?: Record<string, { decl: { start: { line: number; column: number }; end: { line: number; column: number } }; loc: { start: { line: number; column: number }; end: { line: number; column: number } } }>;
      branchMap: Record<string, { locations: Array<{ start: { line: number; column: number }; end: { line: number; column: number } }> }>;
      s: Record<string, number>;
      f: Record<string, number>;
      b: Record<string, number[]>;
    };
    const malformedCases: Array<[string, (record: MutableCoverage) => void, string]> = [
      ['counter-type', (record) => { record.s['0'] = '1' as unknown as number; }, 'statement counter 0 must be a finite non-negative number'],
      ['missing-map', (record) => { delete record.fnMap; }, 'function map and counters must be objects'],
      ['key-mismatch', (record) => { delete record.s['1']; }, 'statement map and counter keys differ'],
      ['statement-location', (record) => { record.statementMap['0'].start.column = -1; }, 'statement map 0 start position is invalid'],
      ['function-location', (record) => { record.fnMap!['0'].loc.start.line = -1; }, 'function location 0 start position is invalid'],
      ['function-zero-line', (record) => { record.fnMap!['0'].loc.start.line = 0; }, 'function location 0 start position is invalid'],
      ['branch-zero-line', (record) => { record.branchMap['0'].locations[0].start.line = 0; }, 'branch location 0[0] start position is invalid'],
      ['branch-locations', (record) => { record.branchMap['0'].locations = []; }, 'branch map 0 must have locations'],
      ['branch-cardinality', (record) => { record.b['0'] = [1]; }, 'branch counter 0 must match its locations'],
      ['branch-hit', (record) => { record.b['0'][0] = -1; }, 'branch counter 0[0] must be a finite non-negative number'],
    ];
    for (const [name, mutate, message] of malformedCases) {
      const malformed = coverage(1, 0);
      mutate(malformed[source] as unknown as MutableCoverage);
      writeFileSync(partialReport, JSON.stringify(malformed));
      const invalid = spawnSync(process.execPath, [
        COVERAGE_MERGER, partialRoot, join(work, `invalid-${name}`), '1', 'shard', '0', '0', '0', '0',
      ], { encoding: 'utf8' });
      expect(invalid.status, name).toBe(1);
      expect(invalid.stderr, name).toContain(message);
    }

    writeFileSync(partialReport, JSON.stringify(coverage(1, 0)));
    const belowFloor = spawnSync(process.execPath, [
      COVERAGE_MERGER, partialRoot, join(work, 'below-floor'), '1', 'shard', '80', '80', '80', '80',
    ], { encoding: 'utf8' });
    expect(belowFloor.status).toBe(1);
    expect(belowFloor.stderr).toContain('does not meet global threshold');
  });

  it('path-gates backend and frontend coverage through one reusable action', () => {
    const workflow = parseYaml(readFileSync(join(REPO, '.github/workflows/test.yml'), 'utf8')) as {
      jobs: Record<string, {
        if?: string;
        steps?: Array<{ uses?: string }>;
      }>;
    };
    const backend = workflow.jobs['coverage-backend'];
    const frontend = workflow.jobs['coverage-frontend'];

    expect(workflow.jobs.coverage).toBeUndefined();
    expect(backend.if).toContain("needs.changes.outputs.backend == 'true'");
    expect(frontend.if).toContain("needs.changes.outputs.webui == 'true'");
    expect(backend.steps?.some((step) => step.uses === '$/.github/actions/merge-coverage')).toBe(true);
    expect(frontend.steps?.some((step) => step.uses === '$/.github/actions/merge-coverage')).toBe(true);
  });

});

describe('Cloudflare test transport capacity', () => {
  it('enables the larger WebSocket message ceiling for generated payloads', () => {
    expect(CLOUDFLARE_TEST_OPTIONS.miniflare.compatibilityFlags).toContain(
      'increase_websocket_message_size',
    );
  });
});

it('defers an unreviewed Impeccable release before preparing a bump', () => {
  const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8'));
  const step = workflow.jobs.impeccable.steps.find(({ name }: { name?: string }) =>
    name === 'Diff vendored skill against latest bundle');
  const curl = join(work, 'curl');
  const output = join(work, 'github-output');
  writeFileSync(curl, `#!/bin/sh\nprintf '%s\\n' '{"skills":"99.0.0"}'\n`);
  chmodSync(curl, 0o755);
  const result = spawnSync('bash', ['-c', step.run], {
    cwd: REPO, encoding: 'utf8', env: { ...process.env, PATH: `${work}:${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(output, 'utf8')).toBe('skip=true\n');
});

describe('REQ-OPS-032: SilverBullet coupled-pin automation', () => {
  it('resolves the authoritative release digest through the workflow command boundary', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    const resolveStep = workflow.jobs.silverbullet.steps?.find(
      (step) => step.name === 'Resolve the latest release and authoritative digest',
    );
    const fixture = join(work, 'silverbullet-resolve');
    const fakeBin = join(fixture, 'bin');
    const output = join(fixture, 'github-output');
    mkdirSync(join(fixture, 'src/routes/vault'), { recursive: true });
    mkdirSync(fakeBin);
    writeFileSync(join(fixture, 'Dockerfile'), 'SILVERBULLET_VERSION="2.9.0"');
    writeFileSync(
      join(fixture, 'src/routes/vault/native-sw.ts'),
      '/** SilverBullet 2.9.0 native service worker. */',
    );
    writeFileSync(join(fakeBin, 'gh'), '#!/bin/sh\nprintf \'%s\n\' "$FAKE_RELEASE"\n');
    chmodSync(join(fakeBin, 'gh'), 0o755);
    const digest = `sha256:${'a'.repeat(64)}`;
    const asset = {
      name: 'silverbullet-server-linux-x86_64.zip',
      digest,
      browser_download_url: 'https://example.invalid/silverbullet.zip',
    };
    const execute = (release: unknown, outputPath: string) => spawnSync(
      'bash',
      ['-c', resolveStep?.run ?? ''],
      {
        cwd: fixture,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputPath,
          FAKE_RELEASE: JSON.stringify(release),
        },
      },
    );
    const result = execute({ tag_name: 'v2.10.0', assets: [asset] }, output);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf8').trim().split('\n')).toEqual([
      'current=2.9.0',
      'latest=2.10.0',
      `sha256=${'a'.repeat(64)}`,
      'url=https://example.invalid/silverbullet.zip',
    ]);
    const majorOutput = join(fixture, 'unsupported-major-output');
    const unsupported = execute({ tag_name: 'v3.0.1', assets: [asset] }, majorOutput);
    expect(unsupported.status, unsupported.stderr).toBe(0);
    expect(readFileSync(majorOutput, 'utf8')).toBe('skip=true\n');
    expect(execute(
      { tag_name: 'v2.10.0', assets: [{ ...asset, digest: undefined }] },
      join(fixture, 'missing-digest-output'),
    ).status).toBe(1);
  });

  it('updates the Docker pin and vendored worker atomically', () => {
    const dockerfile = [
      'SILVERBULLET_VERSION="2.9.0"',
      'SILVERBULLET_SHA256="old"',
    ].join('\n');
    const nativeWorkerSource = [
      '/** SilverBullet 2.9.0 native service worker. */',
      '/** Drift guard. From SilverBullet 2.9.0. */',
      'export const VAULT_NATIVE_SW_SHA256 = "deadbeef";',
      'export const VAULT_NATIVE_SW_VERBATIM = "old-worker";',
    ].join('\n');
    const worker = 'new Request("/",{cache:"reload"});const replacementTokens="$&-$`-$\'-$${value}"';

    const updated = updateSilverBulletPins(dockerfile, nativeWorkerSource, worker, {
      version: '2.10.0',
      artifactSha256: 'a'.repeat(64),
    });

    expect(updated.dockerfile).toContain('SILVERBULLET_VERSION="2.10.0"');
    expect(updated.dockerfile).toContain(`SILVERBULLET_SHA256="${'a'.repeat(64)}"`);
    expect(updated.nativeWorkerSource).toContain('SilverBullet 2.10.0 native service worker');
    expect(updated.nativeWorkerSource).toContain(JSON.stringify(worker));
    expect(updated.nativeWorkerSource.match(/export const VAULT_NATIVE_SW_VERBATIM/g)).toHaveLength(1);
    expect(updated.nativeWorkerSource).not.toContain('old-worker');
  });

  it('fails closed for malformed release metadata or incomplete pin contracts', () => {
    const nativeWorkerSource = [
      '/** SilverBullet 2.9.0 native service worker. */',
      '/** Drift guard. From SilverBullet 2.9.0. */',
      'export const VAULT_NATIVE_SW_SHA256 = "deadbeef";',
      'export const VAULT_NATIVE_SW_VERBATIM = "old-worker";',
    ].join('\n');
    expect(() => updateSilverBulletPins(
      'SILVERBULLET_VERSION="2.9.0"',
      nativeWorkerSource,
      'new Request("/",{cache:"reload"})',
      { version: '2.10.0', artifactSha256: 'a'.repeat(64) },
    )).toThrow(/SILVERBULLET_SHA256: expected exactly one match/);
    expect(() => updateSilverBulletPins(
      'SILVERBULLET_VERSION="2.9.0"\nSILVERBULLET_SHA256="old"',
      nativeWorkerSource,
      'stale worker',
      { version: 'release prose', artifactSha256: 'not-a-digest' },
    )).toThrow(/release metadata|cache reload/);
  });

  it('executes the updater through its CLI boundary', () => {
    const dockerfile = join(work, 'Dockerfile');
    const nativeWorker = join(work, 'native-sw.ts');
    const worker = join(work, 'service_worker.js');
    writeFileSync(dockerfile, 'SILVERBULLET_VERSION="2.9.0"\nSILVERBULLET_SHA256="old"');
    writeFileSync(nativeWorker, [
      '/** SilverBullet 2.9.0 native service worker. */',
      '/** Drift guard. From SilverBullet 2.9.0. */',
      'export const VAULT_NATIVE_SW_SHA256 = "deadbeef";',
      'export const VAULT_NATIVE_SW_VERBATIM = "old-worker";',
    ].join('\n'));
    writeFileSync(worker, 'new Request("/",{cache:"reload"})');

    const result = spawnSync(process.execPath, [SILVERBULLET_PIN_UPDATER, dockerfile, nativeWorker, worker], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SILVERBULLET_VERSION: '2.10.0',
        SILVERBULLET_SHA256: 'a'.repeat(64),
      },
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(dockerfile, 'utf8')).toContain('SILVERBULLET_VERSION="2.10.0"');
    expect(readFileSync(nativeWorker, 'utf8')).toContain(JSON.stringify(readFileSync(worker, 'utf8')));
  });
});

describe('REQ-OPS-027: code-server coupled-pin automation', () => {
  it('derives and cross-checks packaged provenance through the workflow command boundary', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    const job = workflow.jobs['code-server'];
    const deriveStep = job.steps?.find(
      (step) => step.name === 'Derive code-server pins from the immutable artifact and release tag',
    );
    expect(job).toBeDefined();
    expect(workflow.jobs['openvscode-server']).toBeUndefined();

    const fixture = join(work, 'code-server-resolve');
    const fakeBin = join(fixture, 'bin');
    const archiveRoot = join(fixture, 'archive', 'code-server-4.2.0-linux-amd64');
    const output = join(fixture, 'github-output');
    mkdirSync(join(archiveRoot, 'lib/vscode'), { recursive: true });
    mkdirSync(join(archiveRoot, 'node_modules/js-yaml'), { recursive: true });
    mkdirSync(join(archiveRoot, 'lib/vscode/node_modules/tar'), { recursive: true });
    mkdirSync(fakeBin);
    writeFileSync(join(fixture, 'Dockerfile'), [
      'CODE_SERVER_VERSION="4.1.0"',
      'CODE_SERVER_COMMIT="1111111111111111111111111111111111111111"',
      'CODE_SERVER_CODE_VERSION="1.1.0"',
      'CODE_SERVER_VSCODE_COMMIT="2222222222222222222222222222222222222222"',
      'CODE_SERVER_JS_YAML_VERSION="5.4.1"',
      'CODE_SERVER_IDE_TAR_VERSION="7.5.21"',
    ].join('\n'));
    const packageCommit = '3'.repeat(40);
    const tagCommit = '4'.repeat(40);
    const treeSha = '5'.repeat(40);
    const vscodeCommit = '6'.repeat(40);
    writeFileSync(join(archiveRoot, 'package.json'), JSON.stringify({ version: '4.2.0', commit: packageCommit }));
    writeFileSync(join(archiveRoot, 'lib/vscode/package.json'), JSON.stringify({ version: '1.2.0' }));
    writeFileSync(join(archiveRoot, 'node_modules/js-yaml/package.json'), JSON.stringify({ version: '5.4.3' }));
    writeFileSync(join(archiveRoot, 'lib/vscode/node_modules/tar/package.json'), JSON.stringify({ version: '7.5.22' }));
    writeFileSync(join(archiveRoot, 'lib/vscode/product.json'), JSON.stringify({
      version: '1.2.0',
      commit: packageCommit,
      codeServerVersion: '4.2.0',
    }));
    const archive = join(fixture, 'code-server-4.2.0-linux-amd64.tar.gz');
    const packArchive = () => spawnSync(
      'tar',
      ['-czf', archive, '-C', join(fixture, 'archive'), 'code-server-4.2.0-linux-amd64'],
      { encoding: 'utf8' },
    );
    const tar = packArchive();
    expect(tar.status, tar.stderr).toBe(0);
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/bash
set -euo pipefail
if [ "$1" = "release" ]; then cp "$FAKE_ARCHIVE" "/tmp/$7"; exit 0; fi
case "$2|\${4:-}" in
  'repos/coder/code-server/releases/latest|.tag_name') echo v4.2.0 ;;
  'repos/coder/code-server/git/ref/tags/v4.2.0|.object.type') echo commit ;;
  'repos/coder/code-server/git/ref/tags/v4.2.0|.object.sha') echo "$FAKE_TAG_COMMIT" ;;
  "repos/coder/code-server/git/commits/$FAKE_TAG_COMMIT|.tree.sha") echo "$FAKE_TREE_SHA" ;;
  "repos/coder/code-server/git/trees/$FAKE_TREE_SHA?recursive=1|"*) echo "$FAKE_VSCODE_COMMIT" ;;
  "repos/microsoft/vscode/contents/package.json?ref=$FAKE_VSCODE_COMMIT|.content") echo "$FAKE_CODE_CONTENT" ;;
  *) echo "unexpected gh call: $*" >&2; exit 1 ;;
esac
`);
    chmodSync(join(fakeBin, 'gh'), 0o755);
    const execute = (outputPath: string) => spawnSync('bash', ['-c', deriveStep?.run ?? ''], {
      cwd: fixture,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: outputPath,
        FAKE_ARCHIVE: archive,
        FAKE_TAG_COMMIT: tagCommit,
        FAKE_TREE_SHA: treeSha,
        FAKE_VSCODE_COMMIT: vscodeCommit,
        FAKE_CODE_CONTENT: Buffer.from(JSON.stringify({ version: '1.2.0' })).toString('base64'),
      },
    });
    const result = execute(output);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(output, 'utf8').trim().split('\n')).toEqual([
      'current=4.1.0',
      'latest=4.2.0',
      `commit=${packageCommit}`,
      'code_version=1.2.0',
      `vscode_commit=${vscodeCommit}`,
      'js_yaml_version=5.4.3',
      'ide_tar_version=7.5.22',
    ]);

    writeFileSync(join(archiveRoot, 'lib/vscode/product.json'), JSON.stringify({
      version: '1.2.0',
      commit: '7'.repeat(40),
      codeServerVersion: '4.2.0',
    }));
    const mismatchedTar = packArchive();
    expect(mismatchedTar.status, mismatchedTar.stderr).toBe(0);
    expect(execute(join(fixture, 'mismatch-output')).status).toBe(1);
  });

  it('REQ-OPS-025 AC5: Pi extension bumps align both runtime manifests and install specs', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    const fixture = join(work, 'pi-extension-bump');
    const piDirectory = join(fixture, 'preseed/agents/pi');
    const sharedDirectory = join(fixture, 'preseed/npm-tools');
    const hostTests = join(fixture, 'host/__tests__');
    mkdirSync(sharedDirectory, { recursive: true });
    writeFileSync(join(sharedDirectory, 'package.json'), JSON.stringify({ dependencies: {
      '@juicesharp/rpiv-todo': '2.6.0', 'unrelated-agent': '1.0.0',
    } }));
    mkdirSync(piDirectory, { recursive: true });
    mkdirSync(hostTests, { recursive: true });
    writeFileSync(join(piDirectory, 'package.json'), `${JSON.stringify({
      dependencies: {
        'context-mode': '1.0.0',
        '@earendil-works/pi-coding-agent': '1.3.0',
        '@juicesharp/rpiv-todo': '2.6.0',
        'pi-web-access': '0.18.0',
      },
    }, null, 2)}\n`);
    writeFileSync(join(fixture, 'entrypoint.sh'), [
      "todo='npm:@juicesharp/rpiv-todo@2.6.0'",
      '',
    ].join('\n'));
    writeFileSync(
      join(hostTests, 'pi-settings-packages.test.js'),
      [
        "assert.equal(pkg.dependencies['@juicesharp/rpiv-todo'], '2.6.0');",
        '',
      ].join('\n'),
    );

    const discover = workflow.jobs['pi-extensions-discover'].steps?.find(
      (step) => step.name === 'List Pi extension pins (excluding dedicated atomic owners)',
    )?.run ?? '';
    const output = join(fixture, 'github-output');
    const discovered = spawnSync('bash', ['-c', discover], {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
    expect(discovered.status, discovered.stderr).toBe(0);
    expect(JSON.parse(readFileSync(output, 'utf8').trim().slice('packages='.length))).toEqual([
      '@juicesharp/rpiv-todo',
      'pi-web-access',
    ]);

    const todoApplied = spawnSync(process.execPath, [join(REPO, 'scripts/ci/apply-pi-extension-pin.mjs')], {
      cwd: fixture,
      encoding: 'utf8',
      env: { ...process.env, PKG: '@juicesharp/rpiv-todo', CUR: '2.6.0', LAT: '2.7.1' },
    });
    expect(todoApplied.status, todoApplied.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(sharedDirectory, 'package.json'), 'utf8')).dependencies).toEqual({
      '@juicesharp/rpiv-todo': '2.7.1', 'unrelated-agent': '1.0.0',
    });
    expect(JSON.parse(readFileSync(join(piDirectory, 'package.json'), 'utf8')).dependencies['@juicesharp/rpiv-todo']).toBe('2.7.1');
    expect(readFileSync(join(fixture, 'entrypoint.sh'), 'utf8')).toContain('npm:@juicesharp/rpiv-todo@2.7.1');
    expect(readFileSync(join(hostTests, 'pi-settings-packages.test.js'), 'utf8')).toContain("pkg.dependencies['@juicesharp/rpiv-todo'], '2.7.1'");
  });

  it('REQ-OPS-025 AC6: defers unreviewed Plan Mode releases before branch creation', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ id?: string; run?: string }> }>;
    };
    const gate = workflow.jobs['pi-extensions'].steps?.find(step => step.id === 'plan-review')?.run;
    expect(gate).toBeDefined();
    const fixture = mkdtempSync(join(work, 'plan-mode-review-'));
    const archives = join(fixture, 'host/__fixtures__');
    mkdirSync(archives, { recursive: true });
    copyFileSync(join(REPO, 'host/__fixtures__/narumitw-pi-plan-mode-0.61.0.tgz'), join(archives, 'narumitw-pi-plan-mode-0.61.0.tgz'));
    for (const [version, output] of [['0.0.0', 'deferred=true\n'], ['0.61.0', '']]) {
      const outputPath = join(fixture, 'outputs');
      writeFileSync(outputPath, '');
      const result = spawnSync('bash', ['-e', '-c', gate ?? 'exit 1'], {
        cwd: fixture, encoding: 'utf8', env: { ...process.env, LAT: version, GITHUB_OUTPUT: outputPath },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(outputPath, 'utf8')).toBe(output);
    }
  });

  it('REQ-AGENT-152: Plan Mode shadow bumps execute the locked tool-policy preflight', () => {
    const apply = readFileSync(join(REPO, 'scripts/ci/qualify-pi-extension.sh'), 'utf8');
    const planBranch = apply.match(/if \[ "\$PKG" = '@narumitw\/pi-plan-mode' \]; then\n([\s\S]*?)\nfi/)?.[1];
    expect(planBranch).toBeDefined();

    const version = '0.61.0';
    const archiveName = `narumitw-pi-plan-mode-${version}.tgz`;
    const archive = readFileSync(join(REPO, 'host/__fixtures__', archiveName));
    const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;
    for (const scenario of ['match', 'wrong version', 'wrong integrity', 'missing archive']) {
      const fixture = mkdtempSync(join(work, 'plan-mode-preflight-'));
      const fakeBin = join(fixture, 'bin');
      const preseed = join(fixture, 'preseed/agents/pi');
      const installed = join(preseed, 'node_modules/@narumitw/pi-plan-mode');
      mkdirSync(preseed, { recursive: true });
      mkdirSync(fakeBin);
      mkdirSync(join(fixture, 'scripts'));
      mkdirSync(join(fixture, 'host/__fixtures__'), { recursive: true });
      if (scenario !== 'missing archive') writeFileSync(join(fixture, 'host/__fixtures__', archiveName), archive);
      writeFileSync(join(preseed, 'package-lock.json'), JSON.stringify({ packages: {
        'node_modules/@narumitw/pi-plan-mode': {
          version: scenario === 'wrong version' ? '0.60.1' : version,
          integrity: scenario === 'wrong integrity' ? 'sha512-unreviewed' : integrity,
        },
      } }));
      writeFileSync(join(fakeBin, 'npm'), `#!/bin/sh
set -eu
[ "$1" = ci ]
mkdir -p node_modules/@narumitw/pi-plan-mode
touch node_modules/@narumitw/pi-plan-mode/installed
`, { mode: 0o755 });
      writeFileSync(join(fixture, 'scripts/patch-pi-plan-mode-tool-policy.mjs'), `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [version, root] = process.argv.slice(2);
readFileSync(join(root, 'installed'));
writeFileSync(join(root, 'prepared'), version);
`);

      const executed = spawnSync('bash', ['-e', '-c', planBranch ?? 'exit 1'], {
        cwd: fixture,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBin}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`, LAT: version },
      });
      if (scenario === 'match') {
        expect(executed.status, executed.stderr).toBe(0);
        expect(readFileSync(join(installed, 'prepared'), 'utf8')).toBe(version);
      } else {
        expect(executed.status, scenario).toBe(1);
        expect(executed.stderr).toContain(scenario === 'missing archive'
          ? archiveName : 'Locked Plan Mode candidate does not match the reviewed archive');
        expect(existsSync(installed), scenario).toBe(false);
      }
    }
  });

  it('REQ-OPS-025: Plan Mode qualification must succeed before publishing', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      env?: Record<string, string>;
      jobs: Record<string, {
        env?: Record<string, string>; permissions?: Record<string, string>; needs?: string[]; if?: string;
        strategy?: { 'fail-fast'?: boolean };
        steps: Array<{ name?: string; run?: string; uses?: string; with?: Record<string, unknown>;
          env?: Record<string, string>; if?: string; 'continue-on-error'?: boolean }>;
      }>;
    };
    const job = workflow.jobs['pi-extensions'];
    const publisher = workflow.jobs['pi-extensions-publish'];
    const qualificationNames = ['Apply bump', 'Record qualification receipt',
      'Qualify candidate in isolated container', 'Retain qualification receipt'];
    const qualificationSteps = job.steps.filter(step => qualificationNames.includes(step.name ?? ''));
    const publicationSteps = publisher.steps.filter(step => ['Push bump branch', 'Open PR'].includes(step.name ?? ''));
    const upload = qualificationSteps.find(step => step.uses?.startsWith('actions/upload-artifact@'))!;
    const download = publisher.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))!;
    const artifactName = (step: typeof upload, index: number) => String(step.with?.name)
      .replace('${{ github.run_attempt }}', '1').replace('${{ strategy.job-index }}', String(index));
    const publicationBinding = '${{ secrets.GITHUB_TOKEN }}';
    expect(job.permissions).toEqual({ contents: 'read' });
    expect(publisher.needs).toContain('pi-extensions');
    expect(publisher.if).toBe("${{ !cancelled() && needs.pi-extensions-discover.result == 'success' }}");
    expect(workflow.env?.GH_TOKEN).toBeUndefined();
    for (const candidate of [job, publisher]) {
      expect(candidate.strategy?.['fail-fast']).toBe(false);
      expect(candidate.env?.GH_TOKEN).toBeUndefined();
      expect(candidate).not.toHaveProperty('continue-on-error');
      expect(candidate.steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials']).toBe(false);
    }
    expect(job.steps.filter(step => Object.hasOwn(step.env ?? {}, 'GH_TOKEN'))).toEqual([]);
    expect(publisher.steps.filter(step => Object.hasOwn(step.env ?? {}, 'GH_TOKEN')).map(step => step.name))
      .toEqual(['Push bump branch', 'Open PR']);
    expect(qualificationSteps.map(step => step.name).sort()).toEqual([...qualificationNames].sort());
    expect(upload.if).toBeUndefined();
    expect(upload.with?.path).toBe('${{ runner.temp }}/pi-extension-receipt/receipt.json');
    const candidateCondition = "steps.ver.outputs.skip != 'true' && steps.branch.outputs.skip != 'true' && steps.plan-review.outputs.deferred != 'true'";
    const goalNoOp = "steps.ver.outputs.skip == 'true' || steps.branch.outputs.skip == 'true'";
    for (const step of qualificationSteps) {
      expect(step).not.toHaveProperty('continue-on-error');
      const condition = step.name === 'Apply bump' ? candidateCondition
        : step.name === 'Qualify candidate in isolated container'
          ? `(${candidateCondition}) || (matrix.package == '@narumitw/pi-goal' && (${goalNoOp}))`
          : undefined;
      expect(step.if).toBe(condition);
      if (step.name === 'Qualify candidate in isolated container') {
        expect(step.env?.LAT).toBe(`\${{ (${goalNoOp}) && steps.ver.outputs.current || steps.ver.outputs.latest }}`);
      }
      if (step.name === 'Record qualification receipt') {
        expect(step.env?.SKIP).toBe(`\${{ ${goalNoOp} || steps.plan-review.outputs.deferred == 'true' }}`);
      }
    }
    for (const step of publicationSteps) {
      expect(step.if).toBe("steps.candidate.outputs.ready == 'true'");
      expect(step.env?.GH_TOKEN).toBe(publicationBinding);
      expect(step).not.toHaveProperty('continue-on-error');
    }
    const selectVersion = job.steps.find(step => step.name?.startsWith('Diff '))!;
    const deduplicate = job.steps.find(step => step.name === 'Skip if a branch for this bump already exists')!;
    const archiveName = 'narumitw-pi-plan-mode-0.62.0.tgz';
    const archive = readFileSync(join(REPO, 'host/__fixtures__', archiveName));
    const goalLockPath = 'preseed/agents/pi/package-lock.json';
    const lockedGoal = JSON.parse(readFileSync(join(REPO, goalLockPath), 'utf8')).packages['node_modules/@narumitw/pi-goal'];
    const goalVersion: string = lockedGoal.version;
    const [major, minor, patch] = goalVersion.split('.');
    const goalCandidate = `${major}.${minor}.${BigInt(patch) + 1n}`;
    const goalWrongVersion = `${major}.${minor}.${BigInt(patch) + 2n}`;
    const goalArchive = `narumitw-pi-goal-${goalVersion}.tgz`;
    const goalInstallPath = 'preseed/agents/pi/node_modules/@narumitw/pi-goal/package.json';
    const uploaded = new Map<string, Buffer>();
    const scenarios = ['policy', 'load', 'plan success', 'none', 'missing', 'mismatch',
      'goal no candidate', 'goal branch exists', 'goal lock mismatch', 'goal policy', 'goal prewarm', 'goal runtime'];
    const legs = scenarios.map((failure, index) => {
      const goalSkip = failure.startsWith('goal ');
      const goalMismatch = failure === 'goal lock mismatch';
      const pkg = goalSkip ? '@narumitw/pi-goal' : failure === 'none' ? 'pi-web-access' : '@narumitw/pi-plan-mode';
      const cwd = mkdtempSync(join(work, 'plan-mode-publication-'));
      for (const dir of ['bin', 'preseed/agents/pi', 'preseed/npm-tools', 'host/__fixtures__', 'host/__tests__', 'scripts/ci', 'src/lib']) {
        mkdirSync(join(cwd, dir), { recursive: true });
      }
      for (const path of ['preseed/agents/pi/package.json', 'preseed/npm-tools/package.json']) {
        writeFileSync(join(cwd, path), JSON.stringify({ dependencies: { [pkg]: goalSkip ? goalVersion : '0.61.0' } }));
      }
      for (const path of ['entrypoint.sh', 'host/__tests__/pi-settings-packages.test.js']) writeFileSync(join(cwd, path), '');
      copyFileSync(join(REPO, 'Dockerfile'), join(cwd, 'Dockerfile'));
      writeFileSync(join(cwd, 'host/__fixtures__', archiveName), archive);
      writeFileSync(join(cwd, 'preseed/agents/pi/package-lock.json'), JSON.stringify({ packages: {
        'node_modules/@narumitw/pi-plan-mode': {
          version: '0.62.0', integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
        },
      } }));
      if (goalSkip) {
        writeFileSync(join(cwd, goalLockPath), JSON.stringify({ packages: {
          [`node_modules/${pkg}`]: { ...lockedGoal, version: goalMismatch ? goalWrongVersion : goalVersion },
        } }));
        copyFileSync(join(REPO, 'host/__fixtures__', goalArchive), join(cwd, 'host/__fixtures__', goalArchive));
        copyFileSync(join(REPO, 'scripts/patch-pi-goal-review-control.mjs'), join(cwd, 'scripts/patch-pi-goal-review-control.mjs'));
      }
      writeFileSync(join(cwd, 'preseed/npm-tools/package-lock.json'), '{}');
      writeFileSync(join(cwd, 'scripts/regenerate-npm-package-lock.mjs'), '');
      writeFileSync(join(cwd, 'scripts/generate-agent-seed.mjs'), '');
      for (const file of ['apply-pi-extension-pin.mjs', 'semver-forward.mjs', 'pi-extension-receipt.mjs', 'qualify-pi-extension.sh']) {
        copyFileSync(join(REPO, 'scripts/ci', file), join(cwd, 'scripts/ci', file));
      }
      const manifests = ['preseed/agents/pi/package.json', 'preseed/npm-tools/package.json'];
      const originals = manifests.map(path => readFileSync(join(cwd, path)));
      const evidence = join(cwd, 'events');
      writeFileSync(evidence, '');
      const shim = (name: string, script: string) => writeFileSync(join(cwd, 'bin', name), `#!/bin/bash\nset -eu\n${script}`, { mode: 0o755 });
      shim('node', `
[ -z "\${GH_TOKEN:-}" ] || { echo 'candidate inherited publication token' >&2; exit 97; }
case "\${1:-}" in
  --test)
    if [ "$PKG" = '@narumitw/pi-goal' ]; then
      [ "$GOAL_CANDIDATE" = "$LAT" ]
      check='goal policy'
    else
      check=policy; [ "$PLAN_MODE_CANDIDATE" = "$LAT" ]
    fi ;;
  scripts/verify-pi-lockstep.mjs)
    if [ "$PKG" = '@narumitw/pi-goal' ]; then
      [ "$2" = --warm-jiti-entrypoints ]
      [ "$5" = 'preseed/agents/pi/node_modules/@narumitw/pi-goal/src/index.ts' ]
      case "$3" in
        preseed/agents/pi/node_modules/.bin/pi) check='goal prewarm' ;;
        preseed/npm-tools/node_modules/.bin/pi) check='goal runtime' ;;
        *) exit 1 ;;
      esac
    else check=load; fi ;;
  scripts/patch-pi-plan-mode-tool-policy.mjs) exit 0 ;;
  *) exec "$REAL_NODE" "$@" ;;
esac
printf '%s\\n' "$check" >> "$EVIDENCE"
[ "$FAILURE" != "$check" ]
`);
      shim('docker', `
[ "$1" = run ]
[ -s "$RUNNER_TEMP/pi-extension-receipt/receipt.json" ]
case " $* " in *" --mount type=bind,src=$GITHUB_WORKSPACE,dst=/source,readonly "*) ;; *) exit 98 ;; esac
case " $* " in *" --cap-drop=ALL "*" --user 1000:1000 "*) ;; *) exit 98 ;; esac
printf '%s\\n' "\${!#}" | grep -Eq '^[[:space:]]*bash scripts/ci/qualify-pi-extension[.]sh[[:space:]]*$'
bash scripts/ci/qualify-pi-extension.sh
`);
      // Model only the install boundary; the real transform runs on these archive bytes.
      shim('npm', goalSkip ? `
[ "$1" = ci ]
[ "$PWD" != "$GITHUB_WORKSPACE" ] || exit 0
[ "$PWD" != "$GITHUB_WORKSPACE/preseed/npm-tools" ] || exit 0
[ "$PWD" = "$GITHUB_WORKSPACE/preseed/agents/pi" ]
exec "$REAL_NODE" --input-type=module <<'NODE'
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
const name = '@narumitw/pi-goal';
const locked = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['node_modules/' + name];
const pinned = JSON.parse(readFileSync('package.json', 'utf8')).dependencies[name];
if (locked?.version !== pinned) throw Error('Goal lock version does not match the manifest');
const archive = '../../../host/__fixtures__/narumitw-pi-goal-' + locked.version + '.tgz';
const integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64');
if (locked.integrity !== integrity) throw Error('Goal archive does not match the lock integrity');
const target = 'node_modules/' + name;
mkdirSync(target, { recursive: true });
execFileSync('tar', ['-xzf', archive, '-C', target, '--strip-components=1']);
NODE
` : 'exit 0');
      shim('git', `case "$1" in
  push) test "$GH_TOKEN" = synthetic; echo push >> "$EVIDENCE" ;;
  ls-remote) [ "$FAILURE" = 'goal branch exists' ] && [ "\${!#}" = 'bump/pi-ext-narumitw-pi-goal-${goalCandidate}' ] ;;
  rev-parse) echo test-base ;;
esac`);
      shim('gh', 'test "$GH_TOKEN" = synthetic; echo pr >> "$EVIDENCE"');
      const output = join(cwd, 'outputs');
      const env = { ...process.env, PATH: `${join(cwd, 'bin')}:${process.env.PATH ?? ''}`,
        REAL_NODE: process.execPath, EVIDENCE: evidence, FAILURE: failure, PKG: pkg, GITHUB_WORKSPACE: cwd,
        CUR: goalSkip ? goalVersion : '0.61.0', LAT: goalSkip ? goalCandidate : '0.62.0', GITHUB_REPOSITORY: 'owner/repo', RUNNER_TEMP: cwd,
        GITHUB_OUTPUT: output, SKIP: String(goalSkip), GH_TOKEN: '',
      };
      const run = (script: string, extra = {}) => spawnSync('bash', ['-e', '-c', script], {
        cwd, encoding: 'utf8', env: { ...env, ...extra },
      });
      if (goalSkip) {
        const candidate = failure === 'goal branch exists' ? env.LAT : '';
        const selection = run(selectVersion.run!, { COOLDOWN_VERSION: candidate });
        expect(selection.status, selection.stderr).toBe(0);
        const outputs = readFileSync(output, 'utf8');
        expect(outputs).toContain(`current=${env.CUR}\n`);
        expect(outputs.includes('skip=true\n')).toBe(!candidate);
        if (candidate) {
          expect(outputs).toContain(`latest=${candidate}\n`);
          const branch = run(deduplicate.run!, { LAT: candidate });
          expect(branch.status, branch.stderr).toBe(0);
          expect(readFileSync(output, 'utf8')).toContain('skip=true\n');
        }
        rmSync(output);
      }
      const receipt = join(cwd, 'pi-extension-receipt/receipt.json');
      let succeeded = true;
      for (const step of qualificationSteps) {
        if (!succeeded) break; // Actual step list, with the verified default success() behavior.
        if (goalSkip && step.name === 'Apply bump') continue;
        if (step === upload) {
          uploaded.set(artifactName(step, index), readFileSync(receipt));
        } else {
          const result = run(step.run!, goalSkip && step.name === 'Qualify candidate in isolated container' ? { LAT: env.CUR } : {});
          const failsGate = step.name === 'Qualify candidate in isolated container'
            && (goalMismatch || ['policy', 'load', 'goal policy', 'goal prewarm', 'goal runtime'].includes(failure));
          if (goalMismatch && failsGate) {
            const muted = result.stdout.match(/^::stop-commands::([a-f0-9-]+)\n([\s\S]*?)\n::\1::$/m);
            expect(muted?.[2]).toContain('Goal lock version does not match the manifest');
          }
          expect(result.status, result.stderr).toBe(failsGate ? 1 : 0);
          succeeded = result.status === 0;
        }
      }
      expect(uploaded.has(artifactName(upload, index))).toBe(succeeded);
      if (goalSkip) {
        expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({ package: pkg, base: 'test-base', skip: true });
        expect(manifests.map(path => readFileSync(join(cwd, path)))).toEqual(originals);
        const installed = join(cwd, goalInstallPath);
        if (goalMismatch) expect(existsSync(installed)).toBe(false);
        else expect(JSON.parse(readFileSync(installed, 'utf8'))).toMatchObject({
          name: pkg, version: goalVersion, pi: { extensions: ['./src/index.ts'] },
        });
      }
      return { cwd, receipt, failure, index, succeeded, run, manifests, originals, output, evidence, goalSkip };
    });

    const matrixResult = legs.every(leg => leg.succeeded) ? 'success' : 'failure';
    expect(matrixResult).toBe('failure');
    // The exact publisher condition above depends on discovery and cancellation,
    // not on the qualification matrix's aggregate success.
    const discoveryResult = 'success';
    const cancelled = false;
    const shouldPublish = publisher.if ? !cancelled && discoveryResult === 'success' : matrixResult === 'success';
    expect(shouldPublish).toBe(true);
    for (const { cwd, receipt, failure, index, run, manifests, originals, output, evidence, goalSkip } of legs) {
      rmSync(receipt, { force: true }); // Model a fresh publisher with no local qualification files.
      const downloaded = shouldPublish && failure !== 'missing' ? uploaded.get(artifactName(download, index)) : undefined;
      if (downloaded) {
        expect(typeof download.with?.path).toBe('string');
        const destination = resolve(cwd, String(download.with?.path).replace('${{ runner.temp }}', cwd));
        expect(destination.startsWith(`${cwd}/`)).toBe(true);
        mkdirSync(destination, { recursive: true });
        writeFileSync(join(destination, 'receipt.json'), downloaded);
      }
      const reconstruct = publisher.steps.find(step => step.name === 'Validate receipt and reconstruct bump');
      manifests.forEach((path, index) => writeFileSync(join(cwd, path), originals[index]));
      if (failure === 'mismatch') writeFileSync(join(cwd, 'preseed/npm-tools/package-lock.json'), '{"unexpected":true}');
      const prepared = run(reconstruct!.run!);
      const ready = failure === 'none' || failure === 'plan success';
      expect(prepared.status, prepared.stderr).toBe(ready || (goalSkip && ['goal no candidate', 'goal branch exists'].includes(failure)) ? 0 : 1);
      const readiness = existsSync(output) ? readFileSync(output, 'utf8') : '';
      expect(readiness.includes('ready=true\n')).toBe(ready);
      if (readiness.includes('ready=true\n')) {
        const branch = readiness.match(/^branch=(.+)$/m)?.[1];
        expect(branch).toBe(failure === 'none'
          ? 'bump/pi-ext-pi-web-access-0.62.0' : 'bump/pi-ext-narumitw-pi-plan-mode-0.62.0');
        for (const step of publicationSteps) {
          const result = run(step.run!, { BRANCH: branch, GH_TOKEN: 'synthetic' });
          expect(result.status, result.stderr).toBe(0);
        }
      }
      const goalChecks = ['goal policy', 'goal prewarm', 'goal runtime'];
      const expectedGoalChecks = failure === 'goal lock mismatch' ? [] : goalChecks.includes(failure)
        ? goalChecks.slice(0, goalChecks.indexOf(failure) + 1) : goalChecks;
      expect(readFileSync(evidence, 'utf8').trim().split('\n').filter(Boolean)).toEqual(goalSkip ? expectedGoalChecks : failure === 'policy'
        ? ['policy'] : failure === 'none' ? ['load', 'push', 'pr']
          : failure === 'plan success' ? ['policy', 'load', 'push', 'pr'] : ['policy', 'load']);
    }
  });

  it('executes the configured workflow step through the updater boundary', () => {
    const workflow = parseYaml(readFileSync(SHADOW_PINS_WORKFLOW, 'utf8')) as {
      jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }>;
    };
    const applyStep = workflow.jobs['code-server'].steps?.find(
      (step) => step.name === 'Apply bump and invalidate the release checksum',
    );
    const fixture = join(work, 'shadow-pin');
    const fakeBin = join(fixture, 'bin');
    mkdirSync(join(fixture, 'scripts/ci'), { recursive: true });
    mkdirSync(fakeBin);
    copyFileSync(CODE_SERVER_PIN_UPDATER, join(fixture, 'scripts/ci/update-code-server-pins.mjs'));
    copyFileSync(join(REPO, 'scripts/ci/semver-forward.mjs'), join(fixture, 'scripts/ci/semver-forward.mjs'));
    writeFileSync(join(fakeBin, 'git'), '#!/bin/sh\n[ "$1" = "diff" ] && exit 1\nexit 0\n');
    chmodSync(join(fakeBin, 'git'), 0o755);
    writeFileSync(join(fixture, 'Dockerfile'), [
      'CODE_SERVER_VERSION="4.1.0"',
      'CODE_SERVER_SHA256="old"',
      'CODE_SERVER_COMMIT="1111111111111111111111111111111111111111"',
      'CODE_SERVER_CODE_VERSION="1.1.0"',
      'CODE_SERVER_VSCODE_COMMIT="2222222222222222222222222222222222222222"',
      'CODE_SERVER_JS_YAML_VERSION="5.4.1"',
      'CODE_SERVER_IDE_TAR_VERSION="7.5.21"',
    ].join('\n'));

    const result = spawnSync('bash', ['-c', applyStep?.run ?? ''], {
      cwd: fixture,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        BRANCH: 'bump/code-server-4.130.0',
        CUR: '4.1.0',
        LAT: '4.130.0',
        GH_TOKEN: 'test-token',
        GITHUB_REPOSITORY: 'example/codeflare',
        CODE_SERVER_VERSION: '4.130.0',
        CODE_SERVER_COMMIT: '3333333333333333333333333333333333333333',
        CODE_SERVER_CODE_VERSION: '1.130.0',
        CODE_SERVER_VSCODE_COMMIT: '4444444444444444444444444444444444444444',
        CODE_SERVER_JS_YAML_VERSION: '5.4.3',
        CODE_SERVER_IDE_TAR_VERSION: '7.5.22',
      },
    });

    expect(result.status).toBe(0);
    expect(readFileSync(join(fixture, 'Dockerfile'), 'utf8')).toContain('CODE_SERVER_VERSION="4.130.0"');
    expect(readFileSync(join(fixture, 'Dockerfile'), 'utf8')).toContain('CODE_SERVER_SHA256="NEEDS_UPDATE_SEE_PR_BODY"');
  });

  it('executes the updater through its CLI boundary', () => {
    const dockerfile = join(work, 'Dockerfile');
    writeFileSync(dockerfile, [
      'CODE_SERVER_VERSION="4.1.0"',
      'CODE_SERVER_SHA256="old"',
      'CODE_SERVER_COMMIT="1111111111111111111111111111111111111111"',
      'CODE_SERVER_CODE_VERSION="1.1.0"',
      'CODE_SERVER_VSCODE_COMMIT="2222222222222222222222222222222222222222"',
      'CODE_SERVER_JS_YAML_VERSION="5.4.1"',
      'CODE_SERVER_IDE_TAR_VERSION="7.5.21"',
    ].join('\n'));

    const result = spawnSync(process.execPath, [CODE_SERVER_PIN_UPDATER, dockerfile], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CODE_SERVER_VERSION: '4.130.0',
        CODE_SERVER_COMMIT: '3333333333333333333333333333333333333333',
        CODE_SERVER_CODE_VERSION: '1.130.0',
        CODE_SERVER_VSCODE_COMMIT: '4444444444444444444444444444444444444444',
        CODE_SERVER_JS_YAML_VERSION: '5.4.3',
        CODE_SERVER_IDE_TAR_VERSION: '7.5.22',
      },
    });

    expect(result.status).toBe(0);
    expect(readFileSync(dockerfile, 'utf8')).toContain('CODE_SERVER_SHA256="NEEDS_UPDATE_SEE_PR_BODY"');
    expect(readFileSync(dockerfile, 'utf8')).toContain('CODE_SERVER_CODE_VERSION="1.130.0"');
  });

  it('updates every coupled runtime pin and invalidates the checksum atomically', () => {
    const source = [
      'CODE_SERVER_VERSION="4.1.0"',
      'CODE_SERVER_SHA256="old"',
      'CODE_SERVER_COMMIT="1111111111111111111111111111111111111111"',
      'CODE_SERVER_CODE_VERSION="1.1.0"',
      'CODE_SERVER_VSCODE_COMMIT="2222222222222222222222222222222222222222"',
      'CODE_SERVER_JS_YAML_VERSION="5.4.1"',
      'CODE_SERVER_IDE_TAR_VERSION="7.5.21"',
    ].join('\n');

    expect(updateCodeServerPins(source, {
      codeServerVersion: '4.130.0',
      codeServerCommit: '3333333333333333333333333333333333333333',
      codeVersion: '1.130.0',
      vscodeCommit: '4444444444444444444444444444444444444444',
      jsYamlVersion: '5.4.3',
      ideTarVersion: '7.5.22',
    })).toBe([
      'CODE_SERVER_VERSION="4.130.0"',
      'CODE_SERVER_SHA256="NEEDS_UPDATE_SEE_PR_BODY"',
      'CODE_SERVER_COMMIT="3333333333333333333333333333333333333333"',
      'CODE_SERVER_CODE_VERSION="1.130.0"',
      'CODE_SERVER_VSCODE_COMMIT="4444444444444444444444444444444444444444"',
      'CODE_SERVER_JS_YAML_VERSION="5.4.3"',
      'CODE_SERVER_IDE_TAR_VERSION="7.5.22"',
    ].join('\n'));
  });

  it('fails closed for malformed metadata or an incomplete Dockerfile contract', () => {
    const pins = {
      codeServerVersion: '4.130.0',
      codeServerCommit: '3'.repeat(40),
      codeVersion: '1.130.0',
      vscodeCommit: '4'.repeat(40),
      jsYamlVersion: '5.4.3',
      ideTarVersion: '7.5.22',
    };
    expect(() => updateCodeServerPins('CODE_SERVER_VERSION="4.1.0"', pins)).toThrow(/exactly one Dockerfile match/);
    expect(() => updateCodeServerPins([
      'CODE_SERVER_VERSION="4.1.0"',
      'CODE_SERVER_SHA256="old"',
      'CODE_SERVER_COMMIT="1"',
      'CODE_SERVER_CODE_VERSION="1.1.0"',
      'CODE_SERVER_VSCODE_COMMIT="2"',
    ].join('\n'), { ...pins, codeVersion: 'release prose' })).toThrow(/valid release versions/);
  });
});


function flattenPatterns(values: unknown[]): string[] {
  const patterns: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') patterns.push(value);
    else if (Array.isArray(value)) value.forEach(visit);
  };
  values.forEach(visit);
  return patterns;
}

function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    if (pattern.endsWith('/**')) return path === pattern.slice(0, -3) || path.startsWith(pattern.slice(0, -2));
    return matchesGlob(path, pattern);
  });
}

describe('REQ-OPS-023 AC3: cross-suite completeness gate', () => {
  it('passes when every backend test file in the tree appears in some report', () => {
    const files = ['src/a.test.ts', 'src/nested/b.test.ts'];
    const cwd = tree(files);
    report('backend-shard-1', 'backend-shard-1.json', [files[0]]);
    report('backend-shard-2', 'backend-shard-2.json', [files[1]]);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);

    const r = runCompleteness({ backend: 'success' }, cwd);
    expect(r.status).toBe(0);
  });

  it('ignores matrix coverage sidecars while reconciling test reports', () => {
    const files = ['src/a.test.ts'];
    const cwd = tree(files);
    report('backend-shard-1', 'backend-shard-1.json', files);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);
    const coverageDir = join(work, 'artifacts', 'backend-shard-1', 'backend-shard-1-coverage');
    mkdirSync(coverageDir);
    writeFileSync(join(coverageDir, 'coverage-final.json'), JSON.stringify({ not: 'a test report' }));

    const r = runCompleteness({ backend: 'success' }, cwd);
    expect(r.status, r.stderr).toBe(0);
  });

  it('fails when a file present in the tree ran in no shard', () => {
    const files = ['src/a.test.ts', 'src/nested/b.test.ts'];
    const cwd = tree(files);
    report('backend-shard-1', 'backend-shard-1.json', [files[0]]);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);

    const r = runCompleteness({ backend: 'success' }, cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('src/nested/b.test.ts');
  });

  it('fails when a report names a file that is not in the tree', () => {
    const cwd = tree(['src/a.test.ts']);
    report('backend-shard-1', 'backend-shard-1.json', ['src/a.test.ts', 'src/ghost.test.ts']);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);

    const r = runCompleteness({ backend: 'success' }, cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('src/ghost.test.ts');
  });

  it('fails on a corrupt report rather than skipping it', () => {
    const cwd = tree(['src/a.test.ts']);
    const dir = join(work, 'artifacts', 'backend-shard-1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'backend-shard-1.json'), '{ not json');

    expect(runCompleteness({ backend: 'success' }, cwd).status).toBe(1);
  });

  it('reconciles the single artifact layout emitted directly under the download root', () => {
    const cwd = tree([]);
    const file = 'openvscode/agent-sidebar/test/only.test.ts';
    touch(cwd, file);
    report('browser-ide', 'browser-ide.json', [file]);
    copyFileSync(
      join(work, 'artifacts', 'browser-ide', 'browser-ide.json'),
      join(work, 'artifacts', 'browser-ide.json'),
    );
    rmSync(join(work, 'artifacts', 'browser-ide'), { recursive: true });

    const r = runCompleteness({ 'browser-ide': 'success' }, cwd);
    expect(r.status, r.stderr).toBe(0);
  });

  it('fails when a lane reported success but uploaded no reports', () => {
    const cwd = tree(['src/a.test.ts']);
    expect(runCompleteness({ backend: 'success' }, cwd, 'missing').status).toBe(1);
  });

  it('fails when a suite has no lane result at all, rather than reading it as skipped', () => {
    // Adding a suite to suites.mjs without adding its lane to the LANES argument
    // in test.yml used to disarm the reconciler for that suite: the lookup
    // yields undefined, and undefined !== 'success' takes the "nothing to
    // reconcile" branch. Pass the raw JSON directly, bypassing the defaults
    // above, so the omission is real.
    const cwd = tree(['src/a.test.ts']);
    const r = spawnSync(process.execPath, [COMPLETENESS, join(work, 'missing'), '{"backend":"skipped"}'], {
      cwd,
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('frontend');
  });

  it('passes when a lane was skipped by the path filter', () => {
    const cwd = tree(['src/a.test.ts']);
    expect(runCompleteness({ backend: 'skipped' }, cwd, 'missing').status).toBe(0);
  });

  it('fails when two shards both claim the same file', () => {
    const files = ['src/a.test.ts', 'src/nested/b.test.ts'];
    const cwd = tree(files);
    report('backend-shard-1', 'backend-shard-1.json', files);
    // Shard 2 disagreed about the split and re-ran one of shard 1's files.
    report('backend-shard-2', 'backend-shard-2.json', [files[1]]);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);

    const r = runCompleteness({ backend: 'success' }, cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('more than one report');
    expect(r.stderr).toContain('src/nested/b.test.ts');
  });

  it('reconciles each suite against its own tree, not just the backend', () => {
    const cwd = tree(['src/a.test.ts']);
    touch(cwd, 'web-ui/src/__tests__/one.test.tsx');
    touch(cwd, 'web-ui/src/__tests__/two.test.tsx');
    report('backend-shard-1', 'backend-shard-1.json', ['src/a.test.ts']);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);
    // Only one of the two frontend files is reported.
    report('frontend-shard-1', 'frontend-shard-1.json', ['web-ui/src/__tests__/one.test.tsx']);

    const r = runCompleteness({ backend: 'success', frontend: 'success' }, cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('web-ui/src/__tests__/two.test.tsx');
  });

  it('does not let one suite pass vacuously when another has no reports', () => {
    const cwd = tree(['src/a.test.ts']);
    report('backend-shard-1', 'backend-shard-1.json', ['src/a.test.ts']);
    report('backend-node', 'backend-node.json', NODE_SUITE_FILES);

    // Backend fully reconciles, but the frontend lane claims success with nothing.
    const r = runCompleteness({ backend: 'success', frontend: 'success' }, cwd);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('frontend');
  });
});

function runReportGate(status: number, reportBody: unknown, log: string, tolerate = 'true') {
  const rp = join(work, 'report.json');
  const lp = join(work, 'run.log');
  writeFileSync(rp, typeof reportBody === 'string' ? reportBody : JSON.stringify(reportBody));
  writeFileSync(lp, log);
  return spawnSync(process.execPath, [REPORT_GATE, String(status), rp, lp, tolerate], {
    encoding: 'utf8',
  });
}

const TEARDOWN_CRASH = 'stack\n[vitest-pool]: Worker cloudflare-pool emitted error.\nmore';

const passing = (files = 2) => ({
  numTotalTests: files,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  // The gate asserts these are integers rather than defaulting them to 0, so a
  // reporter that stops emitting them cannot silently retire the skipped-test
  // check. That makes them part of the fixture contract, not optional decoration.
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: Array.from({ length: files }, (_, i) => ({
    name: `/checkout/src/${i}.test.ts`,
    status: 'passed',
    assertionResults: [{ status: 'passed' }],
  })),
});

describe('REQ-OPS-023 AC1: vitest report gate', () => {
  it('accepts a clean run', () => {
    expect(runReportGate(0, passing(), '').status).toBe(0);
  });

  it('rejects a report with failed tests even on a zero exit', () => {
    const r = passing();
    r.numFailedTests = 1;
    expect(runReportGate(0, r, '').status).toBe(1);
  });

  it.each([0, 1])('rejects non-passing assertion outcomes despite zero summary failures (exit %i)', (exit) => {
    for (const status of ['failed', 'pending', 'skipped', 'todo', 'disabled', 'unknown', undefined]) {
      const report = {
        ...passing(1),
        testResults: [{
          name: '/checkout/src/contradictory.test.ts',
          status: 'passed',
          assertionResults: [status === undefined ? {} : { status }],
        }],
      };
      expect(runReportGate(exit, report, TEARDOWN_CRASH).status).toBe(1);
    }
  });

  it.each([0, 1])('rejects a failed file despite passing assertions and zero summary failures (exit %i)', (exit) => {
    const report = passing();
    report.testResults[0].status = 'failed';
    expect(runReportGate(exit, report, TEARDOWN_CRASH).status).toBe(1);
  });

  it.each([0, 1])('rejects a missing file outcome despite passing assertions (exit %i)', (exit) => {
    const { status: _omitted, ...file } = passing(1).testResults[0];
    expect(runReportGate(exit, { ...passing(1), testResults: [file] }, TEARDOWN_CRASH).status).toBe(1);
  });

  it.each([0, 1])('rejects negative failure and pending counters (exit %i)', (exit) => {
    for (const counter of ['numFailedTests', 'numFailedTestSuites', 'numPendingTests', 'numTodoTests']) {
      expect(runReportGate(exit, { ...passing(), [counter]: -1 }, TEARDOWN_CRASH).status).toBe(1);
    }
  });

  it('rejects a run that collected zero tests', () => {
    expect(
      runReportGate(0, { ...passing(0), numTotalTests: 0 }, '')
        .status,
    ).toBe(1);
  });

  it('rejects a file that collected zero assertions (collection crash)', () => {
    const r = passing();
    r.testResults.push({ name: '/checkout/src/dead.test.ts', status: 'passed', assertionResults: [] });
    const out = runReportGate(0, r, '');
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('src/dead.test.ts');
  });

  it('rejects an unparseable report', () => {
    expect(runReportGate(0, '{ not json', '').status).toBe(1);
  });

  it('rejects a report with no testResults array at all', () => {
    // A summary with no per-file evidence used to satisfy the gate: the
    // zero-assertion check iterated an empty array and found nothing wrong. The
    // gate's whole premise is that the exit code is untrustworthy and the report
    // is the evidence, so a report carrying no evidence cannot pass.
    const { testResults: _omitted, ...noDetail } = passing();
    expect(runReportGate(0, noDetail, '').status).toBe(1);
  });

  it('rejects a summary count that disagrees with the per-file detail', () => {
    const r = passing();
    r.numTotalTests = 99;
    const out = runReportGate(0, r, '');
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('99');
  });

  it('rejects a report missing the skipped/todo counters', () => {
    // With `?? 0` these defaulted silently, so a reporter that renamed them
    // turned the skip gate into `0 > 0` — permanently false, with nothing to
    // notice that the .skip backstop had gone.
    const { numPendingTests: _p, ...noPending } = passing();
    expect(runReportGate(0, noPending, '').status).toBe(1);
  });

  it('rejects skipped and todo tests', () => {
    expect(runReportGate(0, { ...passing(), numPendingTests: 1 }, '').status).toBe(1);
    expect(runReportGate(0, { ...passing(), numTodoTests: 1 }, '').status).toBe(1);
  });

  it('rejects a negative collected-test count', () => {
    expect(runReportGate(0, { ...passing(0), numTotalTests: -1 }, '').status).toBe(1);
  });
});

// Split out from the report-gate block: crash tolerance is a distinct
// contract - a carve-out with its own opt-in and its own fingerprint - not a
// case of "is this report clean". REQ-OPS-023 AC2 covers it.
describe('REQ-OPS-023 AC2: teardown-crash tolerance', () => {
  it('accepts a non-zero exit carrying the known workerd teardown fingerprint', () => {
    expect(runReportGate(1, passing(), TEARDOWN_CRASH).status).toBe(0);
  });

  it('rejects that same crash for a suite that did not opt into tolerance', () => {
    expect(runReportGate(1, passing(), TEARDOWN_CRASH, 'false').status).toBe(1);
  });

  it('rejects a non-zero exit without that fingerprint', () => {
    expect(runReportGate(1, passing(), 'some other crash').status).toBe(1);
  });
});
