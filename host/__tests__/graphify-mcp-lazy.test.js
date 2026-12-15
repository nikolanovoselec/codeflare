// REQ-AGENT-023 AC2/AC4: exercise the owned wrapper through real upstream
// Graphify's public MCP stdio boundary. No graph extraction or external API calls.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, symlinkSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const wrapper = resolve(here, '../../preseed/agents/claude/plugins/graphify/scripts/graphify-mcp-lazy.py');

function graph(prefix, { parallel = false, community = 0 } = {}) {
  const ids = ['Caller', 'Middle', 'Leaf'].map(label => `${prefix}${label}`);
  const link = (source, target, relation) => ({ source, target, relation,
    confidence: 'EXTRACTED', _src: source, _tgt: target });
  return {
    directed: true,
    // Upstream repairs parallel links even when older writers serialized false.
    multigraph: false,
    graph: {},
    nodes: ids.map(id => ({ id, label: id, source_file: `${prefix}.py`,
      file_type: 'code', community, community_name: `${prefix} community` })),
    links: [link(ids[0], ids[1], 'calls'), link(ids[1], ids[2], 'calls'),
      ...(parallel ? [link(ids[0], ids[1], 'references')] : [])],
  };
}

const helper = resolve(here, '../../scripts/query_graph.py');
const python = process.env.GRAPHIFY_TEST_PYTHON || '/root/.local/share/uv/tools/graphifyy/bin/python';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'graphify-mcp-'));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const sentinel = join(root, 'active-cwd');
  const globalGraph = join(root, '.graphify', 'global-graph.json');
  const vault = join(root, 'Vault');
  const vaultGraph = join(vault, 'graphify-out', 'vault-graph.json');
  const access = join(root, 'access');
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const nominal = join(root, 'nominal', 'graph.json');
  let generation = 0;
  function publish(path, data, mtime = 2_000_000_000 + generation++) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.new`, JSON.stringify(data));
    utimesSync(`${path}.new`, mtime, mtime);
    renameSync(`${path}.new`, path);
    return path;
  }
  function repo(name) {
    const path = join(workspace, name);
    mkdirSync(join(path, '.git'), { recursive: true });
    mkdirSync(join(path, 'nested', 'deeper'), { recursive: true });
    writeFileSync(join(path, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    return { path, graph: join(path, 'graphify-out', 'graph.json'), nested: join(path, 'nested', 'deeper') };
  }
  return { root, workspace, sentinel, globalGraph, nominal, publish, repo, vault, vaultGraph, access, scratch,
    select: path => writeFileSync(sentinel, path),
    dispose: () => rmSync(root, { recursive: true, force: true }) };
}

async function client(f, cwd = f.root, mergeWorker = '', budgetTest = false) {
  // Audit graph reads and permit only the isolated temporary join. Neither
  // discovery nor queries can invoke a publisher. Keep stdout exclusively MCP.
  const audit = `
import importlib.util, os, runpy, sys, time
# Consume 59 seconds at checkout resolution, after request entry but before
# merge. Only the test process runs with an accelerated monotonic clock.
offset = 0
if os.environ['TEST_REQUEST_BUDGET']:
    clock = time.monotonic
    time.monotonic = lambda: clock() + offset
# Only remap the image-owned helper location; execute its real implementation.
location = importlib.util.spec_from_file_location
def remap(name, path=None, *args, **kwargs):
    if str(path) == '/opt/codeflare/scripts/query_graph.py':
        path = os.environ['IMAGE_QUERY_HELPER']
    return location(name, path, *args, **kwargs)
importlib.util.spec_from_file_location = remap
paths = {os.environ['GRAPHIFY_SENTINEL'], os.environ['GRAPHIFY_GLOBAL_GRAPH'], sys.argv[2]}
def audit(event, args):
    global offset
    if event == 'open' and args[0] == os.environ['GRAPHIFY_SENTINEL']:
        offset = 59
    if event == 'subprocess.Popen':
        if args[1][:5] != [sys.executable, '-I', '-m', 'graphify', 'merge-graphs']:
            raise RuntimeError('MCP must not launch graph maintenance')
        with open(os.environ['ACCESS_LOG'], 'a') as log:
            for path in args[1][5:]:
                print(os.getpriority(os.PRIO_PROCESS, 0), path, file=log)
    if event == 'open' and (args[0] in paths or '/graphify-out/' in str(args[0])):
        with open(os.environ['ACCESS_LOG'], 'a') as log:
            print(os.getpriority(os.PRIO_PROCESS, 0), args[0], file=log)
if os.environ['TEST_MERGE_WORKER']:
    sys.executable = os.environ['TEST_MERGE_WORKER']
sys.addaudithook(audit)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
`;
  const child = spawn(python, ['-u', '-c', audit, wrapper, f.nominal], {
    cwd,
    env: { HOME: f.root, PYTHONPATH: '', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8',
      PYTHONDONTWRITEBYTECODE: '1', TMPDIR: f.scratch, IMAGE_QUERY_HELPER: helper, TEST_MERGE_WORKER: mergeWorker,
      TEST_REQUEST_BUDGET: budgetTest ? '1' : '', GRAPHIFY_PYTHON: python,
      GRAPHIFY_NO_AUTO_REFRESH: '1', ACCESS_LOG: f.access,
      CODEFLARE_WORKSPACE: f.workspace, GRAPHIFY_SENTINEL: f.sentinel,
      GRAPHIFY_GLOBAL_GRAPH: f.globalGraph, GRAPHIFY_QUERY_LOG: join(f.root, 'query.log') },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let sequence = 0;
  let diagnostics = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { diagnostics = (diagnostics + text).slice(-8000); });
  const lines = createInterface({ input: child.stdout });
  function fail(error) {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  }
  child.on('error', fail);
  child.on('exit', (code, signal) => fail(new Error(`Graphify exited (${code ?? signal}): ${diagnostics}`)));
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { fail(new Error(`Non-MCP stdout: ${line}`)); return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  function request(method, params, timeout = 15_000) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out: ${diagnostics}`)); }, timeout);
      pending.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
  }
  async function close() {
    lines.close();
    fail(new Error('MCP fixture closed'));
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      child.kill('SIGTERM');
    });
  }
  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {},
      clientInfo: { name: 'codeflare-compatibility-test', version: '1.0.0' } });
    send({ method: 'notifications/initialized' });
  } catch (error) { await close(); throw error; }
  return {
    close, request,
    startTool(name) {
      const id = ++sequence;
      send({ id, method: 'tools/call', params: { name, arguments: {} } });
      return () => send({ method: 'notifications/cancelled', params: { requestId: id } });
    },
    async tool(name, args = {}, timeout = 15_000) {
      const result = await request('tools/call', { name, arguments: args }, timeout);
      const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
      assert.notEqual(result.isError, true, text);
      assert.doesNotMatch(text, /^Error executing /, text);
      return text;
    },
  };
}

// The very next request must see each change; no watcher or retry loop.
async function expectTool(mcp, name, args, expected) {
  assert.match(await mcp.tool(name, args), expected);
}

for (const parallel of [false, true]) {
  it(`REQ-AGENT-023: AC2 preserves ${parallel ? 'parallel' : 'single'} relations and directed answers through Claude MCP`, async () => {
    const f = fixture();
    let mcp;
    try {
      const selected = f.repo('selected');
      f.publish(selected.graph, graph('Proof', { parallel }));
      f.select(selected.nested);
      // Existing nominal path isolates relation semantics from graphless startup.
      f.publish(f.nominal, graph('Nominal'));
      mcp = await client(f);
      const neighbors = await mcp.tool('get_neighbors', { node_id: 'ProofCaller', token_budget: 4000 });
      assert.match(neighbors, /ProofMiddle/);
      assert.match(neighbors, /calls/);
      if (parallel) assert.match(neighbors, /references/);
      const query = await mcp.tool('query_graph', { question: 'ProofLeaf', depth: 3, token_budget: 8000 });
      assert.match(query, /ProofCaller/);
      assert.match(query, /ProofLeaf/);
      assert.match(query, /EDGE ProofCaller --calls \[EXTRACTED\]--> ProofMiddle/);
      if (parallel) assert.match(query, /EDGE ProofCaller --references \[EXTRACTED\]--> ProofMiddle/);
      // An incoming leaf must not make the directed route reversible.
      const path = await mcp.tool('shortest_path', { source: 'ProofCaller', target: 'ProofLeaf' });
      assert.match(path, /Shortest path \(2 hops\)/);
      assert.match(path, /--calls(?:\/references)? \[EXTRACTED\]--> ProofMiddle/);
      if (parallel) assert.match(path, /references/);
      const reverse = await mcp.tool('shortest_path', { source: 'ProofLeaf', target: 'ProofCaller' });
      assert.match(reverse, /No directed path/);
      const undirected = await mcp.tool('shortest_path', { source: 'ProofLeaf', target: 'ProofCaller', undirected: true });
      assert.match(undirected, /Shortest path \(2 hops\)/);
      assert.match(undirected, /<--calls/);
      const stats = await mcp.tool('graph_stats');
      assert.match(stats, /Nodes: 3\n/);
      assert.match(stats, new RegExp(`Edges: ${parallel ? 3 : 2}\\n`));
    } finally { if (mcp) await mcp.close(); f.dispose(); }
  });
}

it('REQ-AGENT-023: AC4 starts graphless and rebinds fresh query contexts without restarting MCP', async () => {
  const f = fixture();
  let mcp;
  try {
    const first = f.repo('first');
    const second = f.repo('second');
    const empty = f.repo('empty');
    mcp = await client(f);
    assert.match(await mcp.tool('graph_stats'), /Nodes: 0\nEdges: 0\n/);

    f.select(first.nested);
    f.publish(first.graph, graph('Before', { community: 1 }), 2_000_000_001);
    await expectTool(mcp, 'get_node', { node_id: 'BeforeCaller' }, /Node: BeforeCaller/);
    assert.match(await mcp.tool('query_graph', { question: 'BeforeLeaf', token_budget: 8000 }), /BeforeCaller/);
    assert.match(await mcp.tool('shortest_path', { source: 'BeforeCaller', target: 'BeforeLeaf' }), /2 hops/);
    assert.match(await mcp.tool('get_community', { community_id: 1 }), /BeforeCaller/);

    f.publish(first.graph, graph('After', { community: 2 }), 2_000_000_002);
    await expectTool(mcp, 'get_node', { node_id: 'AfterCaller' }, /Node: AfterCaller/);
    assert.doesNotMatch(await mcp.tool('query_graph', { question: 'AfterLeaf', token_budget: 8000 }), /Before/);
    assert.match(await mcp.tool('shortest_path', { source: 'AfterCaller', target: 'AfterLeaf' }), /2 hops/);
    assert.match(await mcp.tool('get_community', { community_id: 2 }), /AfterCaller/);
    assert.match(await mcp.tool('get_community', { community_id: 1 }), /not found/);

    // Equal mtimes on different paths must still rebind complete query contexts.
    f.publish(second.graph, graph('Other', { community: 3 }), 2_000_000_002);
    f.select(second.nested);
    await expectTool(mcp, 'get_node', { node_id: 'OtherCaller' }, /Node: OtherCaller/);
    assert.match(await mcp.tool('get_community', { community_id: 3 }), /OtherLeaf/);
    f.select(empty.nested);
    await expectTool(mcp, 'graph_stats', {}, /Nodes: 0\nEdges: 0\n/);
    assert.match(await mcp.tool('get_node', { node_id: 'OtherCaller' }), /No node matching/);
    assert.match(await mcp.tool('get_community', { community_id: 3 }), /not found/);

    // A missing hint cannot authorize reading an unrelated fresh checkout.
    rmSync(f.sentinel);
    f.publish(second.graph, graph('Freshest'), 2_000_000_004);
    await expectTool(mcp, 'graph_stats', {}, /Nodes: 0\nEdges: 0\n/);
    f.select(first.nested);
    f.publish(f.globalGraph, graph('Unified'));
    await expectTool(mcp, 'get_node', { node_id: 'AfterCaller' }, /Node: AfterCaller/);
    assert.doesNotMatch(readFileSync(f.access, 'utf8'), /global-graph/);
    rmSync(first.graph);
    await expectTool(mcp, 'graph_stats', {}, /Nodes: 0\nEdges: 0\n/);
  } finally { if (mcp) await mcp.close(); f.dispose(); }
});

it('REQ-AGENT-023: initialize and discovery leave graphs untouched; MCP joins only the selected repo and canonical Vault on demand', async t => {
  const f = fixture();
  t.after(f.dispose);
  const selected = f.repo('one/same');
  const other = f.repo('two/same');
  const empty = f.repo('empty');
  rmSync(join(other.path, '.git'), { recursive: true });
  writeFileSync(join(other.path, '.git'), 'gitdir: ../worktrees/same\n');
  f.publish(selected.graph, graph('Selected'));
  f.publish(other.graph, graph('Other'));
  f.publish(f.globalGraph, graph('Retired'));
  f.publish(f.nominal, graph('Nominal'));
  f.publish(f.vaultGraph, graph('Vault'));
  const preview = f.publish(join(f.vault, 'graphify-out', 'graph.json'), graph('Preview'));
  const inputs = [selected.graph, other.graph, f.globalGraph, f.vaultGraph, preview];
  const snapshot = () => inputs.map(path => readFileSync(path, 'utf8'));
  const before = snapshot();
  f.select(selected.nested);
  const mcp = await client(f);
  try {
    assert.ok((await mcp.request('tools/list', {})).tools.some(tool => tool.name === 'graph_stats'));
    await mcp.request('resources/list', {});
    assert.equal(existsSync(f.access), false, 'discovery opened the hint or graph data');
    await expectTool(mcp, 'graph_stats', {}, /Nodes: 6\n/);
    await expectTool(mcp, 'get_node', { node_id: 'SelectedCaller' }, /Node: SelectedCaller/);
    await expectTool(mcp, 'get_node', { node_id: 'VaultCaller' }, /Node: VaultCaller/);
    const first = readFileSync(f.access, 'utf8');
    assert.ok(first.includes(`19 ${selected.graph}`), first);
    assert.ok(first.includes(`19 ${f.vaultGraph}`), first);
    assert.ok(!first.includes(other.graph));
    await expectTool(mcp, 'get_node', { node_id: 'OtherCaller', project_path: other.nested }, /Node: OtherCaller/);
    await expectTool(mcp, 'get_node', { node_id: 'SelectedCaller', project_path: other.path }, /No node matching/);
    await expectTool(mcp, 'get_node', { node_id: 'VaultCaller', project_path: f.vault }, /Node: VaultCaller/);
    await expectTool(mcp, 'graph_stats', { project_path: f.vault }, /Nodes: 3\n/);
    await expectTool(mcp, 'graph_stats', { project_path: empty.path }, /Nodes: 3\n/);
    await expectTool(mcp, 'query_graph', { question: 'SelectedLeaf' }, /SelectedCaller/);
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(readdirSync(f.scratch), []);
    assert.deepEqual(readdirSync(dirname(f.globalGraph)), ['global-graph.json']);
    assert.deepEqual(readdirSync(dirname(selected.graph)), ['graph.json']);
    assert.deepEqual(readdirSync(dirname(f.vaultGraph)).sort(), ['graph.json', 'vault-graph.json']);
    assert.ok(!existsSync(join(f.root, 'query.log')));
    const access = readFileSync(f.access, 'utf8');
    for (const forbidden of [f.globalGraph, preview, f.nominal]) assert.ok(!access.includes(forbidden), access);
    f.select(empty.nested);
    await expectTool(mcp, 'get_node', { node_id: 'SelectedCaller' }, /No node matching/);
    await expectTool(mcp, 'get_node', { node_id: 'VaultCaller' }, /Node: VaultCaller/);
    rmSync(f.vaultGraph);
    await expectTool(mcp, 'graph_stats', { project_path: f.vault }, /Nodes: 0\nEdges: 0\n/);
    mkdirSync(dirname(empty.graph));
    symlinkSync(f.globalGraph, empty.graph);
    await expectTool(mcp, 'graph_stats', { project_path: empty.path }, /Nodes: 0\nEdges: 0\n/);
    assert.doesNotMatch(readFileSync(f.access, 'utf8'), /global-graph/);
  } finally { await mcp.close(); }
});

async function waitFor(predicate, message) {
  const until = Date.now() + 4000;
  while (!predicate()) {
    if (Date.now() >= until) assert.fail(message);
    await delay(25);
  }
}

// Hold the external merge until the test releases that checkout, then run
// the real engine. PID and private directory identify each request independently.
async function heldJoins(t, budgetTest = false) {
  const f = fixture();
  const selected = f.repo('selected');
  f.publish(selected.graph, graph('Selected'));
  f.publish(f.vaultGraph, graph('Vault'));
  f.select(selected.path);
  const worker = join(f.root, 'hold-merge');
  writeFileSync(worker, `#!/usr/bin/python3
import json, os, sys, time
from pathlib import Path
repo = Path(sys.argv[6]).parents[1]
marker = repo / 'started'
marker.with_suffix('.tmp').write_text(json.dumps({'pid': os.getpid(), 'scratch': os.getcwd()}))
marker.with_suffix('.tmp').rename(marker)
end = time.monotonic() + 15
while not (repo / 'release').exists():
    if time.monotonic() >= end: sys.exit(1)
    time.sleep(0.025)
python = os.environ['GRAPHIFY_PYTHON']
os.execv(python, [python, *sys.argv[1:]])
`, { mode: 0o755 });
  const mcp = await client(f, f.root, worker, budgetTest);
  const workers = [];
  t.after(async () => {
    for (const { pid, scratch } of workers) {
      if (existsSync(scratch)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already reaped */ } }
    }
    await mcp.close();
    f.dispose();
  });
  async function started(repo) {
    const path = join(repo.path, 'started');
    await waitFor(() => existsSync(path), 'merge did not start');
    const info = JSON.parse(readFileSync(path, 'utf8'));
    assert.ok(info.pid > 1);
    assert.equal(dirname(info.scratch), f.scratch);
    workers.push(info);
    return info;
  }
  return { f, mcp, selected, started };
}

it('REQ-VAULT-004: cancelling one overlapping Claude MCP join reaps only its own worker and scratch', async t => {
  const { f, mcp, selected, started } = await heldJoins(t);
  const other = f.repo('other');
  f.publish(other.graph, graph('Other'));
  const cancel = mcp.startTool('graph_stats');
  const first = await started(selected);
  async function cancelWhileOverlapping() {
    const second = await started(other);
    assert.notEqual(first.scratch, second.scratch);
    cancel();
    await waitFor(() => !existsSync(`/proc/${first.pid}`) && !existsSync(first.scratch),
      'cancelled MCP join left a worker or private view behind');
    assert.ok(existsSync(`/proc/${second.pid}`) && existsSync(second.scratch));
    writeFileSync(join(other.path, 'release'), '');
    return second;
  }
  const [second] = await Promise.all([
    cancelWhileOverlapping(),
    expectTool(mcp, 'get_node', { node_id: 'OtherCaller', project_path: other.path }, /Node: OtherCaller/),
  ]);
  assert.equal(existsSync(`/proc/${second.pid}`), false);
  assert.deepEqual(readdirSync(f.scratch), []);
  await expectTool(mcp, 'graph_stats', { project_path: f.vault }, /Nodes: 3\n/);
});

it('REQ-VAULT-004: Claude MCP charges checkout time to the merge deadline and reaps on expiry', async t => {
  const { f, mcp, selected, started } = await heldJoins(t, true);
  const expired = assert.rejects(mcp.tool('graph_stats', {}, 5000), /deadline/i);
  const [worker] = await Promise.all([started(selected), expired]);
  assert.equal(existsSync(`/proc/${worker.pid}`), false);
  assert.deepEqual(readdirSync(f.scratch), []);
});
