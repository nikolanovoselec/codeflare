import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  realpathSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import {
  EXTRACTION_MAX_TURNS, isGraphifyExtractionChunk, isVaultExcludedPath, parseVaultExtractRequest, vaultAttemptId, vaultEvidenceSpoolRoot, vaultGraphRevision, withVaultClaim,
} from '../extensions/memory-vault-helpers.ts';

// Leave room below Pi Bash's 51,200-byte / 2,000-line bounds, including framing.
const PAGE_BYTES = 50_500;
const PAGE_LFS = 1_940;
const PAGE_LIMIT = EXTRACTION_MAX_TURNS - 2; // Commit, then native tool-free finish.
const TEXT_EXTENSION = /\.(?:md|txt|json|yaml|yml)$/i;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lineBreaks = (text) => text.split('\n').length - 1;
const encodeHeader = (record, bytes = 0) => `FILE ${JSON.stringify({ ...record, bytes: String(bytes).padStart(5, '0') })}\n`;
const pageStart = (n, count, receipt) => `VAULT EVIDENCE ${n}/${count} ${receipt}\n`;
const pageEnd = (n, count) => `VAULT END ${n}/${count}\n`;
const spoolHeader = (spool) => `VAULT SPOOL ${spool}\n`;
const budgetError = () => new Error('Vault evidence does not fit the five-page budget');

function readText(path, budget) {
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
    return { text: decoder.decode(buffer.subarray(0, used)), bytes: used };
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

function buildPages(request, prompt, root, attemptId) {
  const framingBytes = Buffer.byteLength(pageStart(1, PAGE_LIMIT, '0'.repeat(64)) + pageEnd(1, PAGE_LIMIT));
  const firstPrefix = prompt + spoolHeader(join(root, 'page-XXXXXX'));
  const pages = [{ body: '', bytes: framingBytes + Buffer.byteLength(firstPrefix), lfs: 2 + lineBreaks(firstPrefix) }];
  let page = pages[0];
  let readBudget = PAGE_BYTES * PAGE_LIMIT;
  for (const path of request.changedFiles) {
    const type = TEXT_EXTENSION.test(path) ? 'text' : 'metadata';
    const { text, bytes } = type === 'text' ? readText(path, readBudget) : { text: '', bytes: 0 };
    readBudget -= bytes;
    const [newline, escape] = foldMarkers(text);
    let index = 0;
    let offset = 0;
    do {
      const record = { path, type, offset, newline, escape };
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

export function runVaultEvidence(args, { vaultRoot, tempRoot, emit, chunk }) {
  const [operation, first, second, attemptId] = args;
  if (operation === 'start' && args.length === 4) {
    const snapshot = readFileSync(second, 'utf8');
    const request = parseVaultExtractRequest(JSON.parse(snapshot));
    const reminder = Number(attemptId.split('.')[1] ?? 0);
    if (!request || vaultAttemptId(request.requestId, reminder) !== attemptId || new Set(request.changedFiles).size !== request.changedFiles.length
      || request.changedFiles.some((path) => path.includes('\0') || path.endsWith('/')
        || path !== normalize(path) || isVaultExcludedPath(vaultRoot, path))) {
      throw new Error('Invalid Vault extraction snapshot');
    }
    // Retire abandoned pages even when the audit fails. Never reach forward:
    // a delayed earlier worker can start after its successor has begun reading.
    const root = vaultEvidenceSpoolRoot(tempRoot, request.requestId, reminder);
    for (let index = 0; index <= reminder; index++) {
      rmSync(vaultEvidenceSpoolRoot(tempRoot, request.requestId, index), { force: true, recursive: true });
    }
    // Check inside the first worker call, never in the interactive Pi process.
    let recovery = '';
    if (request.changedFiles.length || request.archived) {
      const revision = vaultGraphRevision(vaultRoot);
      const audit = spawnSync('nice', ['-n', '19', 'python3', '-IBS', join(import.meta.dirname, 'merge-vault-graph.py'),
        '--recovery-options', join(vaultRoot, 'graphify-out', 'vault-graph.json')], { encoding: 'utf8', timeout: 30_000, maxBuffer: 16_384 });
      if (audit.status !== 0) {
        // Only the verifier's structured result can stop retries. Never infer
        // a persistent failure from stderr, note content or an agent summary.
        if (audit.status === 1 && audit.stdout && revision && revision === vaultGraphRevision(vaultRoot)) {
          const failure = JSON.parse(audit.stdout);
          if (failure.code === 'vault_graph_missing_sources') {
            mkdirSync(root, { mode: 0o700 });
            try {
              const published = withVaultClaim(spawnSync, second, () => {
                if (readFileSync(second, 'utf8') !== snapshot || vaultGraphRevision(vaultRoot) !== revision) return false;
                writeFileSync(join(root, 'blocked.json'), JSON.stringify({ ...failure, attemptId, revision,
                  stagedManifestHash: request.stagedManifestHash }), { flag: 'wx', mode: 0o600 });
                return true;
              }, 'worker');
              if (!published) throw new Error('Vault extraction snapshot changed or unavailable');
            } catch (error) {
              rmSync(root, { force: true, recursive: true });
              throw error;
            }
          }
        }
        throw new Error(audit.stderr?.trim() || 'Vault graph audit did not complete');
      }
      if (audit.stdout) recovery = `VAULT RECOVERY ${audit.stdout}`;
    }
    const prompt = readFileSync(first, 'utf8').trimEnd() + '\n' + recovery
      + (request.archived && !request.changedFiles.length ? 'VAULT ARCHIVE ONLY\n' : '');
    if (!request.changedFiles.length && !request.archived) {
      emit(prompt + 'VAULT EVIDENCE NO CHANGES\n');
      return;
    }
    // Build everything before releasing any bytes. Overflow, unreadable text,
    // or invalid UTF-8 cannot produce a partial successful delivery.
    const pages = buildPages(request, prompt, root, attemptId);
    mkdirSync(root, { mode: 0o700 });
    try {
      // If retirement already swept this directory, discard it again. A later
      // sweep removes the directory under us; no writes below recreate it.
      if (readFileSync(second, 'utf8') !== snapshot) throw new Error('Vault extraction snapshot changed');
      const spool = mkdtempSync(join(root, 'page-'));
      pages.slice(1).forEach(({ text }, i) => writeFileSync(join(spool, String(i + 2)), text, { mode: 0o600 }));
      writeFileSync(join(spool, 'state'), JSON.stringify({ request, attemptId, seen: 1, receipts: pages.map(({ receipt }) => receipt) }), { mode: 0o600 });
      emit(prompt + spoolHeader(spool) + pages[0].text);
    } catch (error) {
      rmSync(root, { force: true, recursive: true });
      throw error;
    }
    return;
  }

  if (!['next', 'prepare'].includes(operation) || args.length !== 3) throw new Error('Invalid Vault evidence command');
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
  const graph = JSON.parse(chunk());
  if (!isGraphifyExtractionChunk(graph)) throw new Error('Invalid canonical Vault graph chunk');
  if (graph.archived !== undefined) throw new Error('Archive mappings are root-owned');
  if (state.request.archived) graph.archived = state.request.archived;
  const allowed = new Set(state.request.changedFiles);
  if ([...graph.nodes, ...graph.edges, ...graph.hyperedges].some(({ source_file }) => source_file !== null && !allowed.has(source_file))) {
    throw new Error('Vault graph provenance is outside the frozen request');
  }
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
