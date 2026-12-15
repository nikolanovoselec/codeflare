import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { substituteGraphEngine } from '../__fixtures__/vault-graph-engine.mjs';

const script = fileURLToPath(new URL('../../preseed/agents/pi/scripts/merge-vault-graph.py', import.meta.url));


test('REQ-VAULT-016: only a complete, pinned review with matching document evidence can recover saved sources', t => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'graphify-out'));
  const graph = join(dir, 'graphify-out', 'vault-graph.json');
  const chunk = join(dir, 'chunk.json');
  substituteGraphEngine(dir);
  const original = JSON.stringify({
    nodes: [
      { id: 'doc', file_type: 'document', source_file: 'Notes/example.md' },
      { id: '', label: '.ignore', file_type: 'document', source_file: '.ignore' },
      { id: 'other', file_type: 'document', source_file: 'Notes/other.md' },
      { id: 'ref', file_type: null, source_file: null },
      { id: 'a', file_type: 'concept', source_file: null },
      { id: 'b', file_type: 'concept', source_file: null },
    ],
    links: [
      ...['a', 'b', 'ref'].map(target => ({ source: 'doc', target, relation: 'references', confidence: 'EXTRACTED', source_file: 'Notes/example.md' })),
      { source: 'a', target: 'b', relation: 'conceptually_related_to', confidence: 'INFERRED', source_file: null },
    ],
  });
  writeFileSync(graph, original);
  const run = (...args) => spawnSync('python3', ['-BS', script, ...args, graph], {
    env: { ...process.env, PYTHONPATH: `${dir}:${join(dir, 'lib')}` }, encoding: 'utf8', timeout: 5000,
  });
  assert.notEqual(run('--audit').status, 0);
  mkdirSync(join(dir, 'Notes'));
  const path = join(dir, 'Notes/example.md');
  writeFileSync(path, 'a supports b');

  const result = run('--recovery-options');
  assert.equal(result.status, 0, result.stderr);
  const { digest, questions } = JSON.parse(result.stdout);
  assert.equal(questions.length, 1);
  assert.equal(readFileSync(graph, 'utf8'), original);
  const merge = (recovery, source = 'Notes/new.md') => {
    writeFileSync(chunk, JSON.stringify({ nodes: [{ id: 'new', file_type: 'document', source_file: source }], edges: [], recovery }));
    return run(chunk);
  };
  const stat = statSync(path, { bigint: true });
  const revisions = { [path]: `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}` };
  const valid = { digest, choices: [0], revisions };
  for (const bad of [undefined, { digest, choices: [0] }, { digest, choices: [] }, { digest, choices: [1] }, { digest, choices: [-1] }, { digest, choices: [false] }]) {
    assert.notEqual(merge(bad).status, 0);
    assert.equal(readFileSync(graph, 'utf8'), original);
  }
  assert.notEqual(merge(valid, null).status, 0);
  writeFileSync(graph, original + ' ');
  assert.notEqual(merge(valid).status, 0);
  assert.equal(readFileSync(graph, 'utf8'), original + ' ');
  writeFileSync(graph, original);
  const ok = merge(valid);
  assert.equal(ok.status, 0, ok.stderr);
  const saved = JSON.parse(readFileSync(graph, 'utf8'));
  assert.equal(saved.nodes.find(node => node.id === 'ref').source_file, 'Notes/example.md');
  assert.equal(saved.nodes.find(node => node.id === 'ref').file_type, null);
  assert.equal(saved.links[3].source_file, 'Notes/example.md');
  assert.equal(saved.nodes.find(node => node.id === 'a').source_file, null);
  assert.equal(saved.nodes.length, 7);
  assert.ok(saved.nodes.find(node => node.source_file === '.ignore').id);
  assert.equal(run('--audit').status, 0);
  for (const first of [true, false]) {
    const prior = JSON.parse(original);
    if (first) prior.nodes.find(n => n.id === 'ref').file_type = 'document';
    const inferred = { ...prior.links[2], relation: 'contains', confidence: 'INFERRED' };
    if (first) prior.links.unshift(inferred);
    else prior.links.push(inferred);
    writeFileSync(graph, JSON.stringify(prior));
    const preview = run('--recovery-options');
    assert.equal(preview.status, 0, preview.stderr);
    const result = merge({ ...valid, digest: JSON.parse(preview.stdout).digest });
    assert.equal(result.status, 0, result.stderr);
    const repaired = JSON.parse(readFileSync(graph));
    assert.equal(repaired.nodes.find(n => n.id === 'ref').source_file, 'Notes/example.md');
    assert.deepEqual(repaired.links.filter(e => e.target === 'ref'), prior.links.filter(e => e.target === 'ref'));
  }
  for (const damage of [data => { data.links[2].confidence = 'INFERRED'; }, data => data.links.shift(), data => { data.links[0].source_file = 'Notes/other.md'; },
    data => { data.links[3].confidence = 'EXTRACTED'; }, data => { data.nodes[0].source_file = '../outside'; }]) {
    const data = JSON.parse(original);
    damage(data);
    writeFileSync(graph, JSON.stringify(data));
    assert.notEqual(run('--recovery-options').status, 0);
  }
});

test('REQ-VAULT-038: extraction delivers a repair challenge and frozen note in the same attempt', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'vault-extraction-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vaultRoot = join(dir, 'Vault');
  mkdirSync(join(vaultRoot, 'graphify-out'), { recursive: true });
  const graph = join(vaultRoot, 'graphify-out', 'vault-graph.json');
  const original = JSON.stringify({ nodes: [
    { id: 'doc', file_type: 'document', source_file: 'Notes/example.md' },
    { id: 'ref', file_type: 'code', source_file: '' },
  ], links: [{ source: 'doc', target: 'ref', relation: 'cites', confidence: 'EXTRACTED', source_file: 'Notes/example.md' }] });
  writeFileSync(graph, original);
  mkdirSync(join(vaultRoot, 'Notes'));
  writeFileSync(join(vaultRoot, 'Notes/example.md'), 'reference');
  const note = join(vaultRoot, 'note.md');
  writeFileSync(note, 'Frozen note');
  const requestId = '12345678-1234-4234-8234-123456789abc';
  const vars = join(dir, 'vars');
  writeFileSync(vars, JSON.stringify({ version: 1, requestId, stagedManifestHash: 'a'.repeat(64), changedFiles: [note] }));
  const { runVaultEvidence } = await import(join(script, '../vault-extraction-evidence.mjs'));
  let output;
  runVaultEvidence(['start', join(script, '../../prompts/vault-extract-prompt.md'), vars, requestId], {
    vaultRoot, tempRoot: dir, emit: value => { output = value; },
  });
  assert.match(output, /^VAULT RECOVERY \{"digest":"[0-9a-f]{64}","questions":\[\]\}$/m);
  assert.match(output, /Frozen note/);
  assert.equal(readFileSync(graph, 'utf8'), original);
});

test('REQ-VAULT-032: extraction relocates evidence only to verified archived captures, including archive-only work', async t => {
  const { buildSessionArchive } = await import('../../scripts/compact-session-captures.mjs');
  const { createHash } = await import('node:crypto');
  const dir = mkdtempSync(join(tmpdir(), 'vault-cold-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  substituteGraphEngine(dir);
  mkdirSync(join(dir, 'graphify-out'));
  mkdirSync(join(dir, 'Raw/Sessions'), { recursive: true });
  const graph = join(dir, 'graphify-out/vault-graph.json');
  const archive = join(dir, 'Raw/Sessions/Archive.md');
  const filename = '2026-01-01T00-00-00Z-first.md';
  const source = `Raw/Sessions/${filename}`;
  const content = Buffer.from('Session body\n');
  const sha256 = createHash('sha256').update(content).digest('hex');
  const bytes = buildSessionArchive([{ filename, content, date: '2026-01-01', bytes: content.length, sha256 }]);
  const chunk = join(dir, 'chunk.json');
  const original = JSON.stringify({ nodes: [{ id: 'a', file_type: 'document', source_file: source },
    { id: 'b', file_type: 'concept', source_file: null }],
    links: [{ source: 'a', target: 'b', relation: 'references', source_file: join(dir, source), also_seen: ['L5', 'L6'].map(source_location => ({ source_file: source, source_location })) }],
    hyperedges: [{ id: 'g', nodes: ['a','b'], relation: 'form', source_file: source }] });
  writeFileSync(graph, original);
  const run = () => spawnSync('python3', ['-BS', script, chunk, graph], {
    env: { ...process.env, PYTHONPATH: `${dir}:${join(dir, 'lib')}` }, encoding: 'utf8', timeout: 5000,
  });
  writeFileSync(chunk, JSON.stringify({ nodes: [], edges: [], hyperedges: [], archived: { [filename]: sha256 } }));
  writeFileSync(archive, bytes.toString().replace('Session body', 'Changed body'));
  assert.notEqual(run().status, 0);
  assert.equal(readFileSync(graph, 'utf8'), original);
  writeFileSync(archive, bytes);
  const request = JSON.parse(readFileSync(chunk));
  writeFileSync(chunk, JSON.stringify({ ...request, archived: { [filename]: '0'.repeat(64) } }));
  assert.notEqual(run().status, 0);
  assert.equal(readFileSync(graph, 'utf8'), original);
  // The snapshot preceded compaction. No frozen archive mapping yet.
  writeFileSync(chunk, JSON.stringify({ nodes: [], edges: [], hyperedges: [], reconcile: true }));
  const late = run();
  assert.equal(late.status, 0, late.stderr);
  assert.deepEqual(JSON.parse(readFileSync(graph)).nodes, JSON.parse(original).nodes);
  assert.deepEqual(JSON.parse(readFileSync(graph)).links, JSON.parse(original).links);
  request.reconcile = true;
  writeFileSync(chunk, JSON.stringify(request));
  for (let i = 0; i < 2; i++) {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const saved = JSON.parse(readFileSync(graph));
    assert.deepEqual(saved.links[0].also_seen.map(item => item.capture_location), ['L5', 'L6']);
    for (const item of [saved.nodes[0], saved.links[0], ...saved.links[0].also_seen, saved.hyperedges[0], saved.graph.hyperedges[0]]) {
      assert.equal(item.source_file, archive);
      assert.equal(item.source_location, `archive:${filename}`);
    }
  }
});

test('REQ-VAULT-032: ordinary capture deletion does not block unrelated notes or redirect missing evidence', async t => {
  const { buildSessionArchive } = await import('../../scripts/compact-session-captures.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'vault-deleted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  substituteGraphEngine(dir);
  mkdirSync(join(dir, 'graphify-out'));
  mkdirSync(join(dir, 'Raw/Sessions'), { recursive: true });
  writeFileSync(join(dir, 'Raw/Sessions/Archive.md'), buildSessionArchive([]));
  const graph = join(dir, 'graphify-out/vault-graph.json');
  const filename = '2026-01-01T00-00-00Z-deleted.md';
  const source = `Raw/Sessions/${filename}`;
  writeFileSync(graph, JSON.stringify({ nodes: [{ id: 'old', file_type: 'document', source_file: source }], links: [] }));
  const chunk = join(dir, 'chunk.json');
  writeFileSync(chunk, JSON.stringify({ nodes: [{ id: 'new', file_type: 'document', source_file: 'Notes/new.md' }],
    edges: [], hyperedges: [], reconcile: true, archived: { [filename]: 'a'.repeat(64) } }));
  const run = () => spawnSync('python3', ['-BS', script, chunk, graph], {
    env: { ...process.env, PYTHONPATH: `${dir}:${join(dir, 'lib')}` }, encoding: 'utf8', timeout: 5000,
  });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(graph)).nodes.map(n => n.source_file).sort(), ['Notes/new.md']);

  // The deletion has been promoted. A later archive reuses the filename,
  // but no frozen candidate authorizes this unrelated batch to move it.
  const { createHash } = await import('node:crypto');
  const content = Buffer.from('Different capture');
  const sha256 = createHash('sha256').update(content).digest('hex');
  writeFileSync(join(dir, 'Raw/Sessions/Archive.md'), buildSessionArchive([
    { filename, date: '2026-01-01', content, bytes: content.length, sha256 },
  ]));
  for (const archived of [undefined, { '2026-01-02T00-00-00Z-other.md': sha256 }]) {
    writeFileSync(chunk, JSON.stringify({ nodes: [{ id: 'later', file_type: 'document', source_file: 'Notes/later.md' }],
      edges: [], hyperedges: [], archived }));
    const later = run();
    assert.equal(later.status, 0, later.stderr);
    assert.equal(JSON.parse(readFileSync(graph)).nodes.find(n => n.id === 'old'), undefined);
  }
});
