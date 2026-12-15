import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RECALL_HOOK = resolve(__dirname, '../../preseed/agents/claude/plugins/codeflare-memory/scripts/post-compaction-recall.sh');

describe('post-compaction recall without graph injection', () => {
  const baseTmp = mkdtempSync(join(tmpdir(), 'mem-recall-'));
  after(() => rmSync(baseTmp, { recursive: true, force: true }));

  it('REQ-MEM-019 AC4: charges title, multibyte source path, body, and marker to one extract budget', () => {
    const sessionsDir = join(mkdtempSync(join(baseTmp, 'recall-budget-')), '会话'.repeat(40));
    mkdirSync(sessionsDir, { recursive: true });
    const sourcePath = join(sessionsDir, '2026-07-03T10-00-00+0200-a.md');
    writeFileSync(sourcePath, [
      `# ${'é'.repeat(300)}`,
      '## Context',
      '界'.repeat(1000),
      '## Decisions',
      '- retained decision',
    ].join('\n'));
    const result = spawnSync('bash', [RECALL_HOOK], {
      encoding: 'utf8',
      input: JSON.stringify({ source: 'compact' }),
      env: { ...process.env, POST_COMPACT_SESSIONS_DIR: sessionsDir, POST_COMPACT_PER_FILE_BYTES: '500' },
    });
    assert.equal(result.status, 0);
    const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    const block = context.match(/### [\s\S]*?(?=\n\nFull extracts live in)/)?.[0] ?? '';
    assert.ok(Buffer.byteLength(block, 'utf8') <= 500);
    assert.ok(!block.includes('�'));
    assert.ok(block.includes(`Source: ${sourcePath}`), 'long multibyte path must remain byte-exact');
  });

  it('REQ-MEM-019 AC4: omits a recall block when its exact Source metadata cannot fit', () => {
    const sessionsDir = join(mkdtempSync(join(baseTmp, 'recall-no-metadata-')), '路'.repeat(80));
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, '2026-07-03T10-00-00+0200-a.md'), '# title\n\n## Context\nretained\n');
    const result = spawnSync('bash', [RECALL_HOOK], {
      encoding: 'utf8',
      input: JSON.stringify({ source: 'compact' }),
      env: { ...process.env, POST_COMPACT_SESSIONS_DIR: sessionsDir, POST_COMPACT_PER_FILE_BYTES: '100' },
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
  });
});

it('REQ-MEM-013: a matching prompt receives no graph context or query directive', t => {
  const home = mkdtempSync(join(tmpdir(), 'mem-context-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.graphify'));
  writeFileSync(join(home, '.graphify', 'global-graph.json'), JSON.stringify({ nodes: [{ label: 'Vault prior decision' }] }));
  const result = spawnSync('bash', [join(dirname(RECALL_HOOK), 'memory-context-inject.sh')], {
    env: { ...process.env, HOME: home, MEMCAP_COUNTER_DIR: home },
    input: JSON.stringify({ session_id: 'fresh', prompt: 'Explain the Vault prior decision' }), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});
