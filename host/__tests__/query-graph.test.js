import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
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

for (const phase of ['merge-graphs', 'query']) {
  it(`REQ-VAULT-004: cancelling during ${phase} reaps the worker and removes the private join`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'graph-cancel-'));
    const repo = join(root, 'checkout');
    mkdirSync(join(repo, '.git'), { recursive: true });
    for (const [dir, name] of [[repo, 'graph.json'], [join(root, 'Vault'), 'vault-graph.json']]) {
      mkdirSync(join(dir, 'graphify-out'), { recursive: true });
      writeFileSync(join(dir, 'graphify-out', name), '{}');
    }
    // Replace the external CLI only. Hold the selected phase after creating the view.
    const worker = join(root, 'worker');
    writeFileSync(worker, `#!/usr/bin/env python3
import os, sys, time
from pathlib import Path
if 'merge-graphs' in sys.argv:
    Path(sys.argv[sys.argv.index('--out') + 1]).write_text('{}')
if os.environ['HOLD'] in sys.argv:
    print(os.getpid(), file=sys.stderr, flush=True)
    time.sleep(10)
`, { mode: 0o755 });
    const child = spawn('python3', ['-IB', '-c', `
import runpy, sys
sys.executable = sys.argv.pop(1)
sys.argv.pop(0)
runpy.run_path(sys.argv[0], run_name='__main__')
`, worker, helper, repo, 'query', 'topic'], {
      cwd: root, env: { ...process.env, HOME: root, TMPDIR: root, HOLD: phase }, timeout: 5000,
    });
    let pid;
    t.after(() => {
      child.kill();
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already reaped */ } }
      rmSync(root, { recursive: true, force: true });
    });
    const exited = once(child, 'exit');
    const [ready] = await once(child.stderr, 'data', { signal: AbortSignal.timeout(4000) });
    assert.match(String(ready), /^[1-9]\d+\s*$/);
    pid = Number(ready);
    assert.equal(readdirSync(root).length, 4, 'the two sources, worker and active scratch directory');
    child.kill('SIGTERM');
    await exited;
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    pid = undefined;
    assert.deepEqual(readdirSync(root).sort(), ['Vault', 'checkout', 'worker']);
  });
}
