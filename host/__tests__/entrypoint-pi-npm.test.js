import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const entrypoint = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
const start = entrypoint.indexOf('configure_pi_packages_and_review_inventory() {');
const end = entrypoint.indexOf('update_pi_and_codex_when_fast_start_disabled() {', start);
assert.ok(start >= 0 && end > start, 'cannot isolate Pi npm warm-up');
const warm = entrypoint.slice(start, end);
const files = ['package.json', 'package-lock.json'];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pi-npm-warm-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const image = join(root, 'image');
  const target = join(home, '.pi/agent/npm');
  mkdirSync(join(image, 'node_modules'), { recursive: true });
  const boot = (version, failLockMove = false) => {
    if (version !== undefined) {
      for (const file of files) writeFileSync(join(image, file), JSON.stringify({ file, version }));
    }
    const fault = failLockMove ? 'mv() { if [[ ${!#} == package-lock.json ]]; then return 1; fi; command mv "$@"; }' : '';
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${fault}\n${warm}\nwarm_pi_npm_dependencies`], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, USER_HOME: home, PI_NPM_PRESEED: image },
    });
    assert.equal(result.status, 0, result.stderr);
  };
  const versions = () => files.map(file => JSON.parse(readFileSync(join(target, file))).version);
  return { root, image, target, boot, versions };
}

it('REQ-AGENT-271 AC2: refreshes only an unchanged image-seeded Pi npm pair', t => {
  const { root, target, boot, versions } = fixture(t);
  boot(1);
  boot(2);
  assert.deepEqual(versions(), [2, 2]);
  writeFileSync(join(target, files[1]), '{"version":"custom"}');
  boot(3);
  assert.deepEqual(versions(), [2, 'custom']);
  const external = join(root, 'external');
  writeFileSync(external, '{"version":"custom"}');
  rmSync(join(target, files[1]));
  symlinkSync(external, join(target, files[1]));
  boot(4);
  assert.equal(readFileSync(external, 'utf8'), '{"version":"custom"}');
  assert.equal(readlinkSync(join(target, files[1])), external);
});

it('REQ-AGENT-271 AC2: recovers an interrupted npm pair on the next boot', t => {
  const { boot, versions } = fixture(t);
  boot(1);
  boot(2, true);
  assert.deepEqual(versions(), [2, 1]);
  boot(3);
  assert.deepEqual(versions(), [3, 3]);
  boot(4);
  assert.deepEqual(versions(), [4, 4]);
});

it('REQ-AGENT-271 AC2: incomplete or malformed recovery records cannot replace an intermediate pair', t => {
  const { target, boot, versions } = fixture(t);
  boot(1);
  boot(2, true);
  assert.deepEqual(versions(), [2, 1]);
  const marker = join(target, '.codeflare-image.sha256');
  const record = readFileSync(marker, 'utf8');
  for (const damaged of [
    record.slice(0, -'  package-lock.json\n'.length - 1), // Partial final checksum
    record.slice(0, -1), // Missing final newline
    record.replace('package.json', 'other.json'),
    record.replace('\n', '\r\n'),
  ]) {
    writeFileSync(marker, damaged);
    boot(3);
    assert.deepEqual(versions(), [2, 1]);
  }
  writeFileSync(marker, record);
  boot(3);
  assert.deepEqual(versions(), [3, 3]);
});

for (const file of files) it(`REQ-AGENT-271 AC2: an intervening edit to ${file} prevents recovery`, t => {
  const { target, boot, versions } = fixture(t);
  boot(1);
  boot(2, true);
  assert.deepEqual(versions(), [2, 1]);
  writeFileSync(join(target, file), '{"version":"custom"}');
  boot(3);
  assert.deepEqual(versions(), file === files[0] ? ['custom', 1] : [2, 'custom']);
});

it('REQ-AGENT-271 AC2: recognizes a restored image match but preserves a subsequent manifest edit and local source', t => {
  const { target, boot, versions } = fixture(t);
  mkdirSync(target, { recursive: true });
  for (const file of files) writeFileSync(join(target, file), JSON.stringify({ file, version: 1 }));
  const local = join(target, 'local.js');
  writeFileSync(local, 'export default 1;');
  boot(1);
  boot(2);
  assert.deepEqual(versions(), [2, 2]);
  boot(3);
  assert.deepEqual(versions(), [3, 3]);
  const custom = '{"version":3,"dependencies":{"pi-hermes-memory":"custom"}}\n';
  writeFileSync(join(target, files[0]), custom);
  boot(4);
  boot(5);
  assert.equal(readFileSync(join(target, files[0]), 'utf8'), custom);
  assert.deepEqual(versions(), [3, 3]);
  assert.equal(readFileSync(local, 'utf8'), 'export default 1;');
});

it('REQ-AGENT-271 AC2: does not adopt an unknown restored pair or mix a partial restore with the image', t => {
  const { target, boot, versions } = fixture(t);
  mkdirSync(target, { recursive: true });
  for (const file of files) writeFileSync(join(target, file), JSON.stringify({ file, version: 'user' }));
  boot(1);
  boot(2);
  assert.deepEqual(versions(), ['user', 'user']);
  rmSync(join(target, files[1]));
  boot(3);
  assert.equal(existsSync(join(target, files[1])), false);
});

it('REQ-AGENT-271 AC2: skips linked npm directories and dangling metadata links', t => {
  const { root, target, boot } = fixture(t);
  const external = join(root, 'external');
  mkdirSync(external);
  mkdirSync(join(target, '..'), { recursive: true });
  symlinkSync(external, target);
  boot(1);
  assert.deepEqual(readdirSync(external), []);
  rmSync(target);
  mkdirSync(target);
  const link = join(target, files[0]);
  symlinkSync(join(external, 'missing'), link);
  boot(2);
  assert.equal(readlinkSync(link), join(external, 'missing'));
  assert.deepEqual(readdirSync(external), []);
  assert.equal(existsSync(join(target, files[1])), false);
});

it('REQ-AGENT-271 AC2: never follows a linked record or manifest even when the bytes match', t => {
  const { root, target, boot, versions } = fixture(t);
  boot(1);
  for (const name of ['.codeflare-image.sha256', 'package.json']) {
    const path = join(target, name);
    const external = join(root, name);
    renameSync(path, external);
    symlinkSync(external, path);
    const original = readFileSync(external);
    boot(2);
    assert.equal(readlinkSync(path), external);
    assert.deepEqual(readFileSync(external), original);
    assert.deepEqual(versions(), [1, 1]);
    renameSync(external, path);
  }
});

it('REQ-AGENT-001: Pi npm warm cache seeds dependencies without overwriting user package metadata', t => {
  const { image, target, boot } = fixture(t);
  mkdirSync(join(image, 'node_modules/example-package'));
  writeFileSync(join(image, 'package.json'), '{"name":"image-seed"}\n');
  writeFileSync(join(image, 'node_modules/example-package/package.json'), '{"name":"example-package"}\n');
  boot();
  assert.equal(readFileSync(join(target, 'package.json'), 'utf8'), '{"name":"image-seed"}\n');
  assert.equal(existsSync(join(target, 'node_modules/example-package/package.json')), true);
  writeFileSync(join(target, 'package.json'), '{"name":"user-owned"}\n');
  writeFileSync(join(image, 'package.json'), '{"name":"new-image-seed"}\n');
  boot();
  assert.equal(readFileSync(join(target, 'package.json'), 'utf8'), '{"name":"user-owned"}\n');
});
