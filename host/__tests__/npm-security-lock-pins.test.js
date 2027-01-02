import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { strictSemverUpgrade } from '../../scripts/ci/semver-forward.mjs';

const script = fileURLToPath(new URL('../../scripts/apply-npm-security-lock-pins.mjs', import.meta.url));

describe('REQ-OPS-003 AC5: bounded npm security lock pins', () => {
  it('replaces every vulnerable bundled security pin and preserves unrelated packages', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-security-lock-'));
    const lockPath = join(directory, 'package-lock.json');

    try {
      writeFileSync(lockPath, JSON.stringify({
        name: 'fixture',
        lockfileVersion: 3,
        packages: {
          '': { name: 'fixture' },
          'node_modules/vendor/node_modules/brace-expansion': {
            version: '5.0.7',
            resolved: 'old',
            integrity: 'old',
            dependencies: { 'balanced-match': '^4.0.2' },
          },
          'node_modules/vendor-7/node_modules/undici': {
            version: '7.29.0',
            resolved: 'old-7',
            integrity: 'old-7',
          },
          'node_modules/vendor-8/node_modules/undici': {
            version: '8.9.0',
            resolved: 'old-8',
            integrity: 'old-8',
            dev: true,
          },
          'node_modules/vendor/node_modules/ip-address': {
            version: '10.4.0',
            resolved: 'old-ip',
            integrity: 'old-ip',
          },
          'node_modules/dompurify': {
            version: '3.4.17',
            integrity: 'old-dompurify',
            dev: true,
            optionalDependencies: { '@types/trusted-types': '^2.0.7' },
          },
          'node_modules/minimatch': {
            version: '11.0.3',
            integrity: 'old-minimatch',
            dependencies: { '@isaacs/nonrecursive-glob-match': '^1.0.3' },
          },
          'node_modules/@isaacs/nonrecursive-glob-match': {
            version: '1.0.3',
            integrity: 'old-matcher',
          },
          'node_modules/scoped': {
            version: '2.0.0',
            resolved: 'https://registry.example/scoped-2.0.0.tgz',
            integrity: 'sha512-canonical',
          },
          'node_modules/vendor/node_modules/scoped': {
            version: '2.0.0',
            resolved: 'https://registry.example/scoped-2.0.0.tgz',
          },
          'node_modules/vendor/node_modules/@earendil-works/pi-client': {
            version: '0.84.1',
            resolved: 'https://registry.npmjs.org/@earendil-works/pi-client/-/pi-client-0.84.1.tgz',
          },
          'node_modules/vendor/node_modules/@earendil-works/pi-protocol': {
            version: '0.84.1',
            resolved: 'https://registry.npmjs.org/@earendil-works/pi-protocol/-/pi-protocol-0.84.1.tgz',
          },
          'node_modules/unrelated': { version: '1.2.3', integrity: 'unchanged' },
        },
      }));

      const result = spawnSync(process.execPath, [script, lockPath], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);

      const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
      assert.deepEqual(lock.packages['node_modules/vendor/node_modules/brace-expansion'], {
        version: '5.1.6',
        resolved: 'https://registry.npmjs.org/brace-expansion/-/brace-expansion-5.1.6.tgz',
        integrity: 'sha512-5lEFQ+l0ycwynRkc7f9Cny32Pe2tmBvE2G7qtlXR+bFo270j9N0v5pUDuJQDzbzFPwVjEEijs70FMeAnv4bsSw==',
        license: 'MIT',
        engines: { node: '20 || >=22' },
        dependencies: { 'balanced-match': '^4.0.2' },
      });
      assert.deepEqual(lock.packages['node_modules/vendor-7/node_modules/undici'], {
        version: '7.30.5',
        resolved: 'https://registry.npmjs.org/undici/-/undici-7.30.5.tgz',
        integrity: 'sha512-i3Q7zyqV+qOwVSWUtILr0mXTQt0oUevFobbyCKiQ2MZKgYufbel4+RtdTcfvFt89g0kIaLkTzuYsNZNrUNnwHA==',
        license: 'MIT',
        engines: { node: '>=20.18.1' },
      });
      assert.deepEqual(lock.packages['node_modules/vendor-8/node_modules/undici'], {
        version: '8.14.1',
        resolved: 'https://registry.npmjs.org/undici/-/undici-8.14.1.tgz',
        integrity: 'sha512-mZ8eZekRw1Cv94xAigmXNwZJqvLz8VSt4w61TYkf61twqjTMog818vNzOIbnnuUeyWE5VrKQHG3607WVwRHEGQ==',
        license: 'MIT',
        engines: { node: '>=22.19.0' },
        dev: true,
      });
      assert.deepEqual(lock.packages['node_modules/vendor/node_modules/ip-address'], {
        version: '10.7.8',
        resolved: 'https://registry.npmjs.org/ip-address/-/ip-address-10.7.8.tgz',
        integrity: 'sha512-+8FnKCMojco38ZaIPeXH3tuGvPugGeu9qn3047/yst8m7wfd4B9H4rXTi9rD3hRTIQqYEj8EAea0MpBHR0m6Lg==',
        license: 'MIT',
        engines: { node: '>= 12' },
      });
      assert.equal(
        lock.packages['node_modules/vendor/node_modules/scoped'].integrity,
        'sha512-canonical',
        'nested shrinkwrap entries inherit committed integrity from the same locked package and version',
      );
      assert.equal(
        lock.packages['node_modules/vendor/node_modules/@earendil-works/pi-client'].integrity,
        'sha512-/V5hGHE4Zq+jG0GtwIB9PyBUOGd6gBLZ7lkQYFKchKnxYHeH3rmWC5xw4kpnZKKBuBuFTdLVbU9vEjlAGMMb2A==',
      );
      assert.equal(
        lock.packages['node_modules/vendor/node_modules/@earendil-works/pi-protocol'].integrity,
        'sha512-Ox1pciyeSPGEEUcxvR0/dJcrY7C6hrEGA8y71rOsvSIUlXN1Cbp/be/eoL71OGDBk5O97TeQPfWN6Ju/2Ehjww==',
      );
      const dompurify = lock.packages['node_modules/dompurify'];
      assert.equal(dompurify.version, '3.5.1');
      assert.equal(dompurify.dev, true);
      assert.deepEqual(dompurify.optionalDependencies, { '@types/trusted-types': '^2.0.7' });
      assert.match(dompurify.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      const minimatch = lock.packages['node_modules/minimatch'];
      const matcher = lock.packages['node_modules/@isaacs/nonrecursive-glob-match'];
      assert.equal(minimatch.version, '11.0.31');
      assert.equal(minimatch.dependencies['@isaacs/nonrecursive-glob-match'], '^1.1.14');
      assert.equal(minimatch.dependencies['brace-expansion'], '^5.1.6');
      assert.equal(matcher.version, '1.1.14');
      assert.match(minimatch.integrity, /^sha512-/);
      assert.match(matcher.integrity, /^sha512-/);
      assert.deepEqual(lock.packages['node_modules/unrelated'], { version: '1.2.3', integrity: 'unchanged' });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function assertPatchedTransportLock(relativePath) {
    const lock = JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));
    const transports = Object.entries(lock.packages).filter(([path]) =>
      path === 'node_modules/undici' || path.endsWith('/node_modules/undici'));
    assert.ok(transports.length > 0, `${relativePath} must include the audited transport`);
    for (const [path, metadata] of transports) {
      const [major, minor, patch] = metadata.version.split('.').map(Number);
      assert.ok(major > 8 || (major === 8 && (minor > 10 || (minor === 10 && patch >= 2))),
        `${relativePath}:${path} must include the 8.10.2 security fix`);
      assert.equal(metadata.dev, true, `${relativePath}:${path} remains a development-only dependency`);
    }
  }

  it('keeps host transport lock above the patched GHSA-vp8m-p9jh-q5pm floor', () => {
    assertPatchedTransportLock('../package-lock.json');
  });

  it('keeps UI transport lock above the patched GHSA-vp8m-p9jh-q5pm floor', () => {
    assertPatchedTransportLock('../../web-ui/package-lock.json');
  });

  it('keeps the image-installed cross-spawn locks at the patched manifest pin', () => {
    for (const tree of ['agents/pi', 'npm-tools', 'agents/claude/browser-run-mcp']) {
      const base = new URL(`../../preseed/${tree}/`, import.meta.url);
      const manifest = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
      const lock = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
      const pin = manifest.overrides?.['cross-spawn'];
      assert.match(pin ?? '', /^7\.[1-9]\d*\.\d+$/, tree);
      const packages = Object.entries(lock.packages).filter(([path]) => /(^|\/)node_modules\/cross-spawn$/.test(path));
      assert.ok(packages.length > 0, tree);
      for (const [path, metadata] of packages) {
        assert.equal(metadata.version, pin, `${tree}:${path}`);
        assert.equal(metadata.resolved, `https://registry.npmjs.org/cross-spawn/-/cross-spawn-${pin}.tgz`);
        assert.match(metadata.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
      }
    }
  });

  it('locks patched minimatch and its compatible matcher in all four affected trees', () => {
    for (const tree of ['', 'preseed/agents/pi/', 'preseed/npm-tools/', 'image/pi-web/']) {
      const base = new URL(`../../${tree}`, import.meta.url);
      const manifest = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
      const { packages } = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
      const pin = manifest.overrides?.minimatch;
      const entries = Object.entries(packages).filter(([path]) => /(?:^|\/)node_modules\/minimatch$/.test(path));
      assert.ok(entries.length > 0, tree);
      for (const [path, { version, integrity }] of entries) {
        const label = `${tree || 'root'}:${path}`;
        if (tree !== 'image/pi-web/' || pin !== undefined) assert.equal(version, pin, label);
        assert.match(version, /^11\.\d+\.\d+$/, label);
        const [, minor, patch] = version.split('.').map(Number);
        assert.ok(minor > 0 || patch >= 25, `${label}: minimatch ${version} is below 11.0.25`);
        assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, label);
      }
      const matchers = Object.entries(packages).filter(([path]) => /(?:^|\/)node_modules\/@isaacs\/nonrecursive-glob-match$/.test(path));
      assert.ok(matchers.length > 0, tree);
      for (const [path, { version }] of matchers) {
        assert.match(version, /^1\./);
        assert.ok(!strictSemverUpgrade(version, '1.1.11'), `${tree}${path}: ${version} is below 1.1.11`);
      }
    }
  });

  function assertPatchedGlob(tree) {
    const base = new URL(`../../${tree}`, import.meta.url);
    const { packages } = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
    const { overrides } = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
    const copies = Object.entries(packages).filter(([path]) => /(?:^|\/)node_modules\/glob$/.test(path));
    assert.ok(copies.length > 0, 'missing audited glob dependency');
    for (const [path, { version }] of copies) {
      assert.ok(!strictSemverUpgrade(version, '15.0.14'), `${tree}${path}: glob ${version} is below 15.0.14`);
      assert.equal(version, overrides.glob, `${tree}${path}: glob override must match the lock`);
    }
  }

  it('REQ-OPS-054: excludes vulnerable glob versions in the root override and lock', () => {
    assertPatchedGlob('');
  });

  it('REQ-OPS-054: excludes vulnerable glob versions in Pi Web', () => {
    assertPatchedGlob('image/pi-web/');
  });

  it('REQ-OPS-054: excludes vulnerable semver range parsers from all six affected locks', () => {
    const trees = ['.', '.github/npm-tools/wrangler', 'landing', 'preseed/agents/pi', 'preseed/npm-tools', 'web-ui'];
    for (const tree of trees) {
      const base = new URL(`../../${tree}/`, import.meta.url);
      const { packages } = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
      const floor = tree === 'web-ui' ? '6.3.2' : '7.8.6';
      const copies = Object.entries(packages).filter(([path]) => /(?:^|\/)node_modules\/semver$/.test(path));
      // Solid 2's native compiler removed the Babel semver consumer. Reject
      // dangling requests as well as vulnerable copies if a consumer returns.
      if (tree === 'web-ui' && !copies.length) {
        for (const [path, entry] of Object.entries(packages)) {
          for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
            assert.equal(entry[field]?.semver, undefined, `${tree}/${path}: unresolved semver`);
          }
        }
      } else {
        assert.ok(copies.length > 0, `${tree}: missing audited semver dependency`);
      }
      for (const [path, { version, resolved, integrity }] of copies) {
        const label = `${tree}/${path}: semver ${version}`;
        assert.equal(version.split('.')[0], floor.split('.')[0], label);
        assert.ok(!strictSemverUpgrade(version, floor), `${label} is below ${floor} (GHSA-rfgr-cjwv-66j6)`);
        assert.equal(resolved, `https://registry.npmjs.org/semver/-/semver-${version}.tgz`, label);
        assert.match(integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, label);
      }
      if (packages['node_modules/@earendil-works/pi-coding-agent']?.dependencies.semver === '7.8.5') {
        const { overrides } = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
        assert.equal(overrides['semver@7.8.5'], packages['node_modules/semver'].version, `${tree}: Pi override`);
      }
    }
  });

  it('keeps ws outside the advisory ranges in the root, workflow Wrangler and Landing locks', () => {
    for (const directory of ['../../', '../../.github/npm-tools/wrangler/', '../../landing/']) {
      const base = new URL(directory, import.meta.url);
      const manifest = JSON.parse(readFileSync(new URL('package.json', base), 'utf8'));
      const lock = JSON.parse(readFileSync(new URL('package-lock.json', base), 'utf8'));
      const pin = manifest.overrides.ws;
      assert.match(pin, /^8\.\d+\.\d+$/);
      assert.ok(!strictSemverUpgrade(pin, '8.23.4'), `${directory}: ws ${pin} is below 8.23.4`);
      const entries = Object.entries(lock.packages).filter(([path]) => /(?:^|\/)node_modules\/ws$/.test(path));
      assert.ok(entries.length > 0, directory);
      for (const [path, entry] of entries) assert.equal(entry.version, pin, `${directory}:${path}`);
    }
  });

  it('fails closed for malformed lockfiles', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-security-lock-'));
    const lockPath = join(directory, 'package-lock.json');

    try {
      writeFileSync(lockPath, JSON.stringify({ lockfileVersion: 3 }));
      const result = spawnSync(process.execPath, [script, lockPath], { encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /packages object/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
