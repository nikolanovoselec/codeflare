// Enforce the Worker bundle size budget from wrangler's own dry-run output.
//
// Keep the internal gzip regression budget distinct from the platform's
// uncompressed module ceiling, also checked on the actual multipart bytes.
import { appendFileSync, readFileSync } from 'node:fs';

const limitKiB = 64 * 1024;
const budgetKiB = 6800;

const [, , logPath] = process.argv;

function fail(msg) {
  console.error(`::error::bundle-size gate: ${msg}`);
  process.exit(1);
}

let log;
try {
  log = readFileSync(logPath, 'utf8');
} catch (e) {
  fail(`cannot read ${logPath} (${e.message})`);
}

// Wrangler colourises and may wrap; match the numbers, not the layout.
// matchAll, not match: a log carrying two measurements — a retried dry run, or
// a multi-environment one — would otherwise gate on whichever printed FIRST
// rather than on the largest, so a bundle that grew past budget on the second
// pass could pass on the first pass's number. Ambiguity here is a
// misconfiguration, so it fails rather than picking.
const matches = [...log.matchAll(/Total Upload:\s*([\d.]+)\s*KiB\s*\/\s*gzip:\s*([\d.]+)\s*KiB/gi)];
if (matches.length > 1) {
  fail(`wrangler printed ${matches.length} "Total Upload" lines; refusing to guess which bundle this gate is measuring`);
}
const m = matches[0];
if (!m) {
  fail(
    'wrangler printed no "Total Upload: … / gzip: …" line — the dry run did not produce a bundle, so its size is unverified',
  );
}

const rawKiB = Number(m[1]);
const gzipKiB = Number(m[2]);
if (!Number.isFinite(rawKiB) || !Number.isFinite(gzipKiB) || rawKiB <= 0 || gzipKiB <= 0) {
  fail(`parsed a nonsensical size from wrangler output: raw=${m[1]} gzip=${m[2]}`);
}

const summary = [
  '## Worker bundle size',
  `Uncompressed: ${rawKiB.toFixed(1)} KiB (platform limit: ${limitKiB} KiB)`,
  `Gzipped: ${gzipKiB.toFixed(1)} KiB (regression budget: ${budgetKiB} KiB)`,
].join('\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
console.log(summary);
if (rawKiB > limitKiB) fail(`Uncompressed Worker exceeds ${limitKiB} KiB`);
if (!Number.isFinite(budgetKiB) || budgetKiB <= 0 || gzipKiB > budgetKiB) fail(`Gzipped Worker exceeds ${budgetKiB} KiB`);
