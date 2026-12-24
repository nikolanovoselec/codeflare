import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  realpathSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  EXTRACTION_MAX_TURNS, VAULT_BATCH_BYTES, GRAPHIFY_NODE_METADATA, graphifyExtractionIssue, graphifyRecordIssue, isVaultExcludedPath, parseVaultExtractRequest, vaultAttemptId, vaultEvidenceSpoolRoot, vaultGraphRevision, vaultCandidateRevision, withVaultClaim,
} from '../extensions/memory-vault-helpers.ts';

// Leave room below Pi Bash's 51,200-byte / 2,000-line bounds, including framing.
const PAGE_BYTES = 50_500;
const PAGE_LFS = 1_940;
const PAGE_LIMIT = EXTRACTION_MAX_TURNS - 2; // Commit, then native tool-free finish.

// Only a large changed source needs shorter wire rows. Never change the
// regular prompt or the persisted format, including recovery-only receipts.
const compactInput = `VAULT COMPACT INPUT: For this large note, shorten the prepare heredoc only. Instead of top-level nodes and edges, send one section per changed file:
{"sources":[{"source_file":"<exact absolute path>","nodes":[["doc_id","Title","document"],["concept_topic","Topic","concept"]],"edges":[["doc_id","concept_topic","references","EXTRACTED",1]]}],"hyperedges":[],"input_tokens":0,"output_tokens":0}
Node rows: [id,label,file_type]. Edge rows: [source,target,relation,confidence,confidence_score]. Use concise stable IDs. The helper expands rows before validation with the section path (null for concepts), null metadata and unit weights. All evidence, recovery, coverage, locked merge and rename rules still apply.
`;

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lineBreaks = (text) => text.split('\n').length - 1;
const encodeHeader = (record, bytes = 0) => `FILE ${JSON.stringify({ ...record, bytes: String(bytes).padStart(5, '0') })}\n`;
const pageStart = (n, count, receipt) => `VAULT EVIDENCE ${n}/${count} ${receipt}\n`;
const pageEnd = (n, count) => `VAULT END ${n}/${count}\n`;
const spoolHeader = (spool) => `VAULT SPOOL ${spool}\n`;
const budgetError = () => new Error('Vault evidence does not fit the five-page budget');

function readBytes(path, budget) {
  // The scanner selects ordinary files only. Recheck before reading a path
  // that may have been replaced since the root froze the request.
  if (realpathSync(path) !== path) throw new Error('Vault text path is not canonical');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Vault text path is not a regular file');
    if (stat.size > budget) throw budgetError();
    const buffer = Buffer.alloc(budget + 1);
    let used = 0;
    while (used < buffer.length) {
      const count = readSync(fd, buffer, used, buffer.length - used, null);
      if (count === 0) break;
      used += count;
    }
    if (used > budget) throw budgetError();
    return buffer.subarray(0, used);
  } finally {
    closeSync(fd);
  }
}

// Reserve the two least frequent printable markers. An unescaped newline
// marker represents LF; escaped literals and raw line breaks survive unchanged.
function foldMarkers(text) {
  const counts = new Map(Array.from('~^|!%&*+=;:@?`_><#$"\'(),-./[]\\{}0123456789', (char) => [char, 0]));
  for (const char of text) if (counts.has(char)) counts.set(char, counts.get(char) + 1);
  return [...counts.keys()].sort((a, b) => counts.get(a) - counts.get(b)).slice(0, 2);
}

// Use the verifier's original Unicode character ranges. Never skip a page
// candidate while leaving its index selectable in a recovery question.
function excerpts(text, spans) {
  const windows = new Set();
  const chars = Array.from(text);
  for (const [first, end] of spans) {
    if (first < 0 || end <= first || end > chars.length) throw new Error('context');
    const start = Math.max(0, first - 500);
    windows.add(`[Excerpt at character ${start}]\n${chars.slice(start, end + 500).join('')}`);
  }
  return [...windows].join('\n');
}

function reviewInputs(changed, questions, vaultRoot, revisions) {
  const sources = new Map();
  for (const { spans, sources: options } of questions) {
    for (const [index, source] of options.entries()) {
      const path = resolve(vaultRoot, source);
      if (!/\.md$/i.test(source) || source.includes('\0') || source.split('/').includes('..') || isVaultExcludedPath(vaultRoot, path)) throw new Error('excluded');
      if (!sources.has(path)) {
        if (sources.size >= 64) throw new Error('budget');
        sources.set(path, []);
        revisions[path] = vaultCandidateRevision(vaultRoot, path);
      }
      sources.get(path).push(spans[index]);
    }
  }
  const inputs = [];
  let available = PAGE_BYTES * PAGE_LIMIT;
  for (const path of changed) {
    const bytes = readBytes(path, available);
    available -= bytes.length;
    const text = decoder.decode(bytes);
    if (sources.delete(path) && !text.trim()) throw new Error('unreadable');
    inputs.push({ path, type: 'text', text });
  }
  let remaining = 8 * 1024 * 1024;
  const share = Math.max(0, available - 32_000) / sources.size;
  for (const [path, spans] of sources) {
    if (!/^\d+:/.test(revisions[path])) throw new Error('unreadable');
    const bytes = readBytes(path, remaining);
    remaining -= bytes.length;
    let text = decoder.decode(bytes);
    if (!text.trim()) throw new Error('unreadable');
    const excerpt = bytes.length > share;
    if (excerpt) text = excerpts(text, spans);
    inputs.push({ path, type: 'text', recoveryOnly: true, excerpt, text });
  }
  return inputs;
}

function buildPages(inputs, prompt, root, attemptId) {
  const framingBytes = Buffer.byteLength(pageStart(1, PAGE_LIMIT, '0'.repeat(64)) + pageEnd(1, PAGE_LIMIT));
  const firstPrefix = prompt + spoolHeader(join(root, 'page-XXXXXX'));
  const pages = [{ body: '', bytes: framingBytes + Buffer.byteLength(firstPrefix), lfs: 2 + lineBreaks(firstPrefix) }];
  let page = pages[0];
  if (page.bytes > PAGE_BYTES || page.lfs > PAGE_LFS) throw budgetError();
  for (const { text, ...input } of inputs) {
    const [newline, escape] = foldMarkers(text);
    let index = 0;
    let offset = 0;
    do {
      const record = { ...input, offset, newline, escape };
      const headerBytes = Buffer.byteLength(encodeHeader(record)) + 1;
      if (page.bytes + headerBytes + (index < text.length ? 4 : 0) > PAGE_BYTES || page.lfs + 2 > PAGE_LFS) {
        if (pages.length === PAGE_LIMIT) throw budgetError();
        page = { body: '', bytes: framingBytes, lfs: 2 };
        pages.push(page);
      }
      if (page.bytes + headerBytes + (index < text.length ? 4 : 0) > PAGE_BYTES) throw budgetError();
      const limit = PAGE_BYTES - page.bytes - headerBytes;
      let content = '';
      let encodedBytes = 0;
      let lfs = 0;
      // Iterate complete code points and emit whole escape sequences, even
      // at a page boundary. Track the original byte offset for provenance.
      for (const char of text.slice(index)) {
        const encoded = char === newline || char === escape ? escape + char
          : char === '\n' && page.lfs + 2 + lfs >= PAGE_LFS - 2 ? newline : char;
        const width = Buffer.byteLength(encoded);
        if (encodedBytes + width > limit) break;
        content += encoded;
        encodedBytes += width;
        offset += Buffer.byteLength(char);
        index += char.length;
        if (encoded === '\n') lfs++;
      }
      page.body += encodeHeader(record, encodedBytes) + content + '\n';
      page.bytes += headerBytes + encodedBytes;
      page.lfs += 2 + lfs;
    } while (index < text.length);
  }
  return pages.map(({ body }, i) => {
    const n = i + 1;
    const receipt = createHash('sha256').update(`${attemptId}:${n}:${pages.length}\n${body}`).digest('hex');
    return { receipt, text: pageStart(n, pages.length, receipt) + body + pageEnd(n, pages.length) };
  });
}

function publishBlock(root, execution, request, attemptId, revision, vaultRoot, failure) {
  mkdirSync(root, { mode: 0o700, recursive: true });
  const published = withVaultClaim(spawnSync, execution, () => {
    if (JSON.stringify(parseVaultExtractRequest(JSON.parse(readFileSync(execution, 'utf8')))) !== JSON.stringify(request)
      || !revision || vaultGraphRevision(vaultRoot) !== revision) return false;
    writeFileSync(join(root, 'blocked.json'), JSON.stringify({ ...failure, attemptId, revision,
      stagedManifestHash: request.stagedManifestHash }), { flag: 'wx', mode: 0o600 });
    return true;
  }, 'worker');
  if (!published) {
    try { rmdirSync(root); } catch { /* never remove another worker's evidence */ }
    throw new Error('Vault extraction snapshot changed or unavailable');
  }
}

// Normalize only worker input, never saved receipts or free text and identifiers.
function normalizeNumber(row, key) {
  const value = row[key];
  if (typeof value !== 'string') return;
  const decimal = value.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(decimal)) row[key] = Number(decimal);
}

// Keep repeated file paths and mechanical fields out of the timed model response.
// The existing canonical validators and coverage checks still own admission.
function expandSources(graph, allowed) {
  const { sources, ...result } = graph;
  if (!Array.isArray(sources) || 'nodes' in graph || 'edges' in graph) throw new Error('Invalid compact Vault chunk');
  result.nodes = [];
  result.edges = [];
  for (const section of sources) {
    if (!allowed.has(section?.source_file)) throw new Error('Vault graph provenance is outside the frozen request');
    const { source_file, nodes, edges } = section;
    if (!Array.isArray(nodes) || !Array.isArray(edges)) throw new Error('Invalid compact Vault section');
    for (const row of nodes) {
      if (!Array.isArray(row) || row.length !== 3) throw new Error('Invalid compact Vault node');
      const [id, label, file_type] = row;
      result.nodes.push({ id, label, file_type, source_file: file_type === 'concept' ? null : source_file });
    }
    for (const row of edges) {
      if (!Array.isArray(row) || row.length !== 5) throw new Error('Invalid compact Vault edge');
      const [source, target, relation, confidence, confidence_score] = row;
      result.edges.push({ source, target, relation, confidence, confidence_score, source_file });
    }
  }
  return result;
}

function prepareWorkerGraph(raw, files, emit) {
  let graph;
  try { graph = JSON.parse(raw); } catch { throw new Error('Invalid Vault graph JSON'); }
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) throw new Error('Invalid canonical Vault graph chunk: expected an object');
  if (!Object.hasOwn(graph, 'hyperedges')) graph.hyperedges = [];
  normalizeNumber(graph, 'input_tokens');
  normalizeNumber(graph, 'output_tokens');
  const allowed = new Set(files);
  if (Object.hasOwn(graph, 'sources')) graph = expandSources(graph, allowed);
  let skipped;
  for (const group of ['nodes', 'edges', 'hyperedges']) {
    if (!Array.isArray(graph[group])) continue;
    graph[group] = graph[group].filter((row, index, rows) => {
      if (typeof row?.source_file === 'string' && !allowed.has(row.source_file)) {
        throw new Error(`${group}[${index}].source_file: Vault graph provenance is outside the frozen request`);
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) return true;
      if (group === 'nodes') {
        if (typeof row.file_type === 'string') row.file_type = row.file_type.trim().toLowerCase();
        for (const key of GRAPHIFY_NODE_METADATA) if (!Object.hasOwn(row, key)) row[key] = null;
        return true;
      }
      if (typeof row.relation === 'string') row.relation = row.relation.trim().toLowerCase().replace(/[ -]+/g, '_');
      if (typeof row.confidence === 'string') row.confidence = row.confidence.trim().toUpperCase();
      normalizeNumber(row, 'confidence_score');
      if (group === 'edges') {
        if (!Object.hasOwn(row, 'source_location')) row.source_location = null;
        if (!Object.hasOwn(row, 'weight')) row.weight = 1;
        normalizeNumber(row, 'weight');
      }
      // One bad relationship need not discard the others. Never drop a
      // document, accept missing provenance or discard an entire collection.
      if (rows.length < 2 || !allowed.has(row.source_file)) return true;
      const issue = graphifyRecordIssue(group, index, row);
      if (!issue) return true;
      if (skipped) throw new Error(`Invalid canonical Vault graph chunk: ${issue}`);
      skipped = issue;
      return false;
    });
  }
  const issue = graphifyExtractionIssue(graph);
  if (issue) throw new Error(`Invalid canonical Vault graph chunk: ${issue}`);
  if (skipped) emit(`Skipped one malformed Vault relationship: ${skipped}\n`);
  return graph;
}

export function runVaultEvidence(args, { vaultRoot, tempRoot, emit, chunk, cacheDir = '/home/user/.cache/codeflare-hooks' }) {
  const [operation, first, second, attemptId] = args;
  if (operation === 'recheck' && args.length === 1) {
    const marker = join(cacheDir, 'vault-extract.pi.blocked.json');
    if (!withVaultClaim(spawnSync, marker, () => {
      const { requestId } = JSON.parse(readFileSync(marker, 'utf8'));
      vaultAttemptId(requestId, 0);
      writeFileSync(`${marker}.${requestId}.recheck`, '', { mode: 0o600, flag: 'wx' });
      return true;
    }, 'worker')) throw new Error('No current Vault block or recheck already requested');
    return;
  }
  if (operation === 'start' && args.length === 4) {
    const snapshot = readFileSync(second, 'utf8');
    const request = parseVaultExtractRequest(JSON.parse(snapshot), vaultRoot);
    const reminder = Number(attemptId.split('.')[1] ?? 0);
    if (!request || vaultAttemptId(request.requestId, reminder) !== attemptId) {
      throw new Error('Invalid Vault extraction snapshot');
    }
    // Retire abandoned pages even when the audit fails. Never reach forward:
    // a delayed earlier worker can start after its successor has begun reading.
    const root = vaultEvidenceSpoolRoot(tempRoot, request.requestId, reminder);
    for (let index = 0; index <= reminder; index++) {
      rmSync(vaultEvidenceSpoolRoot(tempRoot, request.requestId, index), { force: true, recursive: true });
    }
    // Check inside the first worker call, never in the interactive Pi process.
    let preview;
    const revision = vaultGraphRevision(vaultRoot);
    if (request.changedFiles.length || request.archived || request.reconcile) {
      const audit = spawnSync('nice', ['-n', '19', 'python3', '-IBS', join(import.meta.dirname, 'merge-vault-graph.py'),
        '--recovery-options', '--reconcile', join(vaultRoot, 'graphify-out', 'vault-graph.json')], { input: JSON.stringify(request.archived ?? {}), encoding: 'utf8', timeout: 30_000, maxBuffer: 16_384 });
      if (audit.status !== 0) {
        // Only the verifier's structured result can stop retries. Never infer
        // a persistent failure from stderr, note content or an agent summary.
        if (audit.status === 1 && audit.stdout && revision && revision === vaultGraphRevision(vaultRoot)) {
          const failure = JSON.parse(audit.stdout);
          if (failure.code === 'vault_graph_missing_sources' || failure.code === 'vault_recovery_blocked') {
            publishBlock(root, second, request, attemptId, revision, vaultRoot, failure);
          }
        }
        throw new Error(audit.stderr?.trim() || 'Vault graph audit did not complete');
      }
      if (audit.stdout) preview = JSON.parse(audit.stdout);
    }
    const review = preview && { digest: preview.digest, questions: preview.questions.map(({ subject, sources }) => ({ subject, sources })) };
    let prompt = readFileSync(first, 'utf8').trimEnd() + '\n'
      + (preview ? `VAULT RECOVERY ${JSON.stringify(review)}\n` : '')
      + ((request.archived || request.reconcile) && !request.changedFiles.length ? 'VAULT RECONCILE ONLY\n' : '');
    if (!request.changedFiles.length && !request.archived && !request.reconcile) {
      emit(prompt + 'VAULT EVIDENCE NO CHANGES\n');
      return;
    }
    // Build everything before releasing any bytes. Overflow, unreadable text,
    // or invalid UTF-8 cannot produce a partial successful delivery.
    const revisions = {};
    let pages;
    try {
      const inputs = reviewInputs(request.changedFiles, preview?.questions ?? [], vaultRoot, revisions);
      const large = inputs.some(input => !input.recoveryOnly && Buffer.byteLength(input.text) > VAULT_BATCH_BYTES);
      if (large) prompt += compactInput;
      pages = buildPages(inputs, prompt, root, attemptId);
    } catch (error) {
      if (!preview?.questions.length) throw error;
      const reason = ['excluded', 'context', 'budget'].includes(error.message) ? error.message
        : error.message === budgetError().message ? 'budget' : 'unreadable';
      publishBlock(root, second, request, attemptId, revision, vaultRoot, {
        code: 'vault_recovery_blocked', reason, revisions, counts: { question: preview.questions.length },
      });
      throw new Error(`Vault recovery evidence blocked: ${reason}`);
    }
    if (review) Object.assign(review, { revisions, pauseDependencies: preview.pauseDependencies, revision, execution: second });
    mkdirSync(root, { mode: 0o700 });
    try {
      // If retirement already swept this directory, discard it again. A later
      // sweep removes the directory under us; no writes below recreate it.
      if (readFileSync(second, 'utf8') !== snapshot) throw new Error('Vault extraction snapshot changed');
      const spool = mkdtempSync(join(root, 'page-'));
      pages.slice(1).forEach(({ text }, i) => writeFileSync(join(spool, String(i + 2)), text, { mode: 0o600 }));
      writeFileSync(join(spool, 'state'), JSON.stringify({ request, review, attemptId, seen: 1, receipts: pages.map(({ receipt }) => receipt) }), { mode: 0o600 });
      emit(prompt + spoolHeader(spool) + pages[0].text);
    } catch (error) {
      rmSync(root, { force: true, recursive: true });
      throw error;
    }
    return;
  }

  if (!['next', 'prepare', 'unsupported'].includes(operation) || args.length !== 3) throw new Error('Invalid Vault evidence command');
  const spool = first;
  const match = /^codeflare-vault-evidence-([a-f0-9-]{36})(?:\.([1-5]))?\/page-[a-zA-Z0-9]{6}$/i.exec(spool.slice(tempRoot.length + 1));
  const reminder = Number(match?.[2] ?? 0);
  if (!spool.startsWith(`${tempRoot}/`) || !match || dirname(spool) !== vaultEvidenceSpoolRoot(tempRoot, match[1], reminder)
    || realpathSync(spool) !== spool) throw new Error('Invalid Vault evidence spool');
  const statePath = join(spool, 'state');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  const owner = vaultAttemptId(match[1], reminder);
  if (state.request.requestId !== match[1] || (state.attemptId ?? state.request.requestId) !== owner) {
    throw new Error('Invalid Vault evidence owner');
  }
  if (second !== state.receipts[state.seen - 1]) throw new Error('Incorrect Vault evidence receipt');
  if (operation === 'next') {
    if (state.seen >= state.receipts.length) throw new Error('All Vault evidence pages have been delivered');
    const nextPath = join(spool, String(state.seen + 1));
    emit(readFileSync(nextPath, 'utf8'));
    unlinkSync(nextPath);
    writeFileSync(statePath, JSON.stringify({ ...state, seen: state.seen + 1 }));
    return;
  }

  if (state.seen !== state.receipts.length) throw new Error('Incomplete Vault evidence delivery');
  const review = state.review;
  if (operation === 'unsupported') {
    if (!review?.questions.length) throw new Error('No Vault recovery questions');
    publishBlock(dirname(spool), review.execution, state.request, owner, review.revision, vaultRoot, {
      code: 'vault_recovery_blocked', reason: 'unsupported', revisions: { ...review.pauseDependencies, ...review.revisions },
      counts: { question: review.questions.length },
    });
    rmSync(spool, { force: true, recursive: true });
    return;
  }
  const graph = prepareWorkerGraph(chunk(), state.request.changedFiles, emit);
  if (review) {
    const choices = graph.recovery?.choices;
    if (graph.recovery?.digest !== review.digest || !Array.isArray(choices) || choices.length !== review.questions.length
      || choices.some((choice, i) => !Number.isInteger(choice) || choice < 0 || choice >= review.questions[i].sources.length)) {
      throw new Error('Incomplete Vault recovery review');
    }
    graph.recovery = { digest: review.digest, choices, revisions: review.revisions };
  } else if (graph.recovery !== undefined) throw new Error('Unexpected Vault recovery');
  if (graph.reconcile !== undefined) throw new Error('Reconciliation is root-owned');
  graph.reconcile = true;
  if (graph.archived !== undefined) throw new Error('Archive mappings are root-owned');
  if (state.request.archived) graph.archived = state.request.archived;
  const documents = new Set(graph.nodes.filter((node) => node.file_type === 'document').map((node) => node.source_file));
  if (!state.request.changedFiles.every((path) => documents.has(path))) throw new Error('Incomplete Vault document coverage');
  const path = join(vaultRoot, 'graphify-out', `.graphify_chunk_${owner}.json.work`);
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, JSON.stringify(graph)); } finally { closeSync(fd); }
  rmSync(dirname(spool), { force: true, recursive: true });
}

if (import.meta.main) {
  try {
    runVaultEvidence(process.argv.slice(2), {
      vaultRoot: '/home/user/Vault', tempRoot: realpathSync(tmpdir()),
      emit: (value) => writeFileSync(1, value), chunk: () => readFileSync(0, 'utf8'),
    });
  } catch (error) {
    console.error(`Vault extraction evidence failed: ${error.message}`);
    process.exitCode = 1;
  }
}
