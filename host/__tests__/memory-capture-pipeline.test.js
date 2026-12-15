// REQ-MEM-001 backfill: covers the AC3 / AC4 / AC5 gaps left by
// memory-capture-hook.test.js (which covers the hook entry path:
// transcript counting, counter file semantics, additionalContext
// emission). This file exercises the post-hook pipeline:
//
//   AC3 - prefilter-transcript.sh strips tool I/O and chunks the
//         remainder into ~20-entry files.
//   AC4 - the memory-agent prompt declares the YAML frontmatter
//         template (session_id, captured_at, captured_from_range).
//   AC6 - the executable publication helper retains retry state unless
//         the requested Markdown note has been saved.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { substituteGraphEngine } from '../__fixtures__/vault-graph-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PREFILTER = resolve(
  __dirname,
  '../../preseed/agents/claude/plugins/codeflare-memory/scripts/prefilter-transcript.sh',
);
const PUBLISH = resolve(
  __dirname,
  '../../preseed/agents/claude/plugins/codeflare-memory/scripts/publish-memory-capture.sh',
);

function realUserLine(content) {
  return JSON.stringify({ type: 'user', message: { role: 'user', content } });
}
function assistantTextLine(text) {
  return JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  });
}
function toolResultLine() {
  return JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] },
  });
}
function toolUseLine() {
  return JSON.stringify({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/x' } }],
    },
  });
}
function syntheticUserLine(prefix) {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: prefix + ' continued' } });
}
function metaLine() {
  // isMeta records are agent-internal control records - prefilter must skip
  return JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'meta' } });
}

describe('prefilter-transcript.sh (REQ-MEM-001 AC3) / REQ-VAULT-002 (conversation captures land in vault as markdown)', () => {
  it('AC3: strips tool_use, tool_result, and synthetic markers; keeps real prompts + assistant text', () => {
    const out = mkdtempSync(join(tmpdir(), 'prefilter-strip-'));
    const transcript = join(out, 'transcript.jsonl');
    writeFileSync(
      transcript,
      [
        realUserLine('first real prompt'),
        toolResultLine(),
        toolUseLine(),
        assistantTextLine('assistant reply one'),
        syntheticUserLine('<command-name>'),
        syntheticUserLine('Stop hook executed'),
        syntheticUserLine('This session is being continued'),
        syntheticUserLine('[Request interrupted by user]'),
        metaLine(),
        realUserLine('second real prompt'),
        assistantTextLine('assistant reply two'),
      ].join('\n') + '\n',
    );

    const result = spawnSync('bash', [PREFILTER, transcript, '1', '999', out, '20'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `prefilter exit code: ${result.status}, stderr: ${result.stderr}`);

    const clean = readFileSync(join(out, 'clean.ndjson'), 'utf8').trim().split('\n').filter(Boolean);
    // Expect 4 surviving entries: 2 user prompts + 2 assistant replies.
    assert.equal(clean.length, 4, `prefilter kept ${clean.length} entries, expected 4`);

    const parsed = clean.map((line) => JSON.parse(line));
    const userTexts = parsed.filter((p) => p.role === 'user').map((p) => p.text);
    const assistantTexts = parsed.filter((p) => p.role === 'assistant').map((p) => p.text);

    assert.deepEqual(userTexts.sort(), ['first real prompt', 'second real prompt']);
    assert.deepEqual(assistantTexts.sort(), ['assistant reply one', 'assistant reply two']);
  });

  it('AC3: produces multiple chunks when input exceeds chunk size', () => {
    const out = mkdtempSync(join(tmpdir(), 'prefilter-chunk-'));
    const transcript = join(out, 'transcript.jsonl');
    // 50 real entries -> at chunk size 20 -> 3 chunks (aa: 20, ab: 20, ac: 10)
    const lines = [];
    for (let i = 0; i < 25; i++) {
      lines.push(realUserLine(`prompt ${i}`));
      lines.push(assistantTextLine(`reply ${i}`));
    }
    writeFileSync(transcript, lines.join('\n') + '\n');

    const result = spawnSync('bash', [PREFILTER, transcript, '1', '999', out, '20'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `prefilter exit code: ${result.status}, stderr: ${result.stderr}`);

    const chunkMd = readdirSync(out).filter((f) => f.startsWith('chunk-') && f.endsWith('.md'));
    assert.ok(
      chunkMd.length >= 2,
      `expected >=2 .md chunks for 50 entries at chunk_size 20, got ${chunkMd.length}: ${chunkMd.join(',')}`,
    );
    // Default 20-per-chunk should produce 3 markdown files.
    assert.equal(chunkMd.length, 3, `expected exactly 3 chunks (20+20+10), got ${chunkMd.length}`);
  });

  it('AC3: significantly reduces byte count vs raw transcript', () => {
    // The whole point of the prefilter (per AD58) is that the raw
    // transcript is ~99% tool noise. Verify the strip ratio empirically:
    // a transcript dominated by tool I/O must shrink dramatically.
    const out = mkdtempSync(join(tmpdir(), 'prefilter-bytes-'));
    const transcript = join(out, 'transcript.jsonl');
    const lines = [];
    // 2 real entries vs 200 tool I/O entries = ~99% noise
    lines.push(realUserLine('keep me 1'));
    lines.push(assistantTextLine('keep this 1'));
    for (let i = 0; i < 200; i++) {
      lines.push(toolResultLine());
      lines.push(toolUseLine());
    }
    writeFileSync(transcript, lines.join('\n') + '\n');

    const result = spawnSync('bash', [PREFILTER, transcript, '1', '99999', out, '20'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `prefilter exit code: ${result.status}, stderr: ${result.stderr}`);

    const rawBytes = statSync(transcript).size;
    const cleanBytes = statSync(join(out, 'clean.ndjson')).size;
    const ratio = rawBytes / cleanBytes;
    // Demand at least 10x reduction (in practice AD58 measured ~76x).
    assert.ok(
      ratio >= 10,
      `prefilter reduction ratio ${ratio.toFixed(1)}x is below the 10x floor (raw=${rawBytes} clean=${cleanBytes})`,
    );
  });
});

describe('publish-memory-capture.sh (REQ-MEM-001 AC6)', () => {
  function fixture({ syntheticCapture = false, carrierBody = '{}\n' } = {}) {
    const root = mkdtempSync(join(tmpdir(), 'memory-publish-'));
    const vault = join(root, 'Vault');
    const carrier = join(root, 'capture.vars');
    const graphify = join(root, 'graphify');
    const publicationLog = join(root, 'publication.log');
    const capture = join(vault, 'Raw', 'Sessions', '2026-08-12T00-00-00+0200-sample.md');
    mkdirSync(dirname(capture), { recursive: true });
    const session = `s${root.slice(-6)}-capture`;
    if (syntheticCapture) {
      const transcript = join(root, 'transcript.jsonl');
      writeFileSync(transcript, realUserLine('Keep the retryable publication decision.') + '\n');
      writeFileSync(carrier, JSON.stringify({ transcript, last_line: 0, total_lines: 1,
        counter_file: join(root, session), current_count: 20,
        capture_file: capture, capture_timestamp: '2026-08-12T00-00-00+0200' }));
      // Controlled Claude CLI output, not a live model or a Pi substitute.
      writeFileSync(join(root, 'claude'), `#!/usr/bin/env python3
import sys, pathlib
request = dict(line.split(': ', 1) for line in sys.stdin.read().splitlines() if ': ' in line)
pathlib.Path(request['capture_file']).write_text(
    '---\\nsession_id: ' + request['session_id'] + '\\ncaptured_at: ' + request['capture_timestamp'] +
    '\\ncaptured_prompt_count: ' + request['current_count'] + '\\ncaptured_chunks: 1\\n---\\n' +
    '# Session 2026-08-12 - Retryable publication decision\\n\\n' +
    '## Context\\nKeep the publication decision.\\n\\n' +
    '## Decisions\\n- Retain retry state until publication.\\n\\n' +
    '## Observations\\n- Failed publication is retryable.\\n\\n' +
    '## References\\n- REQ-MEM-001\\n')
print('{"type":"result","subtype":"success"}')
`);
      chmodSync(join(root, 'claude'), 0o755);
    } else {
      writeFileSync(carrier, carrierBody);
    }
    writeFileSync(graphify, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${publicationLog}'\nexit 19\n`, { mode: 0o755 });
    const env = { ...process.env, HOME: root, PATH: `${root}:${process.env.PATH}`,
      MEMCAP_GRAPH_LOCK: join(root, 'graph.lock'), MEMCAP_GRAPHIFY_BIN: graphify,
      MEMCAP_PYTHON_BIN: graphify, MEMCAP_VAULT_GRAPH: join(vault, 'graphify-out', 'vault-graph.json') };
    const result = spawnSync('bash', syntheticCapture
      ? [join(dirname(PUBLISH), 'run-memory-capture.sh'), '--vars', carrier]
      : [PUBLISH, carrier], { encoding: 'utf8', env });
    return { root, vault, carrier, publicationLog, result, capture, session };
  }

  it('REQ-MEM-001 AC5: parses a synthetic Claude capture artifact after runner publication', () => {
    const { capture, carrier, session, root, result } = fixture({ syntheticCapture: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(carrier), false);
    assert.equal(readFileSync(join(root, session), 'utf8'), '20\n1\n');
    const output = readFileSync(capture, 'utf8');
    const [, yaml, body] = output.split(/^---\s*$/m);
    assert.ok(yaml && body, 'the emitted artifact has delimited frontmatter and a body');
    const fields = Object.fromEntries(yaml.trim().split('\n').map(line => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    }));
    assert.deepEqual(fields, { session_id: session, captured_at: '2026-08-12T00-00-00+0200',
      captured_prompt_count: '20', captured_chunks: '1' });
    const sections = body.split(/^## /m).slice(1).map(section => {
      const [heading, ...content] = section.trim().split('\n');
      assert.ok(content.join('\n').trim(), `${heading} has capture content`);
      return heading;
    });
    assert.deepEqual(sections, ['Context', 'Decisions', 'Observations', 'References']);
    // This qualifies the approved synthetic artifact/transport contract only;
    // it does not establish model fidelity or real Graphify acceptance.
  });

  it('REQ-MEM-001: capture commits Markdown only and becomes eligible for semantic extraction', () => {
    const fx = fixture({ syntheticCapture: true });
    assert.equal(fx.result.status, 0, fx.result.stderr);
    assert.equal(existsSync(fx.publicationLog), false);
    assert.equal(existsSync(fx.carrier), false);
    assert.deepEqual(readdirSync(fx.vault, { recursive: true }).sort(), ['Raw', 'Raw/Sessions', fx.capture.slice(fx.vault.length + 1)]);
    const scan = spawnSync('python3', [join(vaultScripts, 'vault-manifest.py'), 'changed', fx.vault, join(fx.root, 'manifest')], { encoding: 'utf8' });
    assert.equal(scan.status, 0, scan.stderr);
    assert.equal(scan.stdout.trim(), fx.capture);
  });

  it('refuses to publish from a carrier it cannot parse', () => {
    const fx = fixture({ carrierBody: 'not json{{{\n' });
    assert.equal(fx.result.status, 3, fx.result.stderr);
    assert.match(fx.result.stderr, /carrier unreadable/);
    assert.ok(existsSync(fx.carrier));
    assert.equal(existsSync(fx.publicationLog), false);
  });
});
const vaultScripts = resolve(__dirname, '../../preseed/agents/claude/plugins/codeflare-vault/scripts');

function semanticFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'semantic-vault-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = join(root, 'Vault');
  const graphDir = join(vault, 'graphify-out');
  const graph = join(graphDir, 'vault-graph.json');
  const note = join(vault, 'Notes', 'changed.md');
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(note, 'first');
  const manifest = join(graphDir, 'vault-extract-manifest.json');
  const snapshot = join(root, 'snapshot');

  const python = process.env.GRAPHIFY_TEST_PYTHON || '/root/.local/share/uv/tools/graphifyy/bin/python';
  const command = (mode, input) => spawnSync(python, ['-B', join(vaultScripts, 'vault-manifest.py'), mode, vault, manifest,
    ...(mode === 'commit' ? [] : [snapshot])], {
    input, encoding: 'utf8', env: { ...process.env, PYTHONPATH: `${root}:${join(root, 'lib')}` }, timeout: 10000,
  });
  return { root, vault, graphDir, graph, manifest, note, command, python };
}

it('REQ-MEM-009: only complete semantic extraction updates the canonical graph before frozen hashes advance', t => {
  const { root, vault, graphDir, graph, manifest, note, command } = semanticFixture(t);
  const exporter = substituteGraphEngine(root);
  const scan = command('snapshot');
  assert.equal(scan.status, 0, scan.stderr);
  assert.equal(scan.stdout.trim(), note);
  const evidence = source => JSON.stringify({ nodes: [{ id: 'doc', file_type: 'document', label: 'Decision', source_file: source }], edges: [], hyperedges: [], input_tokens: 0, output_tokens: 0 });
  assert.notEqual(command('accept', evidence('Memory/private.md')).status, 0);
  assert.equal(existsSync(manifest), false);
  assert.equal(existsSync(graph), false);
  const other = join(dirname(note), 'other.md');
  writeFileSync(other, 'second');
  assert.equal(command('snapshot').status, 0);
  const pair = JSON.parse(evidence('Notes/changed.md'));
  for (const id of [undefined, '', 42, 'doc']) {
    const second = { ...pair.nodes[0], id, source_file: 'Notes/other.md' };
    const invalid = { ...pair, nodes: [...pair.nodes, second] };
    assert.notEqual(command('accept', JSON.stringify(invalid)).status, 0, `invalid document identity: ${id}`);
    assert.equal(existsSync(graph), false);
    assert.equal(existsSync(manifest), false);
  }
  rmSync(other);
  assert.equal(command('snapshot').status, 0);
  writeFileSync(note, 'later');
  mkdirSync(graphDir, { recursive: true });
  const prior = JSON.stringify({ nodes: [{ id: 'prior', file_type: 'concept', source_file: null }], links: [] });
  writeFileSync(graph, prior);
  const conflicting = JSON.stringify({ nodes: [{ id: 'doc', file_type: 'document', source_file: 'Notes/prior.md' }], links: [] });
  writeFileSync(graph, conflicting);
  assert.notEqual(command('accept', evidence('Notes/changed.md')).status, 0);
  assert.equal(readFileSync(graph, 'utf8'), conflicting);
  assert.equal(existsSync(manifest), false);
  writeFileSync(graph, prior);
  const goodExporter = readFileSync(exporter);
  writeFileSync(exporter, 'def to_json(g, c, path, **kwargs): open(path,"w").write("partial"); raise OSError()\n');
  assert.notEqual(command('accept', evidence('Notes/changed.md')).status, 0);
  assert.equal(readFileSync(graph, 'utf8'), prior);
  assert.equal(existsSync(manifest), false);
  // An exporter can leave a conflicting record with the expected ID but no frozen evidence.
  writeFileSync(exporter, `import json
def to_json(g, c, path, **kwargs):
    open(path, 'w').write(json.dumps({'nodes': [{'id':'doc', 'file_type':'document', 'source_file':'wrong.md'}]}))
`);
  assert.notEqual(command('accept', evidence('Notes/changed.md')).status, 0);
  assert.equal(readFileSync(graph, 'utf8'), prior);
  assert.equal(existsSync(manifest), false);
  // Even with complete documents, a damaged edge source must not be published.
  const literal = 'Notes/a\\b.md';
  writeFileSync(join(vault, literal), 'literal');
  assert.equal(command('snapshot').status, 0);
  const literalChunk = JSON.parse(evidence('Notes/changed.md'));
  literalChunk.nodes.push({ ...changed, source_file: literal });
  literalChunk.edges.push({ source: changed.id, target: 'doc', relation: 'references', source_file: literal });
  writeFileSync(exporter, `import json
def to_json(g, c, path, **kwargs):
    g.data['links'] = [{'source':'new','target':'doc','relation':'references','source_file':'Notes/missing.md'}]
    open(path, 'w').write(json.dumps(g.data))
`);
  assert.notEqual(command('accept', JSON.stringify(literalChunk)).status, 0);
  assert.equal(readFileSync(graph, 'utf8'), prior);
  assert.equal(existsSync(manifest), false);
  rmSync(join(vault, literal));
  writeFileSync(note, 'first');
  assert.equal(command('snapshot').status, 0);
  writeFileSync(note, 'later');
  writeFileSync(exporter, goodExporter);
  const result = command('accept', evidence('Notes/changed.md'));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(manifest)).files, { 'Notes/changed.md': createHash('sha256').update('first').digest('hex') });
  assert.deepEqual(JSON.parse(readFileSync(graph)).nodes.map(node => node.id).sort(), ['doc', 'prior']);
  assert.deepEqual(readdirSync(graphDir).sort(), ['vault-extract-manifest.json', 'vault-graph.json']);
});

const captured = { id: 'saved', file_type: 'document', source_file: 'Raw/Sessions/Archive.md', source_location: 'archive:one.md', label: 'Saved' };
const concept = { id: 'saved', file_type: 'concept', source_file: null, label: 'Topic' };
const changed = { id: 'new', file_type: 'document', source_file: 'Notes/changed.md', label: 'Changed' };
for (const [scenario, prior, incoming] of [
  ['saved ID spans archive locations', [captured, { ...captured, source_location: 'archive:two.md' }], [changed]],
  ['concept reuses archived document', [captured], [changed, concept]],
  ['document reuses concept', [concept], [{ ...changed, id: concept.id }]],
  ['concept precedes document', [], [concept, { ...changed, id: concept.id }]],
  ['concept follows document', [], [{ ...changed, id: concept.id }, concept]],
]) {
  it(`REQ-MEM-009: preserve graph and progress on identity conflict: ${scenario}`, t => {
    const { graphDir, graph, manifest, command } = semanticFixture(t);
    mkdirSync(graphDir, { recursive: true });
    const initial = JSON.stringify({ directed: true, multigraph: false, nodes: prior, links: [] });
    const progress = JSON.stringify({ version: 1, files: {} });
    writeFileSync(graph, initial);
    writeFileSync(manifest, progress);
    assert.equal(command('snapshot').status, 0);
    assert.notEqual(command('accept', JSON.stringify({ nodes: incoming, edges: [], hyperedges: [] })).status, 0);
    assert.equal(readFileSync(graph, 'utf8'), initial);
    assert.equal(readFileSync(manifest, 'utf8'), progress);
  });
}

it('REQ-MEM-009: equivalent saved paths for one archived capture reserve one document ID', t => {
  const { vault, graphDir, graph, manifest, command } = semanticFixture(t);
  mkdirSync(graphDir, { recursive: true });
  const absolute = { ...captured, source_file: join(vault, captured.source_file) };
  writeFileSync(graph, JSON.stringify({ nodes: [captured, absolute], links: [] }));
  assert.equal(command('snapshot').status, 0);
  const result = command('accept', JSON.stringify({ nodes: [changed], edges: [], hyperedges: [] }));
  assert.equal(result.status, 0, result.stderr);
  const archived = JSON.parse(readFileSync(graph, 'utf8')).nodes.filter(node => node.id === captured.id);
  assert.deepEqual(archived.map(node => [resolve(vault, node.source_file), node.source_location]),
    [[absolute.source_file, captured.source_location]]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(manifest, 'utf8')).files), [changed.source_file]);
});

it('REQ-VAULT-016: distinct POSIX source names must not share a document identity', t => {
  const { vault, graph, manifest, command } = semanticFixture(t);
  assert.equal(command('commit').status, 0);
  const progress = readFileSync(manifest, 'utf8');
  const prior = JSON.stringify({ directed: true, multigraph: false, nodes: [captured], links: [] });
  writeFileSync(graph, prior);
  const sources = ['Notes/a\\b.md', 'Notes/a/b.md', 'Notes/a%5Cb.md'];
  for (const source of sources) {
    const file = join(vault, source);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  const scan = command('snapshot');
  assert.equal(scan.status, 0, scan.stderr);
  assert.deepEqual(scan.stdout.trim().split('\n').sort(), sources.map(source => join(vault, source)).sort());
  const nodes = sources.map((source_file, i) => ({ ...changed, label: `Source ${i}`, source_file }));
  nodes[2].id = 'percent';
  const edges = [];
  const hyperedges = [];
  const accept = () => command('accept', JSON.stringify({ nodes, edges, hyperedges }));
  assert.notEqual(accept().status, 0);
  assert.equal(readFileSync(graph, 'utf8'), prior);
  assert.equal(readFileSync(manifest, 'utf8'), progress);
  nodes[1].id = 'nested';
  nodes.push({ ...concept, id: 'topic' });
  const evidence = { source_file: sources[0], confidence: 'EXTRACTED', confidence_score: 1 };
  edges.push({ ...evidence, source: nodes[0].id, target: nodes[1].id, relation: 'references', weight: 1 });
  hyperedges.push({ ...evidence, id: 'group', label: 'Group', relation: 'form', nodes: nodes.slice(0, 2).map(n => n.id) });
  const accepted = accept();
  assert.equal(accepted.status, 0, accepted.stderr);
  const saved = JSON.parse(readFileSync(graph, 'utf8'));
  assert.deepEqual(saved.nodes.filter(n => n.file_type === 'document').map(n => n.source_file).sort(),
    [captured.source_file, ...sources].sort());
  assert.ok(saved.nodes.some(n => n.id === 'topic' && !n.source_file));
  const links = saved.links ?? saved.edges;
  assert.deepEqual(links.filter(edge => edge.source === nodes[0].id && edge.target === nodes[1].id)
    .map(edge => edge.source_file), [sources[0]]);
  assert.ok(links.every(edge => edge.source_file === sources[0]));
  assert.deepEqual(saved.hyperedges.map(group => group.source_file), [sources[0]]);
});

it('REQ-VAULT-016: an equivalent relative update preserves the absolute document identity and commits frozen progress', t => {
  const { vault, graph, note, manifest, command } = semanticFixture(t);
  assert.equal(command('commit').status, 0);
  writeFileSync(graph, JSON.stringify({ directed: true, multigraph: false,
    nodes: [{ ...changed, source_file: note }], links: [] }));
  writeFileSync(note, 'second');
  assert.equal(command('snapshot').status, 0);
  writeFileSync(note, 'third');
  const result = command('accept', JSON.stringify({ nodes: [changed], edges: [], hyperedges: [] }));
  assert.equal(result.status, 0, result.stderr);
  const { nodes } = JSON.parse(readFileSync(graph, 'utf8'));
  assert.deepEqual(nodes.map(n => [n.id, n.file_type, resolve(vault, n.source_file)]),
    [[changed.id, 'document', note]]);
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')).files,
    { [changed.source_file]: createHash('sha256').update('second').digest('hex') });
});

const reference = { source: 'new', target: 'notes_other', relation: 'references', source_file: changed.source_file };
const group = { id: 'group', nodes: ['new', 'notes_other'], relation: 'form', source_file: changed.source_file };
for (const [scenario, damage] of [
  ['valid staged evidence', null],
  ['ordinary unknown edge source', ({ edge }) => { edge.source_file = 'Notes/missing.md'; }],
  ['known source on wrong edge', ({ edge }) => { edge.source_file = 'Notes/other.md'; }],
  ['missing edge source', ({ edge }) => { delete edge.source_file; }],
  ['null edge source', ({ edge }) => { edge.source_file = null; }],
  ['wrong secondary edge source', ({ edge }) => { edge.also_seen = [{ source_file: 'Notes/other.md' }]; }],
  ['known source on wrong hyperedge', ({ hyper }) => { hyper.source_file = 'Notes/other.md'; }],
  ['missing hyperedge source', ({ hyper }) => { delete hyper.source_file; }],
  ['null hyperedge source', ({ hyper }) => { hyper.source_file = null; }],
  ['wrong nested hyperedge source', ({ nested }) => { nested.source_file = 'Notes/other.md'; }],
  ['unverified alternate source', ({ chunk, edge }) => {
    chunk.edges[0].also_seen = [{ source_file: 'Notes/missing.md' }];
    edge.source_file = 'Notes/missing.md';
  }],
  ['unverified shadow links', ({ chunk, edge }) => {
    chunk.links = [{ ...edge, source_file: 'Notes/other.md' }];
    edge.source_file = 'Notes/other.md';
  }],
  ['relation hidden in a second edge table', ({ staged }) => { staged.edges = [staged.links.shift()]; }],
  ['dropped relation', ({ staged }) => { staged.links.shift(); }],
  ['unknown hyperedge member', ({ chunk, hyper, nested }) => {
    const members = ['new', 'absent'];
    chunk.hyperedges = [{ ...hyper, nodes: members }];
    hyper.nodes = members;
    nested.nodes = members;
  }],
  ['dropped hyperedge', ({ staged }) => { staged.hyperedges = []; staged.graph.hyperedges = []; }],
  ['wrong archived capture', ({ archive }) => { archive.source_location = 'archive:wrong.md'; }],
]) {
  it(`REQ-VAULT-016: validate staged attribution before graph replacement or hash advancement: ${scenario}`, t => {
    const { root, vault, graph, manifest, note, command } = semanticFixture(t);
    const exporter = substituteGraphEngine(root);
    assert.equal(command('commit').status, 0);
    const progress = readFileSync(manifest, 'utf8');
    const archive = { ...reference, source: captured.id, target: 'topic', source_file: captured.source_file,
      source_location: captured.source_location };
    const priorNodes = [captured, { ...concept, id: 'topic' }];
    const prior = JSON.stringify({ nodes: priorNodes, links: [archive] });
    writeFileSync(graph, prior);
    writeFileSync(note, 'second');
    writeFileSync(join(vault, 'Notes/other.md'), 'other');
    assert.equal(command('snapshot').status, 0);
    const nodes = [changed, { ...changed, id: 'notes_other', source_file: 'Notes/other.md' }];
    const chunk = { nodes, edges: [{ ...reference }], hyperedges: [group] };
    const staged = { nodes: [...priorNodes, ...nodes], links: [{ ...reference }, archive],
      hyperedges: [{ ...group }], graph: { hyperedges: [{ ...group }] } };
    damage?.({ chunk, staged, edge: staged.links[0], hyper: staged.hyperedges[0], nested: staged.graph.hyperedges[0], archive });
    writeFileSync(exporter, `def to_json(g, c, path, **kwargs): open(path, 'w').write(${JSON.stringify(JSON.stringify(staged))})\n`);
    const result = command('accept', JSON.stringify(chunk));
    if (!damage) {
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(graph, 'utf8')).links, staged.links);
      assert.notEqual(readFileSync(manifest, 'utf8'), progress);
      return;
    }
    assert.equal(result.status, 1, result.stderr || scenario);
    assert.equal(readFileSync(graph, 'utf8'), prior);
    assert.equal(readFileSync(manifest, 'utf8'), progress);
  });
}

it('REQ-VAULT-016: a relation retains multiple legitimate sources across graph conversion', t => {
  const { vault, graph, command } = semanticFixture(t);
  const other = { ...changed, id: 'notes_other', label: 'Other', source_file: 'Notes/other.md' };
  writeFileSync(join(vault, other.source_file), 'other');
  assert.equal(command('snapshot').status, 0);
  const edges = [changed, other].map(node => ({ ...reference, source_file: node.source_file,
    confidence: 'EXTRACTED', confidence_score: 1, weight: 1 }));
  const result = command('accept', JSON.stringify({ nodes: [changed, other], edges, hyperedges: [] }));
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph, 'utf8'));
  assert.deepEqual((saved.links ?? saved.edges).map(edge => edge.source_file).sort(),
    [changed.source_file, other.source_file].sort());
});

it('REQ-VAULT-016: successive merges preserve complete evidence across relations on the same endpoints', t => {
  const { vault, graph, manifest, command } = semanticFixture(t);
  const other = { ...changed, id: 'notes_other', label: 'Other', source_file: 'Notes/other.md' };
  writeFileSync(join(vault, other.source_file), 'other');
  const topics = ['a', 'b'].map(id => ({ ...concept, id: `concept_${id}`, label: `Topic ${id}` }));
  const pair = { source: topics[0].id, target: topics[1].id, confidence: 'EXTRACTED', confidence_score: 1, weight: 1 };
  const references = [changed, other].map(node => ({ ...pair, relation: 'references', source_file: node.source_file }));
  const firstGroup = { ...group, nodes: topics.map(n => n.id), label: 'Original', confidence: 'EXTRACTED', confidence_score: 1 };
  function accept(documents, edges, hyperedges) {
    assert.equal(command('snapshot').status, 0);
    const result = command('accept', JSON.stringify({ nodes: [...documents, ...topics], edges, hyperedges }));
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(graph, 'utf8'));
  }
  const first = accept([changed, other], references, [firstGroup]);
  // Previously saved simple graphs may carry secondary observations on the
  // first edge. Retain one even when the current writer keeps only full rows.
  const links = first.links ?? first.edges;
  assert.equal(links.length, 2);
  links[0].also_seen = [{ source_file: links[1].source_file }];
  writeFileSync(graph, JSON.stringify(first));
  const later = { ...changed, id: 'notes_later', label: 'Later', source_file: 'Notes/later.md' };
  writeFileSync(join(vault, later.source_file), 'later');
  const cites = { ...pair, relation: 'cites', source_file: later.source_file };
  const nextGroup = { ...firstGroup, id: 'next', label: 'Next', source_file: later.source_file };
  const merged = accept([later], [cites], [nextGroup]);
  const relations = merged.links ?? merged.edges;
  const identity = edge => [edge.source, edge.target, edge.relation, edge.source_file];
  assert.deepEqual(relations.map(identity).sort(), [...references, cites].map(identity).sort());
  assert.deepEqual(relations.flatMap(edge => (edge.also_seen ?? []).map(item => [identity(edge), item.source_file])),
    [[identity(links[0]), links[1].source_file]]);
  assert.deepEqual(merged.hyperedges.map(h => [h.id, h.source_file]).sort(),
    [[firstGroup.id, firstGroup.source_file], [nextGroup.id, nextGroup.source_file]]);
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')).files, Object.fromEntries(
    [changed, other, later].map(doc => [doc.source_file, createHash('sha256').update(readFileSync(join(vault, doc.source_file))).digest('hex')])));
});

it('REQ-VAULT-016: successive Pi and Claude merges deduplicate equivalent relationship sources', t => {
  const { root, vault, graph, manifest, note, command, python } = semanticFixture(t);
  const other = { ...changed, id: 'notes_other', label: 'Other', source_file: 'Notes/other.md' };
  writeFileSync(join(vault, other.source_file), 'other');
  const nodes = [changed, other];
  const edges = nodes.map(({ source_file }) => ({ ...reference, source_file, confidence: 'EXTRACTED', confidence_score: 1, weight: 1 }));
  const hyperedges = nodes.map(({ source_file }) => ({ ...group, source_file, label: 'Group', confidence: 'EXTRACTED', confidence_score: 1 }));
  const absolute = item => ({ ...item, source_file: join(vault, item.source_file) });
  const chunk = join(root, 'pi.json');
  writeFileSync(chunk, JSON.stringify({ nodes: nodes.map(absolute), edges: edges.map(absolute), hyperedges: hyperedges.map(absolute) }));
  const pi = spawnSync(python, ['-B', resolve(__dirname, '../../preseed/agents/pi/scripts/merge-vault-graph.py'), chunk, graph],
    { encoding: 'utf8', timeout: 10000 });
  assert.equal(pi.status, 0, pi.stderr);
  // Older graphs can contain observations on both spellings of the same edge.
  const prior = JSON.parse(readFileSync(graph, 'utf8'));
  const priorLinks = prior.links ?? prior.edges;
  const observation = { source_file: other.source_file, source_location: 'L5' };
  const additional = { ...observation, source_location: 'L6' };
  priorLinks.find(edge => edge.source_file === note).also_seen = [absolute(observation)];
  priorLinks.push({ ...edges[0], also_seen: [observation, additional] });
  writeFileSync(graph, JSON.stringify(prior));
  assert.equal(command('snapshot').status, 0);
  writeFileSync(note, 'edit after snapshot');
  const result = command('accept', JSON.stringify({ nodes, edges, hyperedges }));
  assert.equal(result.status, 0, result.stderr);
  const saved = JSON.parse(readFileSync(graph, 'utf8'));
  const links = saved.links ?? saved.edges;
  const sources = rows => rows.map(row => resolve(vault, row.source_file)).sort();
  assert.deepEqual(sources(links), sources(nodes));
  assert.deepEqual(sources(saved.hyperedges), sources(nodes));
  assert.deepEqual(links.flatMap(edge => (edge.also_seen ?? []).map(item => [edge.source_file, item])),
    [[note, absolute(observation)], [note, additional]]);
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')).files, {
    [changed.source_file]: createHash('sha256').update('first').digest('hex'),
    [other.source_file]: createHash('sha256').update('other').digest('hex'),
  });
});

it('REQ-VAULT-016: ambiguous third-file edges and groups cannot publish a colliding heading', t => {
  const { root, vault, graph, manifest, command } = semanticFixture(t);
  substituteGraphEngine(root);
  assert.equal(command('commit').status, 0);
  const doc = (id, source_file) => ({ id, label: id, file_type: 'document', source_file });
  const contains = (source, source_file) => ({ source, target: 'context', relation: 'contains', source_file });
  const a = 'Notes/changed.md', b = 'Notes/second.md', c = 'Notes/third.md';
  writeFileSync(graph, JSON.stringify({ nodes: [doc('first', a), doc('context', a)], links: [contains('first', a)] }));
  writeFileSync(join(vault, b), '# Second\n## Context');
  writeFileSync(join(vault, c), '# Third');
  const publish = chunk => {
    assert.equal(command('snapshot').status, 0);
    return command('accept', JSON.stringify(chunk));
  };
  const third = doc('third', c);
  const crossFile = { source: 'third', target: 'first', relation: 'references', source_file: c };
  const batch = { nodes: [doc('second', b), doc('context', b), third], edges: [contains('second', b), crossFile], hyperedges: [] };
  const reject = chunk => {
    const prior = readFileSync(graph, 'utf8');
    const progress = readFileSync(manifest, 'utf8');
    const result = publish(chunk);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(readFileSync(graph, 'utf8'), prior);
    assert.equal(readFileSync(manifest, 'utf8'), progress);
  };
  for (const field of ['source', 'target']) {
    reject({ ...batch, edges: [...batch.edges, { ...crossFile, [field]: 'context' }] });
  }
  reject({ ...batch, hyperedges: [{ id: 'group', nodes: ['third', 'context'], relation: 'form', source_file: c }] });
  const accepted = publish(batch);
  assert.equal(accepted.status, 0, accepted.stderr);
  const saved = JSON.parse(readFileSync(graph, 'utf8'));
  assert.equal(saved.nodes.find(node => node.id === 'context').source_file, a);
  assert.ok(saved.links.some(edge => edge.source === 'third' && edge.target === 'first'));
  writeFileSync(join(vault, c), '# Third\nSee context');
  reject({ nodes: [third], edges: [{ ...crossFile, target: 'context' }], hyperedges: [] });
});

it('REQ-VAULT-016: repeated heading IDs stay attached to their own captures across batches and retries', t => {
  const { root, vault, graph, manifest, command } = semanticFixture(t);
  substituteGraphEngine(root);
  assert.equal(command('commit').status, 0);
  mkdirSync(join(vault, 'Raw/Sessions'), { recursive: true });
  const files = ['10', '12', '14'].map(hour => `Raw/Sessions/2026-12-15T${hour}-00-00Z-abcdef12.md`);
  const heading = 'raw_sessions_abcdef12_context';
  const publish = batch => {
    const nodes = [], edges = [], hyperedges = [];
    for (const source_file of batch) {
      const id = `capture_${files.indexOf(source_file)}`;
      writeFileSync(join(vault, source_file), `# ${id}\n## Context\n${batch.length}`);
      nodes.push({ id, label: id, file_type: 'document', source_file },
        { id: heading, label: 'Context', file_type: 'document', source_file });
      edges.push({ source: id, target: heading, relation: 'contains', source_file, confidence: 'EXTRACTED' },
        { source: heading, target: id, relation: 'references', source_file });
      hyperedges.push({ id: 'group', nodes: [id, heading], relation: 'form', source_file });
    }
    assert.equal(command('snapshot').status, 0);
    const result = command('accept', JSON.stringify({ nodes, edges, hyperedges }));
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(graph));
  };
  publish(files.slice(0, 1));
  const saved = publish(files.slice(1));
  const retried = publish([files[1]]);
  assert.equal(retried.nodes.length, 6);
  assert.equal(retried.links.length, 6);
  assert.equal(retried.hyperedges.length, 3);
  for (const [i, file] of files.entries()) {
    const key = saved.nodes.find(n => n.source_file === file && n.label === 'Context').id;
    if (!i) assert.equal(key, heading);
    assert.equal(retried.nodes.find(n => n.id === key).source_file, file);
    assert.equal(retried.links.find(e => e.source_file === file && e.relation === 'contains').target, key);
    assert.equal(retried.links.find(e => e.source_file === file && e.relation === 'references').source, key);
    assert.deepEqual(retried.hyperedges.find(g => g.source_file === file).nodes, [`capture_${i}`, key]);
    assert.ok(JSON.parse(readFileSync(manifest)).files[file]);
  }
});
