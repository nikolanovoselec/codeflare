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
  const metadataOnly = join(h.vaultRoot, 'attachment.pdf');
  const paths = [...files.keys(), metadataOnly];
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
      if (record.path === metadataOnly) assert.equal(record.type, 'metadata');
    }
    if (count < 5) page = decodePage(h.run(['next', spool, page.receipt]));
  }
  assert.deepEqual([...received.keys()], paths);
  for (const [path, bytes] of files) assert.deepEqual(Buffer.from(received.get(path)), bytes);
  assert.equal(received.get(metadataOnly), '');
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
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk, 'utf8')), valid);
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
  assert.deepEqual(JSON.parse(readFileSync(h.workChunk)), graph);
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
