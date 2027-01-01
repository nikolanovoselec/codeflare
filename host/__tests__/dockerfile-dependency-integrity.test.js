import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { parse as parseYaml } from '../__fixtures__/workflow-yaml.mjs';

import { MANAGED_RUNTIME_LOCK_PATHS } from '../../scripts/agent-seed-core.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (path) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
const rootPackage = readJson('package.json');
const rootLock = readJson('package-lock.json');
const landingLock = readJson('landing/package-lock.json');
const sidebarLock = readJson('openvscode/agent-sidebar/package-lock.json');
const npmToolsPackage = readJson('preseed/npm-tools/package.json');
const npmToolsLock = readJson('preseed/npm-tools/package-lock.json');
const oxlintPackage = readJson('image/oxlint/package.json');
const oxlintLock = readJson('image/oxlint/package-lock.json');
const piPackage = readJson('preseed/agents/pi/package.json');
const piLock = readJson('preseed/agents/pi/package-lock.json');
const browserRunPackage = readJson('preseed/agents/claude/browser-run-mcp/package.json');
const browserRunLock = readJson('preseed/agents/claude/browser-run-mcp/package-lock.json');
const wranglerPackage = readJson('.github/npm-tools/wrangler/package.json');
const wranglerLock = readJson('.github/npm-tools/wrangler/package-lock.json');
const dependabot = parseYaml(readFileSync(join(repoRoot, '.github/dependabot.yml'), 'utf8'));
const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8');
const herdrProvenance = readJson('image/herdr/provenance.json');
const shadowPins = parseYaml(readFileSync(join(repoRoot, '.github/workflows/bump-shadow-pins.yml'), 'utf8'));
const containerImageWorkflow = parseYaml(readFileSync(join(repoRoot, '.github/workflows/container-image.yml'), 'utf8'));

const versionParts = (version) => version.split('.').map(Number);
const atLeast = (actual, minimum) => {
  const left = versionParts(actual);
  const right = versionParts(minimum);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
};

function versionsOf(lockfile, dependency) {
  return Object.entries(lockfile.packages)
    .filter(([path]) => path.endsWith(`/node_modules/${dependency}`) || path === `node_modules/${dependency}`)
    .map(([, metadata]) => metadata.version)
    .filter(Boolean);
}

function versionsWithPrefix(lockfile, dependencyPrefix) {
  return Object.entries(lockfile.packages)
    .filter(([path]) => path.slice(path.lastIndexOf('node_modules/') + 13).startsWith(dependencyPrefix))
    .map(([, metadata]) => metadata.version)
    .filter(Boolean);
}

function assertCompleteIntegrityTree(lockfile) {
  for (const [path, metadata] of Object.entries(lockfile.packages)) {
    if (!path || metadata.link) continue;
    assert.ok(metadata.integrity, `${path} must have committed registry integrity`);
  }
}

describe('REQ-OPS-033: build dependencies have committed integrity', () => {
  it('privileged npm tool manifest has a complete committed integrity tree', () => {
    const expectedTools = [
      '@anthropic-ai/claude-code',
      '@earendil-works/pi-coding-agent',
      '@github/copilot',
      '@openai/codex',
      'bun',
      'chrome-devtools-mcp',
      'context-mode',
      'opencode-ai',
    ];

    for (const tool of expectedTools) {
      assert.match(npmToolsPackage.dependencies[tool], /^\d+\.\d+\.\d+$/, `${tool} must have an exact image pin`);
    }
    assert.deepEqual(npmToolsLock.packages[''].dependencies, npmToolsPackage.dependencies);
    for (const name of shadowPins.jobs.bun.strategy.matrix.package) {
      assert.ok(Object.hasOwn(npmToolsPackage.dependencies, name), `${name} has no shared shadow pin to update`);
    }
    assertCompleteIntegrityTree(npmToolsLock);
  });

  it('keeps optional check payloads out of the production npm-tools lock', () => {
    // Pi itself needs YAML and TypeBox; those transitive packages are not standalone checks.
    for (const name of ['yaml', 'typebox', 'esbuild', 'vite', 'vitest', 'oxlint', '@biomejs/biome', 'prettier']) {
      assert.equal(npmToolsPackage.dependencies[name], undefined, `${name} must not be a shared runtime dependency`);
    }
    const payloads = Object.keys(npmToolsLock.packages).filter(path =>
      /^node_modules\/(?:esbuild|vite|vitest|oxlint|prettier|@(?:esbuild|vitest|oxlint|biomejs)\/[^/]+)$/.test(path));
    assert.deepEqual(payloads, [], 'the shared lock must not reinstall optional tools or native bindings');
  });

  it('retains the integrity-pinned esbuild compiler and separate backend, UI and lint check metadata', () => {
    const uiLock = readJson('web-ui/package-lock.json');
    for (const [lock, names] of [
      [sidebarLock, ['esbuild']],
      [rootLock, ['esbuild', 'vitest', 'vite', 'typebox']],
      [uiLock, ['vitest', 'vite']],
      [oxlintLock, ['oxlint', '@biomejs/biome', 'prettier', 'yaml']],
    ]) {
      for (const name of names) {
        const entry = lock.packages[`node_modules/${name}`];
        assert.match(entry.version, /^\d+\.\d+\.\d+$/, name);
        assert.match(entry.integrity, /^sha512-/, name);
      }
    }
    // Dependabot updates each compiler against its own manifest, not the shared shadow-pin job.
    assert.equal(sidebarLock.packages['node_modules/esbuild'].version, readJson('openvscode/agent-sidebar/package.json').devDependencies.esbuild);
    assert.equal(rootLock.packages['node_modules/esbuild'].version, rootPackage.devDependencies.esbuild);
    assert.deepEqual(Object.keys(oxlintPackage.dependencies).sort(), ['@biomejs/biome', 'oxlint', 'prettier', 'yaml']);
  });

  it('locks every Claude platform package at the exact CLI release', () => {
    const version = npmToolsPackage.dependencies['@anthropic-ai/claude-code'];
    const platforms = [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-arm64-musl',
      'linux-x64',
      'linux-x64-musl',
      'win32-arm64',
      'win32-x64',
    ];
    for (const platform of platforms) {
      const name = `@anthropic-ai/claude-code-${platform}`;
      const metadata = npmToolsLock.packages[`node_modules/${name}`];
      assert.equal(metadata.version, version, `${name} must match the exact Claude CLI release`);
      assert.equal(
        metadata.resolved,
        `https://registry.npmjs.org/${name}/-/claude-code-${platform}-${version}.tgz`,
      );
      assert.match(metadata.integrity, /^sha512-/);
    }
  });

  it('Codex platform license exceptions match exact Apache-2.0 lock metadata', () => {
    const platforms = [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-arm64',
      'win32-x64',
    ];
    for (const platform of platforms) {
      const metadata = npmToolsLock.packages[`node_modules/@openai/codex-${platform}`];
      assert.equal(metadata.version, `${npmToolsPackage.dependencies['@openai/codex']}-${platform}`);
      assert.equal(metadata.license, 'Apache-2.0');
      assert.match(metadata.integrity, /^sha512-/);
    }
  });

  it('image-owned Oxlint has an exact pin and complete committed integrity tree', () => {
    assert.equal(oxlintPackage.dependencies.oxlint, '1.99.0');
    assert.deepEqual(oxlintLock.packages[''].dependencies, oxlintPackage.dependencies);
    assertCompleteIntegrityTree(oxlintLock);
  });

  it('image-owned Oxlint stays outside managed and shared runtime manifests', () => {
    assert.equal(npmToolsPackage.dependencies.oxlint, undefined);
    assert.equal(piPackage.dependencies.oxlint, undefined);
    assert.equal(MANAGED_RUNTIME_LOCK_PATHS.includes('image/oxlint/package-lock.json'), false);
  });

  it('keeps current Herdr pins coherent and wires release and packaged-runtime jobs', () => {
    assert.equal(herdrProvenance.version, dockerfile.match(/HERDR_VERSION="([^"]+)"/)?.[1]);
    assert.equal(herdrProvenance.commit, dockerfile.match(/HERDR_COMMIT="([0-9a-f]{40})"/)?.[1]);
    assert.equal(herdrProvenance.sha256, dockerfile.match(/HERDR_SHA256="([0-9a-f]{64})"/)?.[1]);

    const herdrJob = shadowPins.jobs.herdr;
    assert.ok(herdrJob);
    assert.equal(herdrJob.permissions.contents, 'write');
    assert.equal(herdrJob.permissions['pull-requests'], 'write');
    const herdrStepNames = new Set(herdrJob.steps.map((step) => step.name).filter(Boolean));
    for (const expected of [
      'Compare Herdr pin against latest release',
      'Skip existing Herdr bump branch',
      'Update all Herdr pins',
      'Open Herdr bump PR',
    ]) {
      assert.ok(herdrStepNames.has(expected), `missing Herdr workflow step: ${expected}`);
    }

    const packagedHerdrStep = containerImageWorkflow.jobs.image.steps.find(
      (step) => step.name === 'Verify packaged Herdr runtime',
    );
    assert.ok(packagedHerdrStep);
    assert.equal(packagedHerdrStep.if, "steps.reuse.outputs.reused != 'true'");
  });

  it('image-owned Oxlint has dedicated weekly dependency automation', () => {
    const update = dependabot.updates.find((entry) => entry.directory === '/image/oxlint');
    assert.equal(update?.['package-ecosystem'], 'npm');
    assert.equal(update?.['target-branch'], 'develop');
    assert.equal(update?.schedule?.interval, 'weekly');
    assert.equal(update?.cooldown?.['default-days'], 7);
    assert.equal(update?.cooldown?.['semver-major-days'], 30);
  });

  it('dedicated Pi, Browser Run MCP, and Wrangler locks match their manifests', () => {
    assert.equal(
      piPackage.overrides['@earendil-works/pi-coding-agent'],
      npmToolsPackage.dependencies['@earendil-works/pi-coding-agent'],
    );
    assert.deepEqual(browserRunLock.packages[''].dependencies, browserRunPackage.dependencies);
    const browserServer = browserRunPackage.overrides['@hono/node-server'];
    assert.match(browserServer, /^2\.\d+\.\d+$/);
    assert.ok(atLeast(browserServer, '2.1.13'));
    assert.deepEqual(new Set(versionsOf(browserRunLock, '@hono/node-server')), new Set([browserServer]));
    assert.deepEqual(wranglerLock.packages[''].dependencies, wranglerPackage.dependencies);
    assertCompleteIntegrityTree(piLock);
    assertCompleteIntegrityTree(browserRunLock);
    assertCompleteIntegrityTree(wranglerLock);
  });

  it('REQ-SEC-024 dependency constraint: edgepush is exact-pinned with committed integrity', () => {
    assert.equal(rootPackage.dependencies.edgepush, '0.1.1');
    assert.equal(rootLock.packages[''].dependencies.edgepush, '0.1.1');
    assert.equal(rootLock.packages['node_modules/edgepush'].version, '0.1.1');
    assert.match(rootLock.packages['node_modules/edgepush'].integrity, /^sha512-/);
  });

  it('REQ-OPS-054: excludes the reviewed DOMPurify advisory ranges', () => {
    // Intentional generated-artifact security-floor contract, not a latest-release pin.
    const dompurify = versionsOf(readJson('host/package-lock.json'), 'dompurify');
    assert.ok(dompurify.length > 0);
    assert.ok(dompurify.every(version => /^\d+\.\d+\.\d+$/.test(version) && atLeast(version, '3.5.0')),
      'GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j require DOMPurify 3.5.0 or later');
  });

  it('REQ-OPS-054: excludes the six devalue serialization advisory ranges', () => {
    const devalue = versionsOf(landingLock, 'devalue');
    assert.ok(devalue.length > 0);
    assert.ok(devalue.every(version => atLeast(version, '5.9.3')),
      'the six reviewed devalue serialization advisories are fixed from 5.9.3');
  });

  it('REQ-OPS-054: keeps domutils and es-toolkit above their security floors', () => {
    for (const [name, lock, dependency, minimum] of [
      ['Landing', landingLock, 'domutils', '4.1.0'],
      ['Pi preseed', piLock, 'domutils', '4.1.0'],
      ['Host', readJson('host/package-lock.json'), 'es-toolkit', '1.53.1'],
    ]) {
      for (const version of versionsOf(lock, dependency)) {
        assert.ok(atLeast(version, minimum), `${name} resolves ${dependency} ${version} below ${minimum}`);
      }
    }
  });

  it('REQ-OPS-054: keeps every Landing and Pi css-what resolution above the advisory floor', () => {
    for (const [name, manifest, lockfile] of [
      ['Landing', readJson('landing/package.json'), landingLock],
      ['Pi preseed', piPackage, piLock],
    ]) {
      const pin = manifest.overrides?.['css-what'];
      assert.ok(/^\d+\.\d+\.\d+$/.test(pin) && atLeast(pin, '8.1.0'),
        `${name} must pin css-what to a patched version: ${pin}`);
      const versions = versionsOf(lockfile, 'css-what');
      assert.ok(versions.length > 0, `${name} must retain its CSS selector parser`);
      assert.ok(versions.every(version => version === pin),
        `${name} must resolve css-what ${pin} in every path: ${versions.join(', ')}`);
    }
  });

  it('REQ-OPS-054: excludes the indexed source-map section-offset advisory range', () => {
    // Intentional committed-artifact security-floor contract, including dev dependencies.
    assert.ok(versionsOf(rootLock, 'source-map-js').length > 0);
    for (const lockfile of [rootLock, readJson('host/package-lock.json')]) {
      const versions = versionsOf(lockfile, 'source-map-js');
      assert.ok(versions.every(version => atLeast(version, '1.2.2')),
        'GHSA-68fv-2mgg-jv7q requires bounded indexed source-map section offsets');
    }
  });

  it('pins patched versions across every affected committed runtime tree', () => {
    const floors = {
      'brace-expansion': '5.0.9',
      protobufjs: '7.6.5',
      undici: '8.10.2',
      ws: '8.21.0',
      '@hono/node-server': '2.0.5',
    };

    for (const [dependency, minimum] of Object.entries(floors)) {
      for (const lockfile of [npmToolsLock, piLock]) {
        const versions = versionsOf(lockfile, dependency);
        // context-mode v2 bundles its server dependencies, removing this package
        // from the shared-tools tree. Retain its override against reintroduction.
        const removedSharedServer = dependency === '@hono/node-server' && lockfile === npmToolsLock;
        assert.ok(versions.length > 0 || removedSharedServer, `${dependency} must be represented in the lock`);
        if (removedSharedServer) {
          assert.ok(atLeast(npmToolsPackage.overrides[dependency], minimum),
            `${dependency} override must retain the patched floor`);
        }
        assert.ok(
          versions.every((version) => atLeast(version, minimum)),
          `${dependency} versions ${versions.join(', ')} must all be >= ${minimum}`,
        );
      }
    }

    for (const [lockfile, manifest] of [[npmToolsLock, npmToolsPackage], [piLock, piPackage],
      [browserRunLock, browserRunPackage]]) {
      const versions = versionsOf(lockfile, 'ip-address');
      assert.ok(versions.length > 0 || lockfile === npmToolsLock,
        'ip-address must be represented unless removed from shared tools with context-mode v2');
      assert.ok(
        versions.every((version) => version.startsWith('10.') && atLeast(version, '10.5.1')),
        `ip-address versions ${versions.join(', ')} must all be patched for NAT64 local-use classification`,
      );
      assert.equal(manifest.overrides['ip-address'], '10.7.8',
        'the reviewed runtime version pin must survive lock regeneration');
      assert.ok(versions.every(version => version === manifest.overrides['ip-address']),
        'committed runtime packages must agree with the regeneration override');
    }

    const workflowTransport = versionsOf(wranglerLock, 'undici');
    assert.ok(workflowTransport.length > 0);
    assert.ok(workflowTransport.every(version => version.startsWith('7.') && atLeast(version, '7.29.1')));
    assert.ok(atLeast(wranglerPackage.overrides.undici, '7.29.1'));

    const legacy = rootPackage.overrides['undici@<8'];
    const modern = rootPackage.overrides['undici@8'];
    assert.equal(rootPackage.overrides.undici, undefined, 'a global override can downgrade Wrangler');
    assert.match(legacy, /^7\.\d+\.\d+$/);
    assert.match(modern, /^8\.\d+\.\d+$/);
    assert.ok(atLeast(legacy, '7.29.1') && atLeast(modern, '8.13.1'));
    assert.deepEqual(new Set(versionsOf(rootLock, 'undici')), new Set([legacy, modern]));
    // Check actual nearest resolutions: npm may hoist either major.
    for (const [path, metadata] of Object.entries(rootLock.packages)) {
      const requested = metadata.dependencies?.undici;
      if (!requested) continue;
      const parents = path.split('/node_modules/');
      let resolved;
      while (parents.length && !resolved) {
        resolved = rootLock.packages[`${parents.join('/node_modules/')}/node_modules/undici`];
        parents.pop();
      }
      resolved ??= rootLock.packages['node_modules/undici'];
      assert.match(requested, /^\^?[678]\./, path);
      assert.equal(resolved?.version, /^\^?8\./.test(requested) ? modern : legacy, path);
    }
    // GHSA-wq5f-xc86-pv6w: patched sharp and its coherent prebuilt libvips family.
    for (const lockfile of [rootLock, wranglerLock, landingLock]) {
      const sharpVersions = versionsOf(lockfile, 'sharp');
      assert.ok(sharpVersions.length > 0, 'sharp must be represented in each affected lock');
      assert.ok(sharpVersions.every((version) => atLeast(version, '0.35.5')));
      const libvipsVersions = versionsWithPrefix(lockfile, '@img/sharp-libvips-');
      assert.ok(libvipsVersions.length > 0, 'sharp libvips platform packages must be represented in each affected lock');
      assert.ok(libvipsVersions.every((version) => atLeast(version, '1.3.4')));
    }
    for (const lockfile of [landingLock, npmToolsLock, piLock]) {
      const versions = versionsOf(lockfile, 'undici');
      assert.ok(versions.length > 0, 'undici must be represented in each 8.x runtime lock');
      assert.ok(versions.every((version) => version.startsWith('8.') && atLeast(version, '8.10.2')),
        'WebSocket decompression failures must resolve patched undici');
    }
    for (const manifest of [npmToolsPackage, piPackage]) {
      assert.ok(atLeast(manifest.overrides.undici, '8.10.2'), 'the manifest override must not restore vulnerable undici');
    }
    assert.ok(atLeast(rootLock.packages['node_modules/@emnapi/runtime'].version, '1.11.3'), 'sharp wasm runtime must satisfy the committed sharp tree');

    for (const lockfile of [rootLock, browserRunLock, npmToolsLock, piLock]) {
      const versions = versionsOf(lockfile, 'hono');
      assert.ok(versions.length > 0 || lockfile === npmToolsLock,
        'hono must be represented unless removed from shared tools with context-mode v2');
      assert.ok(versions.every((version) => atLeast(version, '4.12.34')));
    }

    assert.ok(atLeast(npmToolsPackage.overrides.hono.replace(/^[~^]/, ''), '4.12.34'),
      'shared-tools hono override must retain its patched floor after dependency removal');

    for (const lockfile of [browserRunLock, npmToolsLock, piLock]) {
      const versions = versionsOf(lockfile, 'fast-uri');
      assert.ok(versions.length > 0 || lockfile === npmToolsLock,
        'fast-uri must be represented unless removed from shared tools with context-mode v2');
      assert.ok(versions.every((version) => atLeast(version, '3.1.8')),
        'GHSA-hrr3-gc8f-f4qj security floor: encoded hosts must resolve a patched fast-uri release');
    }

    assert.ok(atLeast(npmToolsPackage.overrides['fast-uri'], '3.1.8'),
      'shared-tools fast-uri override must retain its patched floor after dependency removal');

    const postcssVersions = versionsOf(sidebarLock, 'postcss');
    assert.ok(postcssVersions.length > 0);
    assert.ok(postcssVersions.every((version) => atLeast(version, '8.5.23')));

    const browserHonoVersions = versionsOf(browserRunLock, '@hono/node-server');
    assert.ok(browserHonoVersions.length > 0);
    assert.ok(browserHonoVersions.every((version) => atLeast(version, '2.0.5')));
  });
});
