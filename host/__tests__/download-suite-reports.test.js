import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('../../scripts/ci/download-suite-reports.py', import.meta.url));

test('PR report collection publishes only the current run’s verified suite JSON', t => {
  const dir = mkdtempSync(join(tmpdir(), 'suite-download-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = '{"testResults":[]}';
  const archive = (name, body, folder = dir) => {
    const path = join(folder, `${name}.zip`);
    execFileSync('python3', ['-c', `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1], 'w') as archive:
    archive.writestr(sys.argv[2] + '.json', sys.argv[3])
    archive.writestr(sys.argv[2] + '.log', 'not a report')
    archive.writestr('../outside.json', 'not a report')
`, path, name, body]);
    return `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
  };
  const digest = archive('frontend-shard-1', json);
  const previous = '{"testResults":[],"previous":true}';
  const previousDigest = archive('frontend-shard-2', previous);
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
case "$*" in
  'api --paginate --slurp repos/fixture/repo/actions/runs/42/artifacts?per_page=100') printf '%s' "$ARTIFACT_LIST" ;;
  'api repos/fixture/repo/actions/artifacts/122/zip') cat "$FIXTURE_DIR/older/frontend-shard-1.zip" ;;
  'api repos/fixture/repo/actions/artifacts/123/zip') cat "$FIXTURE_DIR/frontend-shard-1.zip" ;;
  'api repos/fixture/repo/actions/artifacts/124/zip') cat "$FIXTURE_DIR/frontend-shard-2.zip" ;;
  'api repos/fixture/repo/actions/artifacts/125/zip')
    printf '%s\\n' 'gh: Forbidden (HTTP 403) https://example.invalid/?sig=private' >&2
    exit 1 ;;
  *) exit 2 ;;
esac
`);
  chmodSync(gh, 0o700);
  const run = (name, ...pages) => spawnSync('python3', [collector, 'fixture/repo', '42', join(dir, name)], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURE_DIR: dir, ARTIFACT_LIST: JSON.stringify(pages.map(artifacts => ({ artifacts }))) },
    encoding: 'utf8', timeout: 5000,
  });
  const report = { id: 123, name: 'frontend-shard-1', expired: false, digest };
  const earlier = { id: 124, name: 'frontend-shard-2', expired: false, digest: previousDigest };
  const olderDir = join(dir, 'older');
  mkdirSync(olderDir);
  const older = { ...report, id: 122, digest: archive(report.name, previous, olderDir) };
  const newPage = [report, { ...report, id: 126, expired: true }];
  const oldPage = [older, earlier, { name: 'pr-checks-receipt-42', expired: false }];
  for (const [name, pages] of [['newest-first', [newPage, oldPage]], ['oldest-first', [oldPage, newPage]]]) {
    const good = run(name, ...pages);
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(readdirSync(join(dir, name, report.name)), ['frontend-shard-1.json']);
    assert.equal(readFileSync(join(dir, name, report.name, 'frontend-shard-1.json'), 'utf8'), json);
    assert.ok(!existsSync(join(dir, name, 'outside.json')));
    assert.equal(readFileSync(join(dir, name, earlier.name, 'frontend-shard-2.json'), 'utf8'), previous);
  }

  const corrupt = { ...earlier, digest: `sha256:${'0'.repeat(64)}` };
  const bad = run('invalid', [report, corrupt]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Suite artifact digest mismatch/);
  assert.ok(!existsSync(join(dir, 'invalid')));

  const missingDigest = run('missing-digest', [report, { ...report, id: 125, digest: undefined }]);
  assert.notEqual(missingDigest.status, 0);
  assert.match(missingDigest.stderr, /Missing or invalid suite artifact digest/);
  assert.ok(!existsSync(join(dir, 'missing-digest')));

  const forbidden = run('forbidden', [{ ...report, id: 125 }]);
  assert.notEqual(forbidden.status, 0);
  assert.match(forbidden.stderr, /Could not download suite artifact: frontend-shard-1 \(HTTP 403\)/);
  assert.doesNotMatch(forbidden.stderr, /sig=private/);
  assert.ok(!existsSync(join(dir, 'forbidden')));

  const skipped = run('skipped', []);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(readdirSync(join(dir, 'skipped')), []);
});
