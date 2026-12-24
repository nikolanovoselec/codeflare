import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const helper = new URL('../../preseed/agents/pi/scripts/vault-extraction-evidence.mjs', import.meta.url);
const prompt = fileURLToPath(new URL('../../preseed/agents/pi/prompts/vault-extract-prompt.md', import.meta.url));
const requestId = '12345678-1234-4234-8234-123456789abc';

async function fixture(t) {
  const { runVaultEvidence } = await import(helper.href);
  const dir = mkdtempSync(join(tmpdir(), 'vault-extraction-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vaultRoot = join(dir, 'Vault');
  mkdirSync(join(vaultRoot, 'graphify-out'), { recursive: true });
  const vars = join(dir, 'request.json');
  let output;
  const run = (args, chunk) => {
    output = '';
    runVaultEvidence(args, { vaultRoot, tempRoot: dir, emit: (value) => { output += value; }, chunk: () => chunk });
    return output;
  };
  const start = (changedFiles, id = requestId) => {
    writeFileSync(vars, JSON.stringify({
      version: 1, requestId, stagedManifestHash: 'a'.repeat(64), changedFiles,
      ownerSessionId: 'root_session', createdAt: 0,
    }));
    return run(['start', prompt, vars, id]);
  };
  return { vaultRoot, vars, run, start, output: () => output,
    workChunk: join(vaultRoot, 'graphify-out', `.graphify_chunk_${requestId}.json.work`) };
}

function decodePage(text) {
  assert.ok(Buffer.byteLength(text) < 51_200);
  assert.ok(text.split('\n').length < 2_000);
  const start = /^VAULT EVIDENCE (\d)\/(\d) ([a-f0-9]{64})\n/m.exec(text);
  assert.ok(start, 'page start and receipt');
  const [header, number, total, receipt] = start;
  const records = [];
  const body = Buffer.from(text.slice(start.index + header.length));
  let offset = 0;
  while (body.subarray(offset, offset + 5).toString() === 'FILE ') {
    const headerEnd = body.indexOf(10, offset);
    const record = JSON.parse(body.subarray(offset + 5, headerEnd).toString());
    const contentEnd = headerEnd + 1 + Number(record.bytes);
    const payload = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(body.subarray(headerEnd + 1, contentEnd));
    assert.equal(body[contentEnd], 10);
    let decoded = '';
    for (let i = 0; i < payload.length; i++) {
      const char = payload[i];
      decoded += char === record.escape ? payload[++i] : char === record.newline ? '\n' : char;
    }
    records.push({ ...record, decoded });
    offset = contentEnd + 1;
  }
  assert.equal(body.subarray(offset).toString(), `VAULT END ${number}/${total}\n`);
  return { records, receipt, number: Number(number), total: Number(total) };
}

function extractionChunk(paths) {
  return JSON.stringify({
    nodes: paths.map((path, i) => ({
      id: `doc-${i}`, label: path, file_type: 'document', source_file: path,
      source_location: null, source_url: null, captured_at: null, author: null, contributor: null,
    })), edges: [], hyperedges: [], input_tokens: 0, output_tokens: 0,
  });
}

function workerGraph(file) {
  const graph = JSON.parse(extractionChunk([file]));
  graph.nodes.push({ ...graph.nodes[0], id: 'topic', file_type: 'concept', source_file: null });
  graph.edges.push({ source: 'doc-0', target: 'topic', relation: 'contains', confidence: 'EXTRACTED',
    confidence_score: 1, source_file: file, source_location: null, weight: 1 });
  return graph;
}

test('REQ-VAULT-038: prepare defaults only omitted mechanical fields and receipts stay strict', async t => {
  const { isGraphifyExtractionChunk } = await import(new URL('../extensions/memory-vault-helpers.ts', helper));
  for (const pattern of ['all nodes', 'mixed edges', 'concept only']) {
    const h = await fixture(t);
    const file = join(h.vaultRoot, 'note.md');
    writeFileSync(file, 'topic');
    const first = h.start([file]);
    const expected = workerGraph(file);
    if (pattern === 'mixed edges') {
      expected.nodes[0].author = 'Known author';
      expected.edges.push({ ...expected.edges[0], relation: 'references', source_location: 'line 1', weight: 0.5 });
    }
    const input = structuredClone(expected);
    for (const node of input.nodes) {
      if (pattern !== 'all nodes' && node.file_type !== 'concept') continue;
      for (const key of ['source_location', 'source_url', 'captured_at', 'author', 'contributor']) delete node[key];
    }
    if (pattern === 'mixed edges') {
      delete input.edges[0].source_location;
      delete input.edges[0].weight;
      assert.equal(isGraphifyExtractionChunk({ ...expected, edges: input.edges }), false);
    }
    assert.equal(isGraphifyExtractionChunk(input), false, pattern);
    h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(first)[1], decodePage(first).receipt], JSON.stringify(input));
    const saved = JSON.parse(readFileSync(h.workChunk));
    assert.deepEqual(saved, { ...expected, reconcile: true }, pattern);
    assert.equal(isGraphifyExtractionChunk(saved), true);
  }
});

test('REQ-VAULT-038: prepare accepts equivalent worker spellings without changing evidence', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'topic');
  const first = h.start([file]);
  const expected = workerGraph(file);
  Object.assign(expected.edges[0], { relation: 'conceptually_related_to', confidence: 'INFERRED', confidence_score: 0.8, weight: 0.5 });
  const input = structuredClone(expected);
  delete input.hyperedges;
  input.input_tokens = '0';
  input.nodes[0].file_type = ' Document ';
  input.nodes[1].label = '  Keep This  ';
  expected.nodes[1].label = input.nodes[1].label;
  Object.assign(input.edges[0], { relation: 'Conceptually related-to', confidence: ' inferred ', confidence_score: '0.80', weight: ' 0.5 ' });
  h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(first)[1], decodePage(first).receipt], JSON.stringify(input));
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), { ...expected, reconcile: true });
});

test('REQ-VAULT-038: preserve good relationships when one is malformed', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'topic');
  const first = h.start([file]);
  const args = ['prepare', /^VAULT SPOOL (.+)$/m.exec(first)[1], decodePage(first).receipt];
  const graph = workerGraph(file);
  const bad = { ...graph.edges[0], relation: 'secret-invalid' };
  const prepare = (...extra) => h.run(args, JSON.stringify({ ...graph, edges: [...graph.edges, ...extra] }));
  assert.throws(() => prepare({ ...bad, source_file: 'foreign.md' }), /provenance/);
  assert.throws(() => prepare(bad, bad), /relation/);
  assert.equal(existsSync(h.workChunk), false);
  const warning = prepare(bad);
  assert.match(warning, /Skipped.*edges\[1\]\.relation/);
  assert.doesNotMatch(warning, /secret/);
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), { ...graph, reconcile: true });
});

test('REQ-VAULT-038: invalid worker fields are redacted and rejected before writing', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'private-note.md');
  writeFileSync(file, 'private content');
  const first = h.start([file]);
  const args = ['prepare', /^VAULT SPOOL (.+)$/m.exec(first)[1], decodePage(first).receipt];
  const reject = (raw, pattern) => {
    assert.throws(() => h.run(args, raw), error => {
      assert.doesNotMatch(error.message, /private|secret/);
      assert.match(error.message, pattern);
      return true;
    });
    assert.equal(existsSync(h.workChunk), false);
  };
  for (const weight of [null, 0, -1, 'secret', '0x10', '1 kg', false]) {
    const graph = workerGraph(file);
    graph.edges[0].weight = weight;
    reject(JSON.stringify(graph), /edges\[0\]\.weight: expected a positive number/);
  }
  for (const [group, index, field, value] of [
    ['nodes', 1, 'author', { secret: true }], ['nodes', 1, 'source_file', undefined],
    ['nodes', 0, 'label', undefined], ['edges', 0, 'source_location', 3],
    ['edges', 0, 'relation', 'secret'], ['edges', 0, 'confidence', undefined],
    ['edges', 0, 'confidence_score', 2], ['edges', 0, 'confidence_score', ''], ['edges', 0, 'source_file', 'private-outside.md'],
  ]) {
    const graph = workerGraph(file);
    delete graph.edges[0].weight;
    graph[group][index][field] = value;
    reject(JSON.stringify(graph), new RegExp(`${group}\\[${index}\\]\\.${field}:`));
  }
  const graph = workerGraph(file);
  graph.nodes.shift();
  delete graph.nodes[0].author;
  reject(JSON.stringify(graph), /coverage/);
  reject('secret invalid JSON', /JSON/);
});

test('REQ-VAULT-027: five Bash-sized pages losslessly deliver 226071 frozen bytes before commit', async (t) => {
  const h = await fixture(t);
  const files = new Map();
  for (let i = 0; i < 6; i++) {
    const path = join(h.vaultRoot, `${i} résumé.md`);
    const size = i === 5 ? 38286 : 37557;
    const pattern = i === 0 ? '\r\né\n😀\n\n' : `## Citation REQ-VAULT-027 ${i} ~^|! % 😀 `;
    const prefix = pattern.repeat(Math.floor(size / Buffer.byteLength(pattern)));
    const bytes = Buffer.from(prefix + 'x'.repeat(size - Buffer.byteLength(prefix)));
    writeFileSync(path, bytes);
    files.set(path, bytes);
  }
  assert.equal([...files.values()].reduce((sum, bytes) => sum + bytes.length, 0), 226071);
  const paths = [...files.keys()];
  const start = h.start(paths);
  assert.ok(start.startsWith(readFileSync(prompt, 'utf8')));
  const abandonedSpool = /^VAULT SPOOL (.+)$/m.exec(start)[1];
  const retry = h.start([...paths].reverse());
  const spool = /^VAULT SPOOL (.+)$/m.exec(retry)[1];
  assert.notEqual(spool, abandonedSpool);
  assert.equal(existsSync(abandonedSpool), false, 'retry discards unread private pages');
  assert.equal(retry.replace(/^VAULT SPOOL .+$/m, 'VAULT SPOOL'), start.replace(/^VAULT SPOOL .+$/m, 'VAULT SPOOL'));
  for (const path of files.keys()) rmSync(path);
  let page = decodePage(start);
  const received = new Map();
  assert.equal(page.total, 5);
  assert.throws(() => h.run(['prepare', spool, page.receipt], extractionChunk(paths)), /incomplete/i);
  assert.throws(() => h.run(['next', spool, '0'.repeat(64)]), /receipt/i);
  assert.equal(existsSync(h.workChunk), false);
  for (let count = 1; count <= 5; count++) {
    assert.equal(page.number, count);
    for (const record of page.records) {
      const previous = received.get(record.path) ?? '';
      assert.equal(record.offset, Buffer.byteLength(previous));
      received.set(record.path, previous + record.decoded);
    }
    if (count < 5) page = decodePage(h.run(['next', spool, page.receipt]));
  }
  assert.deepEqual([...received.keys()], paths);
  for (const [path, bytes] of files) assert.deepEqual(Buffer.from(received.get(path)), bytes);
  assert.throws(() => h.run(['prepare', spool, '0'.repeat(64)], extractionChunk(paths)), /receipt/i);
  assert.throws(() => h.run(['prepare', spool, page.receipt], '{"nodes":[]}'), /canonical/i);
  assert.throws(() => h.run(['prepare', spool, page.receipt], extractionChunk(paths.slice(1))), /coverage/i);
  const unlisted = join(h.vaultRoot, 'unlisted.md');
  const valid = JSON.parse(extractionChunk(paths));
  valid.nodes.push({ ...valid.nodes[0], id: 'concept-example', label: 'Example', file_type: 'concept', source_file: null });
  const foreign = { source_file: unlisted, confidence: 'EXTRACTED', confidence_score: 1 };
  for (const graph of [
    JSON.parse(extractionChunk([...paths, unlisted])),
    { ...valid, edges: [{ ...foreign, source: 'doc-0', target: 'doc-1', relation: 'contains', source_location: null, weight: 1 }] },
    { ...valid, hyperedges: [{ ...foreign, id: 'group', label: 'Group', relation: 'form', nodes: ['doc-0'] }] },
  ]) {
    assert.throws(() => h.run(['prepare', spool, page.receipt], JSON.stringify(graph)), /provenance/i);
    assert.equal(existsSync(h.workChunk), false);
  }
  h.run(['prepare', spool, page.receipt], JSON.stringify(valid));
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk, 'utf8')), { ...valid, reconcile: true });
  assert.equal(existsSync(spool), false);
});

test('REQ-VAULT-027: rejects incomplete or out-of-scope evidence before emitting any page', async (t) => {
  const h = await fixture(t);
  const path = join(h.vaultRoot, 'notes.md');
  // Below the raw five-page ceiling, but too large once prompt and framing are counted.
  writeFileSync(path, 'x'.repeat(251_000));
  assert.throws(() => h.start([path]), /five|budget/i);
  assert.equal(h.output(), '');
  writeFileSync(path, Buffer.from([0xc3, 0x28]));
  assert.throws(() => h.start([path]), /UTF-8/i);
  assert.equal(h.output(), '');
  assert.throws(() => h.start([path], '87654321-1234-4234-8234-123456789abc'), /snapshot/i);
  assert.throws(() => h.start([join(h.vaultRoot, 'Raw/Sessions/Archive.md')]), /snapshot/i);
  assert.throws(() => h.start([join(h.vaultRoot, 'missing.md')]), /ENOENT/i);
  assert.equal(h.output(), '');
  assert.equal(existsSync(h.workChunk), false);
  const noChanges = h.start([]);
  assert.match(noChanges, /VAULT EVIDENCE NO CHANGES\n$/);
  // The actual Bash entry point must not append a module warning after the footer.
  const cli = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', fileURLToPath(helper),
    'start', prompt, h.vars, requestId], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, '');
  assert.equal(cli.stdout, noChanges);
});

test('REQ-MEM-017: saved Markdown captures are evidence but archive and transient files remain excluded', async t => {
  const h = await fixture(t);
  const sessions = join(h.vaultRoot, 'Raw', 'Sessions');
  mkdirSync(sessions, { recursive: true });
  const capture = join(sessions, '2026-07-14T10-00-00+0200-sample.md');
  writeFileSync(capture, 'A saved capture');
  for (const file of ['Archive.md', 'capture.md.work', '.draft.md', 'private/note.md']) {
    assert.throws(() => h.start([join(sessions, file)]), /snapshot/i);
  }
  assert.equal(decodePage(h.start([capture])).records[0].decoded, 'A saved capture');
});

test('REQ-VAULT-038: failed audit retires unread pages and reports bounded IDs without changing the graph', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'private note'.repeat(5000));
  const first = h.start([file]);
  assert.equal(decodePage(first).total, 2);
  const spool = /^VAULT SPOOL (.+)$/m.exec(first)[1];
  const graph = join(h.vaultRoot, 'graphify-out', 'vault-graph.json');
  const concept = { id: 'topic', file_type: 'concept', source_file: null };
  const saved = JSON.stringify({
    nodes: [concept, ...Array.from({ length: 60 }, (_, i) => ({ id: `code_${i}`, file_type: 'code', label: 'private label', source_file: null })),
      { id: 'doc', file_type: 'document', source_file: ' ' }],
    links: [{ source: 'topic', target: 'topic', relation: 'references', source_file: '', also_seen: [{ source_file: null }] }],
    graph: { hyperedges: [{ id: 'group', source_file: 42 }] },
  });
  writeFileSync(graph, saved);
  rmSync(file); // the audit must fail before attempting to open a frozen input
  assert.throws(() => h.start([file], `${requestId}.1`), error => {
    assert.match(error.message, /node.*61.*code_0/);
    assert.match(error.message, /edge.*1.*topic/);
    assert.match(error.message, /observation.*1/);
    assert.match(error.message, /hyperedge.*1.*group/);
    assert.doesNotMatch(error.message, /private|code_59/);
    assert.ok(error.message.length < 2048);
    return true;
  });
  assert.equal(h.output(), '');
  assert.equal(readFileSync(graph, 'utf8'), saved);
  assert.equal(existsSync(spool), false);
  assert.equal(existsSync(join(h.vaultRoot, 'graphify-out', `.graphify_chunk_${requestId}.1.json.work`)), false);
  assert.equal(existsSync(h.workChunk), false);
  assert.match(h.start([]), /NO CHANGES/);
  writeFileSync(graph, JSON.stringify({ nodes: [concept], links: [] }));
  writeFileSync(file, 'verified');
  assert.equal(decodePage(h.start([file])).records[0].decoded, 'verified');
});

test('REQ-VAULT-038: only concepts may have null sources during prepare', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'topic');
  const first = h.start([file]);
  const spool = /^VAULT SPOOL (.+)$/m.exec(first)[1];
  const args = ['prepare', spool, decodePage(first).receipt];
  const graph = JSON.parse(extractionChunk([file]));
  const topic = { ...graph.nodes[0], id: 'topic', source_file: null };
  for (const file_type of ['code', 'document']) {
    const nodes = [...graph.nodes, { ...topic, file_type }];
    assert.throws(() => h.run(args, JSON.stringify({ ...graph, nodes })), /canonical/);
    assert.equal(existsSync(h.workChunk), false);
  }
  graph.nodes.push({ ...topic, file_type: 'concept' });
  h.run(args, JSON.stringify(graph));
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), { ...graph, reconcile: true });
});

test('REQ-VAULT-038: a late start cannot displace a retry spool or work chunk', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'same frozen inputs');
  const retry = h.start([file], `${requestId}.1`);
  const old = h.start([file]);
  const prepare = (delivery, receipt, label) => {
    const spool = /^VAULT SPOOL (.+)$/m.exec(delivery)[1];
    const graph = JSON.parse(extractionChunk([file]));
    graph.nodes[0].label = label;
    h.run(['prepare', spool, receipt], JSON.stringify(graph));
  };
  assert.throws(() => h.start([file], `${requestId}.6`), /snapshot|attempt/i);
  assert.throws(() => prepare(retry, decodePage(old).receipt, 'stale'), /receipt/i);
  prepare(retry, decodePage(retry).receipt, 'current');
  prepare(old, decodePage(old).receipt, 'late');
  const current = join(h.vaultRoot, 'graphify-out', `.graphify_chunk_${requestId}.1.json.work`);
  assert.equal(JSON.parse(readFileSync(current)).nodes[0].label, 'current');
  assert.equal(JSON.parse(readFileSync(h.workChunk)).nodes[0].label, 'late');
});

test('REQ-VAULT-038: delayed publication after retirement leaves no private pages', async t => {
  for (const failingAudit of [false, true]) {
    const h = await fixture(t);
    if (failingAudit) writeFileSync(join(h.vaultRoot, 'graphify-out/vault-graph.json'), JSON.stringify({
      nodes: [{ id: 'legacy', file_type: null, source_file: null }], links: [],
    }));
    const file = join(h.vaultRoot, 'private.md');
    writeFileSync(file, 'private note'.repeat(5000));
    const root = join(h.vars, '..', `codeflare-vault-evidence-${requestId}`);
    // Retire while the worker is preparing to publish, after it read the snapshot.
    const mkdir = fs.mkdirSync;
    const intercept = t.mock.method(fs, 'mkdirSync', (path, options) => {
      if (path === root) rmSync(h.vars);
      return mkdir(path, options);
    });
    syncBuiltinESMExports();
    try {
      assert.throws(() => h.start([file]), /ENOENT|retired|snapshot/i);
      assert.equal(existsSync(h.vars), false);
      assert.equal(h.output(), '');
      assert.equal(existsSync(root), false);
    } finally {
      intercept.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test('REQ-VAULT-032: archive-only work uses a page receipt and never accepts worker-supplied mappings', async t => {
  const h = await fixture(t);
  const archived = { '2026-01-01T00-00-00Z-first.md': 'a'.repeat(64) };
  writeFileSync(h.vars, JSON.stringify({ version: 1, requestId, stagedManifestHash: 'b'.repeat(64), changedFiles: [], archived }));
  const start = h.run(['start', prompt, h.vars, requestId]);
  const spool = /^VAULT SPOOL (.+)$/m.exec(start)[1];
  const page = decodePage(start);
  assert.deepEqual(page.records, []);
  const args = ['prepare', spool, page.receipt];
  assert.throws(() => h.run(args, JSON.stringify({ ...JSON.parse(extractionChunk([])), archived })), /root-owned/);
  h.run(args, extractionChunk([]));
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk, 'utf8')).archived, archived);
});

function legacyRelationship(root, source) {
  const graph = join(root, 'graphify-out/vault-graph.json');
  writeFileSync(graph, JSON.stringify({ nodes: [
    { id: 'policy', label: 'Policy', file_type: 'document', source_file: source },
    ...['review', 'release'].map(id => ({ id, label: id, file_type: 'concept', source_file: null })),
  ], links: [
    ...['review', 'release'].map(target => ({ source: 'policy', target, relation: 'references', confidence: 'EXTRACTED', source_file: source })),
    { source: 'review', target: 'release', relation: 'conceptually_related_to', confidence: 'INFERRED', source_file: null },
  ] }));
  return graph;
}

test('REQ-VAULT-038: unchanged recovery text is read-only and pinned through locked publication', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'new.md'), policy = join(h.vaultRoot, 'policy.md');
  writeFileSync(note, 'New release');
  writeFileSync(policy, 'Every release requires review.');
  const graph = legacyRelationship(h.vaultRoot, 'policy.md');
  const original = readFileSync(graph);
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  const root = join(h.vaultRoot, '..');
  substituteGraphEngine(root);
  const merge = () => spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), h.workChunk, graph],
    { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
  const prepare = () => {
    const output = h.start([note]);
    const { records, receipt } = decodePage(output);
    assert.deepEqual(records.filter(r => r.recoveryOnly).map(r => [r.path, r.decoded]), [[policy, 'Every release requires review.']]);
    const args = ['prepare', /^VAULT SPOOL (.+)$/m.exec(output)[1], receipt];
    const { digest } = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(output)[1]);
    const chunk = JSON.parse(extractionChunk([note]));
    assert.throws(() => h.run(args, JSON.stringify(chunk)), /recovery/i);
    chunk.recovery = { digest, choices: [0] };
    assert.throws(() => h.run(args, JSON.stringify({ ...chunk, nodes: JSON.parse(extractionChunk([note, policy])).nodes })), /outside/);
    h.run(args, JSON.stringify(chunk));
  };
  prepare();
  writeFileSync(policy, 'Review and release are unrelated.');
  assert.notEqual(merge().status, 0);
  assert.deepEqual(readFileSync(graph), original);
  writeFileSync(policy, 'Every release requires review.');
  assert.equal(decodePage(h.start([note, policy])).records.filter(r => r.path === policy).length, 1);
  prepare();
  const result = merge();
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph));
  assert.equal(saved.links.find(e => e.source === 'review').source_file, 'policy.md');
  assert.equal(saved.nodes.filter(n => n.file_type === 'document').length, 2);
});

for (const name of ['Memory/private.md', 'too-large.md', 'link.md']) {
  test(`REQ-VAULT-038: block unavailable review evidence before page delivery: ${name}`, async t => {
    const h = await fixture(t);
    const note = join(h.vaultRoot, 'trigger.md');
    writeFileSync(note, 'new');
    if (name === 'link.md') fs.symlinkSync(note, join(h.vaultRoot, name));
    if (name === 'too-large.md') writeFileSync(join(h.vaultRoot, name), 'x'.repeat(8 * 1024 * 1024 + 1));
    const graph = legacyRelationship(h.vaultRoot, name);
    const original = readFileSync(graph);
    assert.throws(() => h.start([note]), /recovery evidence/i);
    assert.equal(h.output(), '');
    assert.deepEqual(readFileSync(graph), original);
    assert.equal(existsSync(h.workChunk), false);
  });
}

test('REQ-VAULT-011: legacy non-Markdown questions cannot block or justify Markdown indexing', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'new.md');
  writeFileSync(note, 'Only this note');
  for (const ext of ['pdf', 'yaml', 'txt', 'json', 'png']) {
    assert.throws(() => h.start([join(h.vaultRoot, `other.${ext}`)]), /snapshot/);
  }
  writeFileSync(join(h.vaultRoot, 'attachment.pdf'), 'not evidence');
  const graph = legacyRelationship(h.vaultRoot, 'attachment.pdf');
  const prior = JSON.parse(readFileSync(graph));
  const start = h.start([note]);
  const review = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(start)[1]);
  assert.deepEqual(review.questions, []);
  assert.deepEqual(decodePage(start).records.map(r => r.path), [note]);
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  const root = join(h.vaultRoot, '..');
  substituteGraphEngine(root);
  for (let i = 0; i < 2; i++) {
    const output = i ? h.start([note]) : start;
    const chunk = JSON.parse(extractionChunk([note]));
    if (!i) chunk.recovery = { digest: review.digest, choices: [] };
    h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(output)[1], decodePage(output).receipt], JSON.stringify(chunk));
    const run = arg => spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), arg, graph],
      { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
    const result = run(h.workChunk);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(run('--audit').status, 0);
    const saved = JSON.parse(readFileSync(graph));
    assert.deepEqual(saved.links, prior.links.slice(0, 2));
    assert.ok(saved.nodes.some(n => n.source_file === 'attachment.pdf'));
    assert.ok(saved.nodes.some(n => n.source_file === note));
  }
});

test('REQ-VAULT-038: shared oversized candidates yield bounded labeled relationship excerpts', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'new.md');
  writeFileSync(note, 'change'.repeat(16000));
  const file = 'policy.md';
  const graph = legacyRelationship(h.vaultRoot, file);
  const data = JSON.parse(readFileSync(graph));
  for (let i = 0; i < 12; i++) {
    const source_file = `${i}.md`, source = `doc${i}`;
    writeFileSync(join(h.vaultRoot, source_file), 'background '.repeat(2800) + `\nReview gates release ${i}.`);
    data.nodes.push({ id: source, file_type: 'document', source_file });
    for (const target of ['review', 'release']) data.links.push({ source, target, relation: 'references', confidence: 'EXTRACTED', source_file });
  }
  writeFileSync(graph, JSON.stringify(data));
  writeFileSync(join(h.vaultRoot, file), 'Review gates release.');
  const start = h.start([note]);
  const spool = /^VAULT SPOOL (.+)$/m.exec(start)[1];
  let page = decodePage(start);
  const records = [...page.records];
  while (page.number < page.total) {
    page = decodePage(h.run(['next', spool, page.receipt]));
    records.push(...page.records);
  }
  assert.ok(page.total <= 5);
  assert.equal(records.filter(r => !r.recoveryOnly).map(r => r.decoded).join(''), readFileSync(note, 'utf8'));
  assert.equal(new Set(records.filter(r => r.recoveryOnly && r.excerpt).map(r => r.path)).size, 12);
  for (let i = 0; i < 12; i++) assert.ok(records.map(r => r.decoded).join('').includes(`Review gates release ${i}.`));
});

test('REQ-VAULT-032: deletion prunes stale evidence but preserves independent observations', async t => {
  const h = await fixture(t);
  const live = join(h.vaultRoot, 'keep.md');
  writeFileSync(live, 'Review gates release.');
  const graph = legacyRelationship(h.vaultRoot, 'gone.md');
  const data = JSON.parse(readFileSync(graph));
  data.nodes.push({ id: 'keep', file_type: 'document', source_file: live }, { id: 'obsolete', file_type: 'concept', source_file: null });
  data.links.push({ source: 'policy', target: 'obsolete', relation: 'references', source_file: 'gone.md' },
    { source: 'keep', target: 'review', relation: 'references', source_file: live, also_seen: [{ source_file: 'gone.md' }] },
    { source: 'keep', target: 'release', relation: 'references', source_file: 'gone.md', also_seen: [{ source_file: live, source_location: 'line 1' }] });
  data.hyperedges = [{ id: 'removed', nodes: ['policy'], relation: 'form', source_file: 'gone.md' }];
  writeFileSync(graph, JSON.stringify(data));
  writeFileSync(h.vars, JSON.stringify({ version: 1, requestId, stagedManifestHash: 'a'.repeat(64), changedFiles: [], reconcile: true }));
  const output = h.run(['start', prompt, h.vars, requestId]);
  assert.doesNotMatch(output, /^VAULT EVIDENCE NO CHANGES/m);
  assert.deepEqual(JSON.parse(readFileSync(graph)), data);
  h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(output)[1], decodePage(output).receipt], extractionChunk([]));
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  const root = join(h.vaultRoot, '..');
  substituteGraphEngine(root);
  const result = spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), h.workChunk, graph],
    { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph));
  assert.deepEqual(saved.nodes.map(n => n.id).sort(), ['keep', 'release', 'review']);
  assert.deepEqual(saved.links.map(e => e.source_file), [live, live]);
  assert.equal(saved.links[1].source_location, 'line 1');
  assert.ok(!JSON.stringify(saved).includes('gone.md'));
  assert.equal(readFileSync(live, 'utf8'), 'Review gates release.');
});

test('REQ-VAULT-041: deletion retains directly cited nodes without transferring stale locations', async t => {
  const h = await fixture(t);
  const live = join(h.vaultRoot, 'keep.md');
  const second = join(h.vaultRoot, 'second.md');
  writeFileSync(live, 'References shared0 and shared2');
  writeFileSync(second, 'References shared1');
  const graph = join(h.vaultRoot, 'graphify-out/vault-graph.json');
  const shared = ['code', null, 'concept'].map((file_type, i) => ({ id: `shared${i}`, file_type, source_file: 'gone.md', source_location: 'line 90' }));
  const prior = { nodes: [{ id: 'keep', file_type: 'document', source_file: live },
    { id: 'second', file_type: 'document', source_file: second }, ...shared,
    { id: 'orphan', file_type: 'concept', source_file: 'gone.md' }], links: shared.map(({ id }, i) => ({
    source: i === 1 ? 'second' : 'keep', target: id, relation: 'references', confidence: 'EXTRACTED',
    ...(i === 2 ? { source_file: 'gone.md', source_location: 'line 90', also_seen: [{ source_file: live }] } : { source_file: i === 1 ? second : live }),
  })) };
  writeFileSync(graph, JSON.stringify(prior));
  writeFileSync(h.vars, JSON.stringify({ version: 1, requestId, stagedManifestHash: 'a'.repeat(64), changedFiles: [], reconcile: true }));
  const output = h.run(['start', prompt, h.vars, requestId]);
  const chunk = JSON.parse(extractionChunk([]));
  const preview = /^VAULT RECOVERY (.+)$/m.exec(output);
  if (preview) chunk.recovery = { digest: JSON.parse(preview[1]).digest, choices: [] };
  h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(output)[1], decodePage(output).receipt], JSON.stringify(chunk));
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  const root = join(h.vaultRoot, '..');
  substituteGraphEngine(root);
  const merge = () => spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), h.workChunk, graph],
    { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
  const result = merge();
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph));
  assert.deepEqual(saved.nodes.map(n => [n.id, n.file_type, n.source_file]), [
    ['keep', 'document', live], ['second', 'document', second],
    ['shared0', 'code', live], ['shared1', null, second], ['shared2', 'concept', null],
  ]);
  assert.deepEqual(saved.links.map(e => e.source_file), [live, second, live]);
  assert.ok(!JSON.stringify(saved).includes('line 90'));
  writeFileSync(graph, JSON.stringify(prior));
  writeFileSync(live, 'Different content');
  assert.notEqual(merge().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(graph)), prior);
});

test('REQ-VAULT-042: private and linked documents cannot supply automatic attribution', async t => {
  for (const name of ['Memory/private.md', 'link.md', 'README.md']) {
    const h = await fixture(t);
    const note = join(h.vaultRoot, 'trigger.md');
    writeFileSync(note, 'code0');
    mkdirSync(join(h.vaultRoot, 'Memory'));
    if (name === 'link.md') fs.symlinkSync(note, join(h.vaultRoot, name));
    else writeFileSync(join(h.vaultRoot, name), 'excluded');
    const graph = join(h.vaultRoot, 'graphify-out/vault-graph.json');
    // A valid earlier repair must not lend its witness to the excluded one.
    const sources = [note, name];
    const prior = {
      nodes: sources.flatMap((source_file, i) => [
        { id: `doc${i}`, file_type: 'document', source_file },
        { id: `code${i}`, file_type: 'code', source_file: null },
      ]),
      links: sources.map((source_file, i) => ({
        source: `doc${i}`, target: `code${i}`, relation: 'references', confidence: 'EXTRACTED', source_file,
      })),
    };
    writeFileSync(graph, JSON.stringify(prior));
    assert.throws(() => h.start([note]), /recovery evidence|missing Vault evidence/i);
    assert.equal(h.output(), '');
    assert.deepEqual(JSON.parse(readFileSync(graph)), prior);
  }
});

test('REQ-VAULT-042: stale witnesses cannot strand or redirect a paged extraction', async t => {
  const h = await fixture(t);
  const root = join(h.vaultRoot, '..');
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  substituteGraphEngine(root);
  const file = name => join(h.vaultRoot, name);
  const note = file('changed.md');
  const notes = Array.from({ length: 18 }, (_, i) => i ? file(`changed-${i}.md`) : note);
  for (const path of notes) writeFileSync(path, 'Delta '.repeat(1000));
  const graph = legacyRelationship(h.vaultRoot, 'policy.md');
  const prior = JSON.parse(readFileSync(graph));
  const stale = 'Symbol_0_end Review ' + 'x'.repeat(255000) + ' release';
  writeFileSync(file('policy.md'), stale);
  const symbols = Array.from({ length: 151 }, (_, i) => `Symbol_${i}_end`);
  writeFileSync(file('live.md'), '😀'.repeat(65000) + 'Release requires REVIEW. Keep AuthGate. ' + symbols.join(' '));
  for (const id of symbols) prior.nodes.push({ id, label: id, file_type: 'code', source_file: null });
  prior.nodes.push({ id: 'live', file_type: 'document', source_file: 'live.md' },
    ...['AuthGate', 'Retired', 'Orphan'].map(label => ({ id: label, file_type: 'code', label, source_file: null })),
    { id: 'distant', file_type: 'concept', label: 'distant', source_file: null });
  const cite = (source, target, confidence = 'EXTRACTED') => ({ source, target, confidence, relation: 'cites', source_file: `${source}.md` });
  prior.links.push(cite('live', symbols[0], 'INFERRED'), cite('policy', symbols[0]));
  for (const id of symbols.slice(1, 146)) prior.links.push(cite('live', id));
  for (let i = 0; i < 8; i++) {
    const id = `missing-${i}`;
    prior.nodes.push({ id, label: id, file_type: 'concept', source_file: null });
    prior.links.push({ source: 'review', target: id, relation: 'conceptually_related_to', confidence: 'INFERRED', source_file: null });
  }
  prior.links.push(cite('policy', 'AuthGate'), cite('policy', 'Retired'), cite('live', 'AuthGate', 'INFERRED'),
    cite('live', 'review', 'INFERRED'), cite('live', 'release', 'INFERRED'), cite('policy', 'distant'),
    { source: 'review', target: 'distant', relation: 'conceptually_related_to', confidence: 'INFERRED', source_file: null });
  writeFileSync(graph, JSON.stringify(prior));
  const start = h.start(notes);
  const review = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(start)[1]);
  assert.deepEqual(review.questions.map(q => q.sources), [['live.md']]);
  const spool = /^VAULT SPOOL (.+)$/m.exec(start)[1];
  let page = decodePage(start);
  const records = [...page.records];
  assert.ok(page.total > 1);
  while (page.number < page.total) {
    page = decodePage(h.run(['next', spool, page.receipt]));
    records.push(...page.records);
  }
  const evidence = records.filter(r => r.recoveryOnly);
  assert.deepEqual(evidence.map(r => r.path), [file('live.md')]);
  assert.match(evidence[0].decoded, /Release requires REVIEW/);
  const chunk = JSON.parse(extractionChunk(notes));
  chunk.recovery = { digest: review.digest, choices: [0] };
  h.run(['prepare', spool, page.receipt], JSON.stringify(chunk));
  assert.deepEqual(JSON.parse(readFileSync(graph)), prior);
  const merge = () => spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), h.workChunk, graph],
    { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
  const result = merge();
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph));
  assert.equal(saved.nodes.find(n => n.id === 'AuthGate').source_file, 'live.md');
  assert.equal(saved.nodes.find(n => n.id === symbols[0]).source_file, 'policy.md');
  assert.ok(!saved.nodes.some(n => ['Retired', 'Orphan'].includes(n.id)));
  assert.deepEqual(saved.links.filter(e => e.relation === 'conceptually_related_to').map(e => e.source_file), ['live.md']);
  assert.equal(saved.nodes.filter(n => n.file_type === 'code').length, 147);
  assert.equal(saved.nodes.filter(n => notes.includes(n.source_file)).length, 18);
  assert.ok(!saved.links.some(e => e.target === 'Retired'));
  const audit = spawnSync('python3', ['-IBS', fileURLToPath(new URL('merge-vault-graph.py', helper)), '--audit', graph]);
  assert.equal(audit.status, 0, String(audit.stderr));
  writeFileSync(graph, JSON.stringify(prior));
  writeFileSync(file('policy.md'), stale + ' Retired');
  assert.notEqual(merge().status, 0);
  assert.deepEqual(JSON.parse(readFileSync(graph)), prior);
});

test('REQ-VAULT-042: distant-only evidence retires a stale inference without blocking page one', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'new.md');
  writeFileSync(note, 'only changed note');
  writeFileSync(join(h.vaultRoot, 'policy.md'), 'Review ' + 'x'.repeat(260000) + ' release');
  const graph = legacyRelationship(h.vaultRoot, 'policy.md');
  const original = readFileSync(graph);
  const start = h.start([note]);
  assert.deepEqual(JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(start)[1]).questions, []);
  assert.deepEqual(decodePage(start).records.map(r => r.path), [note]);
  assert.deepEqual(readFileSync(graph), original);
});

test('REQ-VAULT-042: recovery promotes surviving observations and refuses destructive endpoint retirement', async t => {
  const h = await fixture(t);
  const root = join(h.vaultRoot, '..');
  const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
  substituteGraphEngine(root);
  const note = join(h.vaultRoot, 'new.md');
  writeFileSync(note, 'new note');
  const graph = legacyRelationship(h.vaultRoot, 'policy.md');
  const prior = JSON.parse(readFileSync(graph));
  const relation = prior.links.pop();
  prior.links = [relation];
  const observations = ['live.md', 'other.md'].map(source_file => ({ source_file, confidence: 'EXTRACTED', source_location: 'line 1' }));
  for (const row of observations) writeFileSync(join(h.vaultRoot, row.source_file), 'Review gates release.');
  relation.also_seen = observations;
  writeFileSync(graph, JSON.stringify(prior));
  const output = h.start([note]);
  const { digest } = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(output)[1]);
  const chunk = { ...JSON.parse(extractionChunk([note])), recovery: { digest, choices: [] } };
  h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(output)[1], decodePage(output).receipt], JSON.stringify(chunk));
  const result = spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), h.workChunk, graph],
    { env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph));
  assert.equal(saved.links.length, 1);
  const [edge] = saved.links;
  for (const [key, value] of Object.entries({ source: 'review', target: 'release', relation: relation.relation,
    ...observations[0], also_seen: [observations[1]] })) assert.deepEqual(edge[key], value);
  prior.nodes.push({ id: 'legacy', file_type: 'code', source_file: null });
  for (const incident of [
    { links: [{ source: 'legacy', target: 'release', relation: 'references', ...observations[0] }] },
    { hyperedges: [{ id: 'g', nodes: ['legacy', 'release'], relation: 'group', source_file: 'live.md' }] },
  ]) {
    const original = JSON.stringify({ ...prior, links: [], ...incident });
    writeFileSync(graph, original);
    assert.throws(() => h.start([note]), /Missing Vault evidence source/);
    assert.equal(readFileSync(graph, 'utf8'), original);
  }
});

test('REQ-VAULT-042: extracted matches take precedence over matching or unusable inferred alternatives', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'new.md');
  writeFileSync(note, 'change');
  const policy = join(h.vaultRoot, 'policy.md');
  writeFileSync(policy, 'Review gates release.');
  const graph = legacyRelationship(h.vaultRoot, 'policy.md');
  const prior = JSON.parse(readFileSync(graph));
  const source_file = 'alternative.md';
  prior.nodes.push({ id: 'alternative', file_type: 'document', source_file });
  for (const target of ['review', 'release']) {
    prior.links.push({ source: 'alternative', target, relation: 'references', confidence: 'INFERRED', source_file });
  }
  writeFileSync(graph, JSON.stringify(prior));
  for (const text of ['Release requires review.', Buffer.from([0xff]), Buffer.alloc(8 * 1024 * 1024 + 1)]) {
    writeFileSync(join(h.vaultRoot, source_file), text);
    const output = h.start([note]);
    const { questions } = JSON.parse(/^VAULT RECOVERY (.+)$/m.exec(output)[1]);
    assert.deepEqual(questions.map(q => q.sources), [['policy.md']]);
    assert.deepEqual(decodePage(output).records.filter(r => r.recoveryOnly).map(r => r.path), [policy]);
  }
});

for (const damage of ['duplicate path', 'malformed JSON', 'transient failure', 'stopped', 'stale owner',
  'verified blocker', 'final verified blocker', 'final failure']) {
  test(`REQ-VAULT-044: protect Vault ownership and recover retryable failures: ${damage}`, async t => {
    const { importPiExtension } = await import('./fixtures/pi-extension-module.mjs');
    const { registerMemoryVault } = await importPiExtension('memory-vault');
    const h = await fixture(t);
    const root = join(h.vaultRoot, '..'), out = join(h.vaultRoot, 'graphify-out');
    const paths = { vaultRoot: h.vaultRoot, cacheDir: join(root, 'cache'), memoryCounterDir: join(root, 'counts'),
      memoryPromptFile: join(root, 'capture.md'), vaultPromptFile: prompt, vaultManifestFile: join(out, 'manifest.json'),
      vaultInitializationFile: join(out, 'initialized'), vaultMarkerFile: join(root, 'marker') };
    const launches = [], notices = [];
    function startRoot(id, now = Date.now) {
      const file = join(root, `${id}.jsonl`), handlers = new Map();
      const append = entry => fs.appendFileSync(file, JSON.stringify(entry) + '\n');
      const header = { type: 'session', id, version: 3 };
      append(header);
      const ctx = { sessionManager: { getSessionId: () => id, getSessionFile: () => file, getHeader: () => header } };
      registerMemoryVault({ on: (name, fn) => handlers.set(name, fn), getActiveTools: () => [], getAllTools: () => [],
        setActiveTools() {}, events: { emit() {} }, sendMessage(message) {
          append({ type: 'custom_message', ...message });
          if (message.customType === 'background-extraction-blocked') return notices.push(message.content);
          for (const item of message.details.items) if (item.jobType === 'vault-extract') {
            assert.equal(message.display, false);
            launches.push(item);
          }
        } }, { paths, now, randomUUID: () => crypto.randomUUID() });
      handlers.get('session_start')({}, ctx);
      for (const content of ['one', 'two']) append({ type: 'message', message: { role: 'user', content } });
      return { append, settle: () => handlers.get('agent_settled')({}, ctx) };
    }
    writeFileSync(paths.vaultInitializationFile, '1');
    writeFileSync(paths.vaultManifestFile, JSON.stringify({ version: 1, files: {} }));
    const original = readFileSync(paths.vaultManifestFile);
    const { append, settle } = startRoot('fixture');
    const call = (id, item) => append({ type: 'message', message: { role: 'assistant', content: [
      { type: 'toolCall', id, name: 'subagent', arguments: item.request },
    ] } });
    const finish = (id, status) => append({ type: 'custom_message', customType: 'subagent-notification',
      content: `<tool-use-id>${id}</tool-use-id><status>${status}</status>` });
    const vars = item => /^VARS_FILE=(.+)$/m.exec(item.request.prompt)[1];
    const graph = join(out, 'vault-graph.json');
    const note = join(h.vaultRoot, 'Notes', 'new.md');
    writeFileSync(note, 'Frozen decision');
    settle();
    const first = launches[0];
    const deliveries = damage.startsWith('final ') ? 6 : 1;
    for (let n = 1; n < deliveries; n++) {
      call(`prior-${n}`, launches[n - 1]);
      finish(`prior-${n}`, 'Failed');
      settle();
    }
    const current = launches[deliveries - 1];
    assert.equal(current.requestId, first.requestId);
    assert.equal(current.reminder, deliveries - 1);
    call('current', current);
    const currentAttempt = /^VAULT_ATTEMPT_ID=(.+)$/m.exec(current.request.prompt)[1];
    if (damage.endsWith('verified blocker')) {
      const previous = process.env.TMPDIR;
      process.env.TMPDIR = root;
      t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; });
      writeFileSync(graph, JSON.stringify({ nodes: [{ id: 'ref', file_type: null, source_file: 42 }], links: [] }));
      assert.throws(() => h.run(['start', prompt, vars(first), currentAttempt]), /Missing Vault evidence source/);
    }
    if (damage !== 'transient failure') {
      const snapshot = JSON.parse(readFileSync(vars(first)));
      writeFileSync(vars(first), damage === 'malformed JSON' ? '{' : JSON.stringify({ ...snapshot, changedFiles: [note, note] }));
      assert.throws(() => h.run(['start', prompt, vars(first), currentAttempt]), /snapshot|JSON/i);
    }
    const stage = join(out, `vault-extract-manifest.${first.requestId}.pending.json`);
    const frozenFiles = [join(paths.cacheDir, 'vault-extract.pi.vars'), vars(first), stage, `${vars(first)}.attempt`];
    const before = frozenFiles.map(path => readFileSync(path));
    if (damage === 'stopped') finish('current', 'Stopped (user request)');
    // Another root's first cadence sees the same pointer but no owner transcript.
    startRoot('peer').settle();
    assert.equal(launches.length, deliveries, 'peer cadence must not replace running or stopped work');
    assert.deepEqual(frozenFiles.map(path => readFileSync(path)), before);
    settle();
    assert.equal(launches.length, deliveries, 'never replace a running or stopped attempt');
    if (damage === 'stopped') return;
    if (damage === 'stale owner') {
      const { createdAt } = JSON.parse(readFileSync(vars(first)));
      startRoot('successor', () => createdAt + 30 * 60 * 1000).settle();
      assert.equal(launches.length, 2, 'a stale owner with unambiguous delivery remains recoverable');
      assert.notEqual(launches[1].requestId, first.requestId);
      assert.deepEqual(JSON.parse(readFileSync(vars(launches[1]))).changedFiles, [note]);
      assert.deepEqual(readFileSync(paths.vaultManifestFile), original);
      return;
    }
    finish('current', 'Failed');
    if (damage === 'duplicate path') {
      const pending = `${vars(first)}.attempt.pending`;
      writeFileSync(pending, '1');
      settle();
      assert.equal(launches.length, 1, 'an earlier failure cannot replace an unresolved send');
      assert.deepEqual(frozenFiles.map(path => readFileSync(path)), before);
      fs.unlinkSync(pending);
    }
    settle();
    settle();
    if (damage === 'final failure') {
      assert.equal(launches.length, 6, 'damage cannot extend the attempt limit');
      assert.equal(notices.length, 0);
      assert.deepEqual(readFileSync(paths.vaultManifestFile), original);
      return;
    }
    if (damage.endsWith('verified blocker')) {
      assert.equal(notices.length, 1, 'the owner must report the blocker at settlement');
      startRoot('later').settle();
      assert.equal(notices.length, 1);
      assert.match(notices[0], /node=1.*--audit/s);
      assert.equal(launches.length, deliveries, 'a verified blocker suppresses retries on the unchanged graph');
      assert.deepEqual(readFileSync(paths.vaultManifestFile), original);
      return;
    }
    assert.equal(launches.length, 2, 'one automatic recovery');
    const next = launches[1];
    assert.equal(next.requestId === first.requestId, damage === 'transient failure');
    assert.equal(next.reminder, damage === 'transient failure' ? 1 : 0);
    if (next.requestId !== first.requestId) {
      assert.equal(existsSync(vars(first)), false);
      assert.equal(existsSync(join(out, `vault-extract-manifest.${first.requestId}.pending.json`)), false);
    }
    assert.deepEqual(readFileSync(paths.vaultManifestFile), original);
    assert.equal(existsSync(graph), false);
    call('retry', next);
    const attempt = /^VAULT_ATTEMPT_ID=(.+)$/m.exec(next.request.prompt)[1];
    const page = h.run(['start', prompt, vars(next), attempt]);
    const { receipt, records } = decodePage(page);
    assert.deepEqual(records.map(record => record.path), [note]);
    h.run(['prepare', /^VAULT SPOOL (.+)$/m.exec(page)[1], receipt], extractionChunk([note]));
    const target = join(out, `.graphify_chunk_${attempt}.json`);
    const { substituteGraphEngine } = await import('../__fixtures__/vault-graph-engine.mjs');
    substituteGraphEngine(root);
    const merged = spawnSync('python3', ['-BS', fileURLToPath(new URL('merge-vault-graph.py', helper)), `${target}.work`, graph],
      { env: { PYTHONPATH: `${root}:${join(root, 'lib')}` }, encoding: 'utf8' });
    assert.equal(merged.status, 0, merged.stderr);
    fs.renameSync(`${target}.work`, target);
    settle();
    assert.deepEqual(readFileSync(paths.vaultManifestFile), original, 'receipt alone cannot advance progress');
    const frozen = readFileSync(join(out, `vault-extract-manifest.${next.requestId}.pending.json`));
    finish('retry', 'Done');
    settle();
    settle();
    assert.deepEqual(readFileSync(paths.vaultManifestFile), frozen);
    assert.equal(JSON.parse(readFileSync(graph)).nodes.filter(node => node.file_type === 'document').length, 1);
    assert.equal(existsSync(target), false);
    assert.equal(existsSync(join(paths.cacheDir, 'vault-extract.pi.vars')), false);
    assert.equal(launches.length, 2);
  });
}

test('REQ-VAULT-039: archive receipts precede mixed note batches without advancing deferred hashes', async () => {
  const { selectVaultBatch } = await import(new URL('../extensions/memory-vault-helpers.ts', helper));
  const name = '2026-12-18T10-00-00Z-past.md';
  const old = { version: 1, files: { [`Raw/Sessions/${name}`]: 'a'.repeat(64), 'a.md': 'b'.repeat(64) } };
  const sizes = new Map([['a.md', 73420], ['b.md', 41013], ['c.md', 8200], ['d.md', 27500]]);
  const current = Object.fromEntries([...sizes.keys()].map(key => [key, 'c'.repeat(64)]));
  const plan = files => selectVaultBatch('/vault', { ...current }, sizes, { version: 1, files }, true);
  const first = plan(old.files);
  assert.deepEqual(first.archived, { [name]: old.files[`Raw/Sessions/${name}`] });
  assert.deepEqual(first.changedFiles, []);
  assert.deepEqual(first.hashes, { 'a.md': old.files['a.md'] });
  let batch = first;
  for (const key of ['c.md', 'd.md', 'b.md', 'a.md']) {
    assert.equal(batch.more, true);
    batch = plan(batch.hashes);
    assert.deepEqual(batch.changedFiles, [`/vault/${key}`]);
    assert.equal(batch.archived, undefined);
  }
  assert.equal(batch.more, false);
  assert.deepEqual(batch.hashes, current);
});

test('REQ-VAULT-039: short notes drain in small groups and preserve all deferred inputs', async () => {
  const { selectVaultBatch } = await import(new URL('../extensions/memory-vault-helpers.ts', helper));
  const sizes = new Map(Array.from({ length: 9 }, (_, i) => [`${i}.md`, 900]));
  const current = Object.fromEntries([...sizes.keys()].map(key => [key, 'f'.repeat(64)]));
  let files = {};
  for (const count of [4, 4, 1]) {
    const batch = selectVaultBatch('/vault', { ...current }, sizes, { version: 1, files }, false);
    assert.equal(batch.changedFiles.length, count);
    assert.equal(Object.keys(batch.hashes).length, Object.keys(files).length + count);
    files = batch.hashes;
  }
  assert.deepEqual(files, current);
});

test('REQ-VAULT-038: compact worker rows expand to the same canonical sourced graph before publication', async t => {
  const h = await fixture(t);
  const file = join(h.vaultRoot, 'note.md');
  writeFileSync(file, 'topic'.repeat(6600));
  const start = h.start([file]);
  assert.match(start, /VAULT COMPACT INPUT/);
  const args = ['prepare', /^VAULT SPOOL (.+)$/m.exec(start)[1], decodePage(start).receipt];
  const section = { source_file: file, nodes: [['doc-0', file, 'document'], ['topic', 'topic', 'concept']],
    edges: [['doc-0', 'topic', 'contains', 'EXTRACTED', 1]] };
  const input = { sources: [section], input_tokens: 0, output_tokens: 0 };
  const prepare = patch => h.run(args, JSON.stringify({ ...input, ...patch }));
  assert.throws(() => prepare({ sources: [{ ...section, source_file: 'other.md' }] }), /provenance/);
  assert.throws(() => prepare({ sources: [] }), /coverage/);
  assert.throws(() => prepare({ sources: [{ ...section, edges: [['doc-0']] }] }), /compact/);
  assert.throws(() => prepare({ nodes: [] }), /compact/);
  assert.throws(() => prepare({ archived: {} }), /root-owned/);
  assert.equal(existsSync(h.workChunk), false);
  prepare({});
  const expected = workerGraph(file);
  expected.nodes[1].label = 'topic';
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), { ...expected, reconcile: true });
});

test('REQ-VAULT-038: ordinary capture and note retain canonical metadata, provenance and receipt checks', async t => {
  const h = await fixture(t);
  const note = join(h.vaultRoot, 'note.md');
  const capture = join(h.vaultRoot, 'Raw/Sessions/2026-12-24T09-00-00Z-test.md');
  mkdirSync(join(h.vaultRoot, 'Raw/Sessions'), { recursive: true });
  writeFileSync(note, 'A topic');
  writeFileSync(capture, 'Discussed topic');
  const first = h.start([note, capture]);
  assert.doesNotMatch(first, /VAULT COMPACT INPUT/);
  const page = decodePage(first);
  assert.equal(page.total, 1);
  assert.deepEqual(page.records.map(r => r.path).sort(), [capture, note].sort());
  const graph = workerGraph(note);
  graph.nodes.push({ ...graph.nodes[0], id: 'capture', source_file: capture, source_location: 'L2', author: 'Pi' });
  graph.edges.push({ ...graph.edges[0], source: 'capture', relation: 'references', source_file: capture, weight: 0.5 });
  const spool = /^VAULT SPOOL (.+)$/m.exec(first)[1];
  assert.throws(() => h.run(['prepare', spool, 'wrong'], JSON.stringify(graph)), /receipt/);
  h.run(['prepare', spool, page.receipt], JSON.stringify(graph));
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), { ...graph, reconcile: true });
});
