// REQ-MEM-009: vault-extract cumulative merge pipeline.
//
// Behavioral cases execute merge-vault-graph.py against persisted and
// semantic extraction inputs without touching a derived or global graph.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { substituteGraphEngine } from '../__fixtures__/vault-graph-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VAULT_DIR = path.join(__dirname, '..', '..', 'preseed', 'agents', 'claude', 'plugins', 'codeflare-vault', 'scripts');
const SCRIPT = path.join(VAULT_DIR, 'merge-vault-graph.py');
test('REQ-MEM-009 AC1/AC2: successive merges preserve prior nodes and deduplicate IDs', () => {
  const code = `
import json, runpy
module = runpy.run_path(${JSON.stringify(SCRIPT)}, run_name='merge_contract_test')
empty = {'nodes': [], 'links': []}
first_chunk = {
  'nodes': [{'id': 'document', 'label': 'first'}],
  'links': [],
}
second_chunk = {
  'nodes': [
    {'id': 'document', 'label': 'replacement'},
    {'id': 'concept', 'label': 'new'},
  ],
  'links': [],
}
first = module['merge_node_link_evidence'](empty, first_chunk)
second = module['merge_node_link_evidence'](first, second_chunk)
print(json.dumps(second, sort_keys=True))
`;
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).nodes, [
    { id: 'document', label: 'first' },
    { id: 'concept', label: 'new' },
  ]);
});

test('REQ-MEM-009 AC3: edge evidence is keyed by semantic tuple', () => {
  const code = `
import json, runpy
module = runpy.run_path(${JSON.stringify(SCRIPT)}, run_name='merge_contract_test')
duplicated = {
  'nodes': [],
  'links': [
    {'source': 'document', 'target': 'concept', 'relation': 'references', 'source_file': '/note.md'},
    {'source': 'document', 'target': 'concept', 'relation': 'references', 'source_file': '/note.md'},
  ],
}
persisted = {
  'nodes': [{'id': 'document'}, {'id': 'concept'}],
  'links': [
    {'source': 'document', 'target': 'concept', 'relation': 'mentions', 'source_file': '/new.md'},
  ],
}
prior = {
  'links': [
    {'source': 'document', 'target': 'concept', 'relation': 'references', 'source_file': '/prior.md'},
  ],
}
print(json.dumps({
  'deduplicated': module['dedupe_node_link_edges'](duplicated),
  'merged': module['merge_node_link_evidence'](persisted, prior, duplicated),
}, sort_keys=True))
`;
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.deduplicated.links, [
    { source: 'document', target: 'concept', relation: 'references', source_file: '/note.md' },
  ]);
  assert.deepEqual(output.merged.links, [
    { source: 'document', target: 'concept', relation: 'mentions', source_file: '/new.md' },
    { source: 'document', target: 'concept', relation: 'references', source_file: '/prior.md' },
    { source: 'document', target: 'concept', relation: 'references', source_file: '/note.md' },
  ]);
});

test('REQ-MEM-009: semantic merges preserve separate historical archive evidence', () => {
  const code = `
import json, runpy
merge = runpy.run_path(${JSON.stringify(SCRIPT)})['merge_node_link_evidence']
edge = {'source': 'a', 'target': 'b', 'relation': 'references', 'source_file': '/Vault/Raw/Sessions/Archive.md'}
prior = {'nodes': [], 'links': [dict(edge, source_location=where) for where in ('archive:a.md', 'archive:b.md')]}
print(json.dumps(merge(prior, prior)))
`;
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).links.map(edge => edge.source_location), ['archive:a.md', 'archive:b.md']);
});

test('REQ-MEM-009 AC4: malformed edge entries are ignored without crashing', () => {
  const code = `
import json, runpy
module = runpy.run_path(${JSON.stringify(SCRIPT)}, run_name='merge_contract_test')
persisted = {'nodes': [{'id': 'document'}, {'id': 'concept'}], 'links': []}
missing_edges = {'nodes': [], 'links': None}
malformed_prior = {
  'nodes': [],
  'links': [
    {'source': ['document'], 'target': 'concept', 'relation': 'mentions', 'source_file': '/bad.md'},
    {'source': 'document', 'target': {'id': 'concept'}, 'relation': 'mentions', 'source_file': '/bad.md'},
  ],
}
new = {
  'links': [
    {'source': 'document', 'target': 'concept', 'relation': 'mentions', 'source_file': '/new.md'},
  ],
}
print(json.dumps(module['merge_node_link_evidence'](persisted, missing_edges, malformed_prior, new), sort_keys=True))
`;
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).links, [
    { source: 'document', target: 'concept', relation: 'mentions', source_file: '/new.md' },
  ]);
});

test('REQ-MEM-009: semantic extraction initializes a missing graph but preserves a corrupt graph for retry', () => {
  for (const [name, persisted] of [
    ['missing', null], ['corrupt', '{not-json'], ['missing-links', '{"nodes":[]}'], ['invalid-links', '{"nodes":[],"links":null}'],
  ]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `vault-merge-${name}-`));
    const chunkPath = path.join(directory, 'chunk.json');
    const vaultPath = path.join(directory, 'vault-graph.json');
    const outPath = path.join(directory, 'graph.json');

    try {
      fs.writeFileSync(chunkPath, JSON.stringify({ nodes: [{ id: 'new', label: 'New', file_type: 'document', source_file: '/Vault/Notes/new.md' }], edges: [], hyperedges: [] }));
      if (persisted !== null) fs.writeFileSync(vaultPath, persisted);
      substituteGraphEngine(directory);
      const result = spawnSync('python3', ['-BS', SCRIPT, chunkPath, vaultPath], {
        env: { ...process.env, PYTHONPATH: `${directory}:${path.join(directory, 'lib')}` }, encoding: 'utf8', timeout: 5_000,
      });
      assert.equal(fs.existsSync(outPath), false);
      if (persisted !== null) {
        assert.notEqual(result.status, 0);
        assert.equal(fs.readFileSync(vaultPath, 'utf8'), persisted);
        continue;
      }
      assert.equal(result.status, 0, `${name}: ${result.stderr}`);
      const persistedGraph = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      assert.deepEqual(persistedGraph.nodes.map((node) => node.id), ['new'], name);
      assert.deepEqual(persistedGraph.links, [], name);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('REQ-MEM-009: the Pi-local merge-vault-graph.py is byte-identical to the Claude copy (path-agnostic, no drift)', () => {
  // Pi reaches nothing in .claude: it ships its own copy under preseed/agents/pi/scripts/,
  // registered in the Pi manifest and deployed to /home/user/.pi/agent/scripts/. The script
  // is path-agnostic, so the copy must stay
  // byte-identical to the Claude one or the two runtimes silently diverge.
  const PI_SCRIPT = path.join(__dirname, '..', '..', 'preseed', 'agents', 'pi', 'scripts', 'merge-vault-graph.py');
  assert.ok(fs.existsSync(PI_SCRIPT), 'Pi merge-vault-graph.py must be preseeded under preseed/agents/pi/scripts/');
  assert.equal(
    fs.readFileSync(PI_SCRIPT, 'utf8'),
    fs.readFileSync(SCRIPT, 'utf8'),
    'Pi and Claude merge-vault-graph.py must stay byte-identical',
  );
});

test('REQ-MEM-009: a new record cannot mask invalid saved provenance after preflight', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-provenance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const graph = path.join(dir, 'vault-graph.json');
  const chunk = path.join(dir, 'chunk.json');
  const code = { id: 'function_1', file_type: 'code', source_file: 'Notes/code.md' };
  fs.writeFileSync(chunk, JSON.stringify({ nodes: [code], edges: [], hyperedges: [] }));
  substituteGraphEngine(dir);
  const run = (...args) => spawnSync('python3', ['-BS', SCRIPT, ...args], {
    env: { ...process.env, PYTHONPATH: `${dir}:${path.join(dir, 'lib')}` }, encoding: 'utf8', timeout: 5000,
  });
  const audit = run('--audit', graph);
  assert.equal(audit.status, 0, audit.stderr);
  assert.equal(fs.existsSync(graph), false);
  const prior = JSON.stringify({ nodes: [{ ...code, source_file: null }], links: [] });
  fs.writeFileSync(graph, prior);
  const result = run(chunk, graph);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /function_1/);
  assert.equal(fs.readFileSync(graph, 'utf8'), prior);
  const link = path.join(dir, 'alias');
  fs.symlinkSync(dir, link);
  assert.notEqual(run('--audit', path.join(link, 'vault-graph.json')).status, 0);
  assert.notEqual(run('--audit', path.join(dir, 'graph.json')).status, 0);
});
