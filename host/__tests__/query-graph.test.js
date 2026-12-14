import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const python = process.env.GRAPHIFY_TEST_PYTHON || '/root/.local/share/uv/tools/graphifyy/bin/python';
const helper = fileURLToPath(new URL('../../scripts/query_graph.py', import.meta.url));
it('REQ-VAULT-004: join only Vault and the selected checkout without publishing or modifying either', t => {
  const root = mkdtempSync(join(tmpdir(), 'graph-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sources = new Map();
  function seed(name, label) {
    const dir = join(root, name);
    mkdirSync(join(dir, 'graphify-out'), { recursive: true });
    if (name !== 'Vault') mkdirSync(join(dir, '.git'));
    const graph = join(dir, 'graphify-out', name === 'Vault' ? 'vault-graph.json' : 'graph.json');
    const data = JSON.stringify({ directed: true, multigraph: false, graph: {},
      nodes: [{ id: 'item', label, file_type: 'code', source_file: `${label}.py` }], links: [] });
    writeFileSync(graph, data);
    sources.set(graph, data);
    return dir;
  }
  const vault = seed('Vault', 'Knowledge');
  const first = seed('one/project', 'First');
  const next = seed('two/project', 'Next');
  const result = spawnSync(python, ['-IB', '-c', `
import json, sys, importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location('query_graph', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
vault, first, second = map(Path, sys.argv[2:])
for repo in (first, second, None):
    with module.query_graph(repo, vault) as path:
        print(json.dumps(sorted(node['label'] for node in json.loads(path.read_text())['nodes'])))
    if repo: assert not path.exists()
`, helper, vault, first, next], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: root }, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line)), [['First', 'Knowledge'], ['Knowledge', 'Next'], ['Knowledge']]);
  for (const [file, bytes] of sources) assert.equal(readFileSync(file, 'utf8'), bytes);
  assert.equal(readdirSync(root).includes('.graphify'), false);
});
