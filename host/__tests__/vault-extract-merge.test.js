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
  for (const [name, persisted] of [['missing', null], ['corrupt', '{not-json']]) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `vault-merge-${name}-`));
    const chunkPath = path.join(directory, 'chunk.json');
    const vaultPath = path.join(directory, 'vault-graph.json');
    const outPath = path.join(directory, 'graph.json');

    try {
      fs.writeFileSync(chunkPath, JSON.stringify({ nodes: [{ id: 'new', label: 'New', file_type: 'document', source_file: '/Vault/Notes/new.md' }], edges: [], hyperedges: [] }));
      if (persisted !== null) fs.writeFileSync(vaultPath, persisted);
      const code = `
import json, runpy, sys, types

class Graph:
    def __init__(self, blob=None):
        self.blob = blob or {'nodes': [], 'links': []}
    def is_directed(self):
        return True
    def to_directed(self):
        return self
    def number_of_nodes(self):
        return len(self.blob.get('nodes', []))

def compose(left, right):
    nodes = {}
    for item in left.blob.get('nodes', []) + right.blob.get('nodes', []):
        if isinstance(item, dict) and isinstance(item.get('id'), str):
            nodes.setdefault(item['id'], item)
    return Graph({'nodes': list(nodes.values()), 'links': left.blob.get('links', []) + right.blob.get('links', [])})

networkx = types.ModuleType('networkx')
networkx.DiGraph = Graph
networkx.node_link_graph = lambda blob, edges='edges': Graph(blob)
networkx.compose = compose
sys.modules['networkx'] = networkx

graphify = types.ModuleType('graphify')
graphify.__path__ = []
build = types.ModuleType('graphify.build')
build.build_from_json = lambda blob: Graph(blob)
cluster_module = types.ModuleType('graphify.cluster')
cluster_module.cluster = lambda graph: {}
export = types.ModuleType('graphify.export')
export.to_json = lambda graph, communities, output: open(output, 'w', encoding='utf-8').write(json.dumps(graph.blob))
sys.modules.update({'graphify': graphify, 'graphify.build': build, 'graphify.cluster': cluster_module, 'graphify.export': export})

sys.argv = [${JSON.stringify(SCRIPT)}, ${JSON.stringify(chunkPath)}, ${JSON.stringify(vaultPath)}]
runpy.run_path(${JSON.stringify(SCRIPT)}, run_name='__main__')
`;
      const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', timeout: 5_000 });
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
