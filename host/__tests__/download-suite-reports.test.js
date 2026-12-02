import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const collector = fileURLToPath(new URL('../../scripts/ci/download-suite-reports.py', import.meta.url));

test('PR report collection publishes only the current run’s verified suite JSON', t => {
  const dir = mkdtempSync(join(tmpdir(), 'suite-download-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'fixture.zip');
  const json = '{"testResults":[]}';
  execFileSync('python3', ['-c', `
import sys
from zipfile import ZipFile
with ZipFile(sys.argv[1], 'w') as archive:
    archive.writestr('frontend-shard-1.json', sys.argv[2])
    archive.writestr('frontend-shard-1.log', 'not a report')
    archive.writestr('../outside.json', 'not a report')
`, input, json]);
  const digest = `sha256:${createHash('sha256').update(readFileSync(input)).digest('hex')}`;
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
case "$*" in
  'api --paginate --slurp repos/fixture/repo/actions/runs/42/artifacts?per_page=100') printf '%s' "$ARTIFACT_LIST" ;;
  'api repos/fixture/repo/actions/artifacts/123/zip'|'api repos/fixture/repo/actions/artifacts/124/zip') cat "$ARTIFACT_ARCHIVE" ;;
  *) exit 2 ;;
esac
`);
  chmodSync(gh, 0o700);
  const run = (name, artifacts) => spawnSync('python3', [collector, 'fixture/repo', '42', join(dir, name)], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ARTIFACT_ARCHIVE: input, ARTIFACT_LIST: JSON.stringify([{ artifacts }]) },
    encoding: 'utf8', timeout: 5000,
  });
  const report = { id: 123, name: 'frontend-shard-1', expired: false, digest };
  const good = run('valid', [report, { name: 'pr-checks-receipt-42', expired: false }]);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(readdirSync(join(dir, 'valid', report.name)), ['frontend-shard-1.json']);
  assert.equal(readFileSync(join(dir, 'valid', report.name, 'frontend-shard-1.json'), 'utf8'), json);
  assert.ok(!existsSync(join(dir, 'valid', 'outside.json')));

  const corrupt = { ...report, id: 124, name: 'frontend-shard-2', digest: `sha256:${'0'.repeat(64)}` };
  const bad = run('invalid', [report, corrupt]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Suite artifact digest mismatch/);
  assert.ok(!existsSync(join(dir, 'invalid')));

  const skipped = run('skipped', []);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(readdirSync(join(dir, 'skipped')), []);
});
