#!/usr/bin/env node
// Image-only transform. Qualify new releases against the exact registry bundle.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const compactDigest = '9a71af8361602298f2ab0ed8b01e1f640bc60345b6ae29ec18b2389091ffc07f';
const memoryDigest = '58611e0f9011db86d4fd37f8193f8e4b8000ac41765b43ea3f53a0125b275674';
const sessionDigest = '2b9049f575cdbf9422bb8671e792f480f99a79f743c15610acc85ddf90ed5d78';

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

// Replace one delimited region of a digest-verified bundle, retaining the end marker.
function replaceRegion(source, from, until, replacement) {
  const start = source.indexOf(from);
  const end = source.indexOf(until, start);
  if (start < 0 || end <= start) throw new Error(`Smart Compact region changed: ${from}`);
  return substitute(source, source.slice(start, end), replacement);
}

// All three packages read settings independently. Keep the existing SQLite
// switch and route every explicit non-local selection through the upstream
// pause-on-invalid-setting path. Inactive Mnemopi settings do not select a store.
function managedSettings(source) {
  source = replaceRegion(source, 'if(e.memoryBackend==="local")', 'if("memoryBackend"in e', '');
  source = substitute(source, 'e.memoryBackend!=="hindsight"&&e.memoryBackend!=="mnemopi"', 'e.memoryBackend!=="local"');
  source = substitute(source, 'memoryBackend:"mnemopi",hindsightBaseUrl:', 'contextGraphEnabled:!0,memoryBackend:"local",hindsightBaseUrl:');
  source = substitute(source, 'must be mnemopi|hindsight;', 'must be local;');
  source = substitute(source, '(e.memoryBackend==="hindsight"?void 0:', '(e.memoryBackend!=="mnemopi"?void 0:');
  source = substitute(source, '["contextGraphEnabled",!0],', '');
  source = substitute(source, 'if("memoryBackend"in e',
    'if("contextGraphEnabled"in e&&typeof e.contextGraphEnabled!=="boolean")return "contextGraphEnabled";if("memoryBackend"in e');
  source = substitute(source, '["codexMaxCallMs",0],', '');
  source = substitute(source, '["contextAnchorStatusEnabled",!0]', '["contextAnchorStatusEnabled",!1]');
  source = substitute(source, '["adaptiveDamageFeedback",!1]', '["adaptiveDamageFeedback",!0]');
  return substitute(source, '["zeroCallEnabled",!0]', '["zeroCallEnabled",!1]');
}

function patchSmartCompact(expected, directory) {
  if (expected !== '11.2.0' || !directory) throw new Error(`Unsupported Smart Compact candidate ${expected ?? '(missing version)'}; review the repair-budget transform before bumping`);
  const compact = readBundle(directory, 'pi-smart-compact', expected, './dist/index.js', compactDigest);
  const session = readBundle(join(directory, '../pi-smart-session'), 'pi-smart-session', '0.1.2', './dist/extension.js', sessionDigest);
  const memory = readBundle(join(directory, '../pi-smart-memory'), 'pi-smart-memory', '0.1.1', './dist/extension.js', memoryDigest);
  const navigation = managedSettings(session.source);
  let source = managedSettings(compact.source);
  function replace(from, to) { source = substitute(source, from, to); }

  // v11 composes the provider client for each run. Its minified identifiers are
  // private to the digest above. Keep the clock and budget owned by prepareRun.
  replace('let a=Sp(n,e.mode,e);', `let a=Sp(n,e.mode,e);
    const limit = n.codexMaxCallMs;
    if (Number.isSafeInteger(limit) && limit >= 5000 && limit <= 3600000) e.services.codexWatchdogMs = limit;
    e.services.codeflareAutomatic = e.flags.autoTriggered && !e.flags.skipCompact;`);
  // cacheOpts already resolves per-call overrides ahead of the run watchdog.
  // Only automatic reduction gets a different default and a fallback reserve.
  replace('async function Lc(e,t,n,o,r){', `
const CODEFLARE_FINAL_CALL_MS = 150000;
const CODEFLARE_FINAL_RESERVE_MS = 10000;
function codeflareDispatchOptions(phase, services, options) {
  if (!services.codeflareAutomatic || phase !== "assemble") return options;
  const { budget } = services;
  const remaining = budget.maxLatencyMs > 0
    ? budget.maxLatencyMs - (budget.clock.now() - budget.startedAt) - CODEFLARE_FINAL_RESERVE_MS
    : Infinity;
  if (remaining <= 0) throw new Po("latency");
  const timeout = options.codexWatchdogMs || CODEFLARE_FINAL_CALL_MS;
  return { ...options, codexWatchdogMs: Math.min(timeout, remaining) };
}
async function Lc(e,t,n,o,r){`);
  // Finish request preparation before charging calls or tokens. A refusal here
  // is a budget decision, not a failed provider attempt in the metrics sink.
  replace('let d=s.budget.reserveCall(c,u??0),p=Date.now(),g=s.isUsingOAuth?.(t)??!1;try{let h=',
    'let g=s.isUsingOAuth?.(t)??!1,h=');
  replace('x=bk(f,t.provider,e,s),b=await s.llm.complete(t,i,x)', `x=codeflareDispatchOptions(e,s,bk(f,t.provider,e,s));
    const d=s.budget.reserveCall(c,u??0),p=Date.now();
    try{let b=await s.llm.complete(t,i,x)`);

  // Keep the native lazy map-credential gate and validation of every attempt.
  // Repair only on the inherited route, never after a distinct map model.
  replace('withheld:D.withheld});t.signal?.throwIfAborted()', 'withheld:D.withheld},e);t.signal?.throwIfAborted()');
  replace('async function rh(e,t,n,o,r,s,i){', 'async function rh(e,t,n,o,r,s,i,run){');
  replace('let u=n&&(n.id!==t.id||n.provider!==t.provider)?await l(n):null;', `
    let u = null;
    if (n && (n.id !== t.id || n.provider !== t.provider)) u = await l(n);
    else if (run.services.codeflareAutomatic) {
      const budget = run.services.budget;
      const repairs = run.mode === "thorough" ? 2 : 1;
      for (let retry = 0; retry < repairs && budget.remainingCalls() && !budget.reason(); retry++) {
        const failure = (u ?? c).failure;
        if (failure !== "reducer output invalid" && failure !== "truncated") break;
        run.cancellation.signal.throwIfAborted();
        u = await l(t);
      }
    }`);

  // Expose only the managed store. Smart Memory owns tool registration,
  // cancellation, project checks, settings errors and the Session handoff.
  replace('saved notes in Hindsight or Mnemopi', 'saved notes in the local SQLite graph');
  source = replaceRegion(source, 'id:"memoryBackend",label:"Memory store"', ']},{name:"Privacy"',
    'id:"memoryBackend",label:"Memory store",description:"Project-scoped SQLite only.",values:["local"],labels:{local:"Local project graph"}})');
  const tools = prepareMemoryTools(memory.source);
  const library = localGraphLibrary(directory);
  writeFileSync(join(directory, '../pi-smart-memory/dist/codeflare-memory.mjs'), library, { flag: 'wx' });
  writeFileSync(memory.path, tools);
  writeFileSync(session.path, navigation);
  writeFileSync(compact.path, source);
  console.log(`Smart Compact ${expected}: verified and applied Block recovery and local memory compatibility`);
}

function prepareMemoryTools(bundle) {
  let source = managedSettings(bundle);
  source = substitute(source, 'using the configured backend (Hindsight or Mnemopi)', 'in the local SQLite graph');
  source = replaceRegion(source, ' Report remote state literally', ' Resolve only via the ref', '');
  source = substitute(source, 'function gr(e,t){let n=rr(e);', 'function gr(e,t){'); // No remote receipt tracking.
  source = substitute(source, 'xi(r,o,a,n.observe)', 'xi(r,o,a)');
  source = substitute(source, 'description:"What to recall."}),kinds:',
    'description:"What to recall."}),scope:O.Optional(Ge(["project","session"])),kinds:');

  // Keep the new per-operation memoryConfigError and project boundary checks.
  // Pass that exact configuration to SQLite; never reload with v10 defaults.
  source = replaceRegion(source, 'let r=ke(n.cwd),o=new X(i.scrubSecrets', 'async function nt(',
    'const project=ke(n.cwd);if(!project)return R("Smart Recall must run from a project directory.");return localRecall(e,t,n,i,project)}');
  source = substitute(source, 'return Ei(e,t,n,r,o);', 'return localSave(e,t,n,r,o);');
  source = replaceRegion(source, 'let s=new X(r.scrubSecrets,r.scrubPii),a=s.scrubText(e.title', 'function hr(e){',
    'return localSave(e,t,n,r,o)}');
  source = replaceRegion(source, 'switch(e.memoryBackend){case"hindsight":', 'function dr(e,t)',
    'return localReadiness(e)}');
  source = replaceRegion(source, 'destination(i,r){if(i.memoryBackend===', 'export{Si as default}',
    'destination(i){return i.memoryConfigError ? {} : {dbPath:contextGraphFile()}; } }; }');
  return `import { localRecall, localSave, localReadiness, contextGraphFile } from './codeflare-memory.mjs';\n${source}`;
}

function localGraphLibrary(directory) {
  const path = join(directory, '../codeflare-smart-memory/dist/index.js');
  if (!lstatSync(path).isFile()) throw new Error('Smart Compact memory library must be a regular file');
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== '03bb5d30e7bf776873e9583885655f7291cc895bcfc87e4b4f57b257604120bf') {
    throw new Error('Smart Compact memory library source drift');
  }
  const source = bytes.toString('utf8');
  // The memory library uses the original project IDs, database and reference
  // checks. Respect isolated Pi homes just as the v11 settings reader does.
  const boundary = source.indexOf('function findModelById(ctx, modelId) {');
  if (boundary < 0) throw new Error('Smart Compact memory library boundary changed');
  let library = substitute(source.slice(0, boundary), 'return path2.join(home(), ".pi", "agent");', `
    const configured = process.env.PI_CODING_AGENT_DIR?.trim();
    if (!configured) return path2.join(home(), ".pi", "agent");
    return configured === "~" ? home() : configured.startsWith("~/") ? path2.join(home(), configured.slice(2)) : configured;`);
  // Use 0.1.1's physical project boundary even for a symlinked workspace.
  library = replaceRegion(library, 'function resolveGraphScope(ctx) {', '  const sessionId = resolveSessionId(ctx);',
    'function resolveGraphScope(ctx, projectId) {\n');
  library = replaceRegion(library, 'async function executeRecall(params, signal, ctx) {', '  if (config.memoryBackend === "local") {',
    'export async function localRecall(params, signal, ctx, config, projectId) {\n');
  library = replaceRegion(library, 'async function executeSaveMemory(params, signal, ctx, observe) {', '  if (!projectId) {',
    'export async function localSave(params, signal, ctx, config, projectId) {\n  const scope = resolveGraphScope(ctx, projectId);\n');
  library = substitute(library, 'const scope = resolveGraphScope(ctx);', 'const scope = resolveGraphScope(ctx, projectId);');
  return library + '\nexport { describeMemoryBackendReadiness as localReadiness, contextGraphFile };\n';
}

try {
  patchSmartCompact(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(`[patch-pi-smart-compact] FATAL: ${error.message}`);
  process.exitCode = 1;
}
