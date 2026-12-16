#!/usr/bin/env node
// Image-only transform. Qualify new releases against the exact registry bundle.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const reviewed = new Map([
  ['10.9.0', '03bb5d30e7bf776873e9583885655f7291cc895bcfc87e4b4f57b257604120bf'],
]);

function patchSmartCompact(expected, directory) {
  const digest = reviewed.get(expected);
  if (!digest || !directory) throw new Error(`Unsupported Smart Compact candidate ${expected ?? '(missing version)'}; review the repair-budget transform before bumping`);
  const { name, version, pi } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  if (name !== 'pi-smart-compact' || version !== expected) throw new Error(`Installed package does not match pi-smart-compact@${expected}`);
  const entrypoint = './dist/index.js';
  if (!Array.isArray(pi?.extensions) || pi.extensions.length !== 1 || pi.extensions[0] !== entrypoint) {
    throw new Error(`Smart Compact ${expected} Pi entrypoint must register only ${entrypoint}; review the repair-budget transform`);
  }
  const path = join(directory, entrypoint);
  if (!lstatSync(path).isFile()) throw new Error('Smart Compact entrypoint must be a regular file');
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error(`Smart Compact ${expected} source drift; review the repair-budget transform before bumping`);
  }
  let source = bytes.toString('utf8');
  function replace(from, to) {
    if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) {
      throw new Error(`Smart Compact ${expected} repair-budget anchor changed: ${from.split('\n')[0]}`);
    }
    source = source.replace(from, to);
  }

  // Keep the upstream automatic budget and count repairs against it. Reserve
  // capacity before optional exploration; never take a required synthesis slot.
  replace('async function summarizeConversation(rc) {', `const CODEFLARE_AUTOMATIC_REPAIR_CALLS = 2;
function codeflareAutomaticRepairCalls(rc, mode) {
  return rc.flags.autoTriggered && !rc.flags.skipCompact && MODE_POLICIES[mode].allowLlmPatch
    ? CODEFLARE_AUTOMATIC_REPAIR_CALLS : 0;
}
const CODEFLARE_FINAL_CALL_MS = 150000;
const CODEFLARE_FINAL_RESERVE_MS = 10000;
// In 10.9.0 codexWatchdogMs controls the shared provider deadline as well
// as the Codex stream timer. Keep batch and exploration deadlines unchanged.
function codeflareFinalServices(rc) {
  const { services, flags } = rc;
  if (!flags.autoTriggered || flags.skipCompact) return services;
  const { budget } = services;
  if (!(budget.maxLatencyMs > 0)) return services;
  const remaining = budget.maxLatencyMs - (budget.clock.now() - budget.startedAt) - CODEFLARE_FINAL_RESERVE_MS;
  if (remaining <= 0) throw new BudgetExceededError("latency");
  return { ...services, codexWatchdogMs: Math.min(services.codexWatchdogMs || CODEFLARE_FINAL_CALL_MS, remaining) };
}
async function summarizeConversation(rc) {`);
  replace('  const shouldSkipExplore = !policy.explore;', `  const repairTarget = codeflareAutomaticRepairCalls(rc, rc.mode);
  const shouldSkipExplore = !policy.explore;`);
  replace('synthesisCallReserve);\n        explorationReport = expResult.report;',
    'synthesisCallReserve + repairTarget);\n        explorationReport = expResult.report;');
  replace(`    const plan = batches.length > batchCallAllowance ? repackBatchesForCallBudget(batches, extraction, rc.summaryModel, rc.mode, rc.providerCaps.maxOutputTokens, rc.services, batchCallAllowance) : batches;`, `    // The upstream repacker retains every chunk and respects request capacity.
    const preferredBatchCalls = repairTarget ? Math.max(1, batchCallAllowance - repairTarget) : batchCallAllowance;
    const plan = batches.length > preferredBatchCalls ? repackBatchesForCallBudget(batches, extraction, rc.summaryModel, rc.mode, rc.providerCaps.maxOutputTokens, rc.services, preferredBatchCalls) : batches;
    const repairReserve = Math.min(repairTarget, Math.max(0, batchCallAllowance - plan.length));`);

  // Optional length retries may not spend assembly, repair or pending batch calls.
  replace('async function summarizeBatch(batch, extraction, model, auth, signal, services, maxOutputTokens, cacheScope) {',
    'async function summarizeBatch(batch, extraction, model, auth, signal, services, maxOutputTokens, cacheScope, reservedCalls = () => 1) {');
  replace('&& svc.budget.remainingCalls() > 1) {\n      debug("Batch synthesis',
    '&& svc.budget.remainingCalls() > reservedCalls()) {\n      debug("Batch synthesis');
  replace('rc.providerCaps.maxOutputTokens), rc.sessionId));',
    'rc.providerCaps.maxOutputTokens), rc.sessionId, () => 1 + repairReserve));');
  replace('rc.providerCaps.maxOutputTokens), rc.sessionId);',
    'rc.providerCaps.maxOutputTokens), rc.sessionId, repairTarget ? () => 1 + repairReserve + Math.max(0, batchCallLimit - nextBatch) : undefined);');

  replace('singlePassCompact(singleRequest, rc.summaryModel, summaryAuth, rc.cancellation.signal, rc.services);',
    'singlePassCompact(singleRequest, rc.summaryModel, summaryAuth, rc.cancellation.signal, codeflareFinalServices(rc));');
  replace('rc.prevContext, rc.cancellation.signal, rc.services, rc.config.focusWeighting',
    'rc.prevContext, rc.cancellation.signal, codeflareFinalServices(rc), rc.config.focusWeighting');
  replace('verifyAuth, rc.cancellation.signal, rc.services);',
    'verifyAuth, rc.cancellation.signal, codeflareFinalServices(rc));');

  // Fast and Balanced get no reserved calls: use a spare only after a real draft fails
  // verification. Never open a separate verification route for them.
  replace('  if (MODE_POLICIES[mode].allowLlmPatch && !verification.ok) {', `  const spareRepair = (mode === "fast" || mode === "balanced")
    && rc.flags.autoTriggered && !rc.flags.skipCompact && !synthesisOwned && rc.verifyModel === rc.summaryModel;
  const automaticRepairCalls = spareRepair ? 1 : codeflareAutomaticRepairCalls(rc, mode);
  const attempts = automaticRepairCalls || (MODE_POLICIES[mode].allowLlmPatch ? 1 : 0);
  for (let attempt = 0; !verification.ok && attempt < attempts
    && (!automaticRepairCalls || (rc.services.budget.remainingCalls() > 0 && !rc.services.budget.reason() && !rc.cancellation.signal.aborted)); attempt++) {`);
  writeFileSync(path, source);
  console.log(`Smart Compact ${expected}: verified and applied automatic repair-budget transform`);
}

try {
  patchSmartCompact(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(`[patch-pi-smart-compact] FATAL: ${error.message}`);
  process.exitCode = 1;
}
