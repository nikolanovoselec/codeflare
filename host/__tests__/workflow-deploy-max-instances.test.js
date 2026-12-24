import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parse } from '../__fixtures__/workflow-yaml.mjs';

const workflow = parse(readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8'));
const allocation = workflow.jobs.deploy.steps.find(step => step.name === 'Apply container resource tier');
const original = 'name = "fixture"\n[[containers]]\nclass_name = "container"\nmax_instances = 3\ninstance_type = "basic"\n';

function applyAllocation(tier, override, source = original, environment = '') {
  const directory = mkdtempSync(join(tmpdir(), 'codeflare-allocation-'));
  const config = join(directory, 'wrangler.toml');
  try {
    writeFileSync(config, source);
    const result = spawnSync('bash', ['-e', '-c', allocation.run], {
      cwd: directory, encoding: 'utf8',
      env: { PATH: process.env.PATH, TIER: tier, MAX_INSTANCES_OVERRIDE: override, ENVIRONMENT_NAME: environment },
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr, config: readFileSync(config, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

it('REQ-STOR-268 AC1: publishes the selected resource profile to the Worker', () => {
  const source = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  for (const [tier, cpu] of [['low', 'instance_type = "basic"'], ['default', 'vcpu = 1'], ['saas', 'vcpu = 1'], ['high', 'vcpu = 2']]) {
    const result = applyAllocation(tier, '', source);
    assert.equal(result.status, 0, result.output);
    const vars = result.config.split('[vars]\n')[1].split('\n[')[0];
    assert.ok(vars.split('\n').includes(`RESSOURCE_TIER = "${tier}"`), tier);
    assert.ok(result.config.split('\n').includes(cpu), tier);
  }
});

describe('REQ-OPS-012: Per-environment container concurrency limit', () => {
  it('keeps the default cap and applies a valid override across resource profiles', () => {
    for (const [tier, profile] of [['low', 'instance_type = "basic"'], ['default', 'memory_mib = 3072'],
      ['saas', 'memory_mib = 3072'], ['high', 'memory_mib = 6144']]) {
      for (const [input, expected] of [['', 10], ['24', 24]]) {
        const result = applyAllocation(tier, input);
        assert.equal(result.status, 0, result.output);
        assert.match(result.config, new RegExp(`^max_instances = ${expected}$`, 'm'));
        assert.ok(result.config.includes(profile));
      }
    }
  });

  it('REQ-OPS-012 AC3: rejects invalid whole values without changing the config', () => {
    for (const value of ['0', '-1', '1.5', ' 4', '4 ', '04', '+4', '4\n5', '4\n', 'bad\n4']) {
      const result = applyAllocation('default', value);
      assert.equal(result.status, 1, JSON.stringify(value));
      assert.match(result.output, /MAX_INSTANCES must be a positive integer/);
      assert.equal(result.config, original);
    }
  });
});

it('REQ-OPS-007 AC6: only Enterprise Integration places containers near its European storage', () => {
  const source = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  for (const environment of ['enterprise integration', 'integration', 'enterprise', 'production']) {
    const result = applyAllocation('high', '5', source, environment);
    assert.equal(result.status, 0, result.output);
    const container = result.config.split('[[containers]]')[1].split('[[', 1)[0];
    if (environment === 'enterprise integration') {
      assert.match(container, /^\[containers\.constraints\]\nregions = \["EEUR", "WEUR"\]$/m);
    } else assert.doesNotMatch(container, /regions|constraints/);
    assert.match(container, /^max_instances = 5$/m);
    assert.match(container, /^\[containers\.instance_type\]\nvcpu = 2$/m);
  }
});
