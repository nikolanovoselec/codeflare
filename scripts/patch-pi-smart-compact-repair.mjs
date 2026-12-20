#!/usr/bin/env node
// Image-only transform. Qualify new releases against the exact registry bundle.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const compactDigest = '64c375e09d740327d6471ea18fe47446393ae88841f74aa381625250b6257307';
const sessionDigest = '3f6543cf3bebd30f219c12f8fb4f2203d2b1ff0db9d9654d4c0ee50dd5362783';

function readBundle(directory, name, version, entrypoint, digest) {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  if (manifest.name !== name || manifest.version !== version) throw new Error(`Installed package does not match ${name}@${version}`);
  const extensions = manifest.pi?.extensions;
  if (!Array.isArray(extensions) || extensions.length !== 1 || extensions[0] !== entrypoint) {
    throw new Error(`Smart Compact ${name} Pi entrypoint must register only ${entrypoint}; review the image transform`);
  }
  const path = join(directory, entrypoint);
  if (!lstatSync(path).isFile()) throw new Error(`${name} entrypoint must be a regular file`);
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error(`Smart Compact ${name}@${version} source drift; review the image transform before bumping`);
  }
  return { path, source: bytes.toString('utf8') };
}

function substitute(source, from, to) {
  if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`Smart Compact image transform anchor changed: ${from.split('\n')[0]}`);
  }
  return source.replace(from, () => to);
}

// Both packages bundle a settings reader. Preserve local SQLite, still
// validate remote settings and accept the old managed defaults without rewriting
// settings.json or reporting the retired v10 switches on every session start.
function managedSettings(source) {
  const start = source.indexOf('if(e.memoryBackend==="local")');
  const end = source.indexOf('"memoryBackend"in e', start);
  if (start < 0 || end < 0) throw new Error('Smart Compact memory validation changed');
  source = substitute(source, source.slice(start, end), 'if(e.memoryBackend!=="local"&&');
  source = substitute(source, 'memoryBackend:"mnemopi",hindsightBaseUrl:', 'memoryBackend:"local",hindsightBaseUrl:');
  source = substitute(source, 'must be mnemopi|hindsight;', 'must be local|mnemopi|hindsight;');
  source = substitute(source, '["codexMaxCallMs",0],', '');
  source = substitute(source, '["contextAnchorStatusEnabled",!0]', '["contextAnchorStatusEnabled",!1]');
  source = substitute(source, '["adaptiveDamageFeedback",!1]', '["adaptiveDamageFeedback",!0]');
  return substitute(source, '["zeroCallEnabled",!0]', '["zeroCallEnabled",!1]');
}

function patchSmartCompact(expected, directory) {
  if (expected !== '11.1.0' || !directory) throw new Error(`Unsupported Smart Compact candidate ${expected ?? '(missing version)'}; review the repair-budget transform before bumping`);
  const compact = readBundle(directory, 'pi-smart-compact', expected, './dist/index.js', compactDigest);
  const session = readBundle(join(directory, '../pi-smart-session'), 'pi-smart-session', '0.1.0', './dist/extension.js', sessionDigest);
  // Session 0.1.0 falls back on invalid settings; Compact 11.1 pauses Memory.
  const navigation = substitute(managedSettings(session.source),
    "local|mnemopi|hindsight; using 'mnemopi'", "local|mnemopi|hindsight; using 'local'");
  let source = managedSettings(compact.source);
  function replace(from, to) { source = substitute(source, from, to); }

  // v11 composes the provider client for each run. Its minified identifiers are
  // private to the digest above. Keep the clock and budget owned by prepareRun.
  replace('let a=sm(n,e.mode,e);', `let a=sm(n,e.mode,e);
    const limit = n.codexMaxCallMs;
    if (Number.isSafeInteger(limit) && limit >= 5000 && limit <= 3600000) e.services.codexWatchdogMs = limit;
    e.services.codeflareAutomatic = e.flags.autoTriggered && !e.flags.skipCompact;`);
  // cacheOpts already resolves per-call overrides ahead of the run watchdog.
  // Only automatic reduction gets a different default and a fallback reserve.
  replace('async function Ba(e,t,n,o,r){', `
const CODEFLARE_FINAL_CALL_MS = 150000;
const CODEFLARE_FINAL_RESERVE_MS = 10000;
function codeflareDispatchOptions(phase, services, options) {
  if (!services.codeflareAutomatic || phase !== "assemble") return options;
  const { budget } = services;
  const remaining = budget.maxLatencyMs > 0
    ? budget.maxLatencyMs - (budget.clock.now() - budget.startedAt) - CODEFLARE_FINAL_RESERVE_MS
    : Infinity;
  if (remaining <= 0) throw new to("latency");
  const timeout = options.codexWatchdogMs || CODEFLARE_FINAL_CALL_MS;
  return { ...options, codexWatchdogMs: Math.min(timeout, remaining) };
}
async function Ba(e,t,n,o,r){`);
  // Finish request preparation before charging calls or tokens. A refusal here
  // is a budget decision, not a failed provider attempt in the metrics sink.
  replace('let m=s.budget.reserveCall(u,c??0),d=Date.now(),f=s.isUsingOAuth?.(t)??!1;try{let b=',
    'let f=s.isUsingOAuth?.(t)??!1,b=');
  replace('p=Ub(h,t.provider,e,s),x=await s.llm.complete(t,i,p)', `p=codeflareDispatchOptions(e,s,Ub(h,t.provider,e,s));
    const m=s.budget.reserveCall(u,c??0),d=Date.now();
    try{let x=await s.llm.complete(t,i,p)`);

  // The reducer ladder already validates each attempt. Keep the native second
  // route when configured; only repair malformed drafts on the inherited model.
  replace('t.allowRung2(),f);t.signal?.throwIfAborted()', 't.allowRung2(),f,e);t.signal?.throwIfAborted()');
  replace('async function If(e,t,n,o,r,s,i){', 'async function If(e,t,n,o,r,s,i,run){');
  replace('let l=n&&(n.id!==t.id||n.provider!==t.provider)?await u(n):null;', `
    let l = null;
    if (n && (n.id !== t.id || n.provider !== t.provider)) l = await u(n);
    else if (run.services.codeflareAutomatic) {
      const budget = run.services.budget;
      const repairs = run.mode === "thorough" ? 2 : 1;
      for (let retry = 0; retry < repairs && budget.remainingCalls() && !budget.reason(); retry++) {
        const failure = (l ?? c).failure;
        if (failure !== "reducer output invalid" && failure !== "truncated") break;
        run.cancellation.signal.throwIfAborted();
        l = await u(t);
      }
    }`);

  // v11 moved navigation into Session and removed SQLite. Use only the locked
  // memory API, never the older extension factory or a second compaction hook.
  const tools = prepareMemoryTools(directory);
  replace('values:["mnemopi","hindsight"],labels:{hindsight:',
    'values:["local","mnemopi","hindsight"],labels:{local:"Local project graph",hindsight:');
  replace('function $h(e){let t=mg(e);', `import { registerMemory } from './codeflare-memory.mjs';
function $h(e){let t=mg(e);
  if (Yh(e, "memory")) t.memory = registerMemory(e);
`);
  writeFileSync(join(directory, 'dist/codeflare-memory.mjs'), tools, { flag: 'wx' });
  writeFileSync(session.path, navigation);
  writeFileSync(compact.path, source);
  console.log(`Smart Compact ${expected}: verified and applied Block recovery and local memory compatibility`);
}

function prepareMemoryTools(directory) {
  const path = join(directory, '../codeflare-smart-memory/dist/index.js');
  if (!lstatSync(path).isFile()) throw new Error('Smart Compact memory library must be a regular file');
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== '03bb5d30e7bf776873e9583885655f7291cc895bcfc87e4b4f57b257604120bf') {
    throw new Error('Smart Compact memory library source drift');
  }
  const source = bytes.toString('utf8');
  // The memory library uses the original project IDs, database and reference
  // checks. Respect isolated Pi homes just as the v11 settings reader does.
  const boundary = source.indexOf('function smartCompactExtension(pi) {');
  if (boundary < 0) throw new Error('Smart Compact memory library boundary changed');
  const library = substitute(source.slice(0, boundary), 'return path2.join(home(), ".pi", "agent");', `
    const configured = process.env.PI_CODING_AGENT_DIR?.trim();
    if (!configured) return path2.join(home(), ".pi", "agent");
    return configured === "~" ? home() : configured.startsWith("~/") ? path2.join(home(), configured.slice(2)) : configured;`);
  return library + `
export function registerMemory(pi) {
  registerContextTools(pi);
  return {
    recall: recallForHandoff,
    readiness: () => describeMemoryBackendReadiness(loadConfig()),
    destination(config, projectId) {
      if (config.memoryBackend === "local") return { dbPath: contextGraphFile() };
      if (config.memoryBackend === "mnemopi" && projectId) return mnemopiTarget(config, projectId);
      return { baseUrl: config.hindsightBaseUrl, bankId: config.hindsightBankId };
    },
  };
}
`;
}

try {
  patchSmartCompact(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(`[patch-pi-smart-compact] FATAL: ${error.message}`);
  process.exitCode = 1;
}
