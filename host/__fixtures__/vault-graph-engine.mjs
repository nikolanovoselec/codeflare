import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function substituteGraphEngine(root) {
  // Substitute the graph engine, not the merge, file or progress operations.
  writeFileSync(join(root, 'networkx.py'), `class DiGraph:
    def __init__(self, data=None): self.data = data or {'nodes': [], 'links': []}
    def number_of_nodes(self): return len(self.data['nodes'])
def node_link_graph(data, **kw): return DiGraph(data)
`);
  const lib = join(root, 'lib', 'graphify');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, '__init__.py'), '');
  writeFileSync(join(lib, 'cluster.py'), 'def cluster(g): return {}\n');
  writeFileSync(join(lib, 'export.py'), 'import json\ndef to_json(g, c, path, **kwargs): open(path,"w").write(json.dumps(g.data))\n');
  return join(lib, 'export.py');
}
