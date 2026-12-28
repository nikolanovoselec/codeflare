import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareChromeTimeouts } from '../../scripts/patch-chrome-devtools-timeouts.mjs';

test('REQ-BROWSER-009 AC3: reject obsolete Chrome SDKs and unreviewed bytes at the new timeout sites', t => {
  const root = mkdtempSync(join(tmpdir(), 'chrome-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, 'out/Default/gen/src');
  mkdirSync(src, { recursive: true });
  const page = join(src, 'McpPage.js');
  const fixture = 'const DEFAULT_TIMEOUT = 5_000;\nconst NAVIGATION_TIMEOUT = 10_000;\n';
  writeFileSync(page, fixture);
  const manifest = version => writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'chrome-devtools-mcp', version }));
  manifest('1.16.0');
  assert.throws(() => prepareChromeTimeouts(root), /Unreviewed Chrome SDK version/);
  manifest('1.17.0');
  assert.throws(() => prepareChromeTimeouts(root), /Unreviewed Chrome SDK bytes: McpPage/);
  assert.equal(readFileSync(page, 'utf8'), fixture);
});
