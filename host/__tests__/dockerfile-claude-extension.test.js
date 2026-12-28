import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Exercise the image's extraction and inventory checks without downloading or running Claude.
const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
const start = dockerfile.indexOf('mkdir -p /tmp/anthropic-claude');
const stop = dockerfile.indexOf('DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', start);
if (start < 0 || stop <= start) throw new Error('Cannot isolate the Claude extraction step');
const extraction = dockerfile.slice(start, stop).trim().replace(/&&\s*\\$/, '')
  .replaceAll('/tmp/', './').replaceAll('/out', './out');

function extract(t, extra = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'claude-vsix-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pin = new URL('../../openvscode/agent-sidebar/official-claude.json', import.meta.url);
  writeFileSync(join(cwd, 'official-claude.json'), readFileSync(pin));
  execFileSync('python3', ['-c', `
import json, sys, zipfile
pin = json.load(open('official-claude.json'))
with zipfile.ZipFile('anthropic.claude-code.vsix', 'w') as archive:
    archive.writestr('extension/package.json', json.dumps(dict(name=pin['name'], publisher=pin['namespace'],
        version=pin['version'], main=pin['main'], engines=dict(vscode=pin['vscodeEngine']))))
    archive.writestr('extension/start.js', 'loader')
    archive.writestr('extension/extension.js', 'bundle')
    archive.writestr('extension/resources/claude-code-voice.vsix', 'desktop installer')
    binary = zipfile.ZipInfo('extension/resources/native-binary/claude')
    binary.external_attr = 0o100755 << 16
    archive.writestr(binary, 'cli')
    if sys.argv[1]: archive.writestr('extension/' + sys.argv[1], 'unexpected installer')
`, extra], { cwd });
  const result = spawnSync('sh', ['-ec', extraction], { cwd, encoding: 'utf8' });
  return { root: join(cwd, 'out'), result };
}

test('REQ-IDE-059 AC2: extract Claude without the separate desktop voice installer', t => {
  const { root, result } = extract(t);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(root, 'resources/claude-code-voice.vsix')), false);
  assert.equal(readFileSync(join(root, 'start.js'), 'utf8'), 'loader');
  assert.equal(readFileSync(join(root, 'extension.js'), 'utf8'), 'bundle');
  assert.equal(readFileSync(join(root, 'resources/native-binary/claude'), 'utf8'), 'cli');
});

test('REQ-IDE-059 AC2: reject any other VSIX in the Claude inventory', t => {
  const extra = 'resources/other/claude-code-voice.vsix';
  const { root, result } = extract(t, extra);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(readFileSync(join(root, extra), 'utf8'), 'unexpected installer');
});
