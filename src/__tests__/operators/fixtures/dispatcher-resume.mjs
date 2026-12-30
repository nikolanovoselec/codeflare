/** CI-only second build: same generated agent, real Worker Loader, synthetic parent and model.
 * Each workerd process opens the same two SQLite namespaces. No listener or live service. */
import assert from 'node:assert/strict';
import { DurableObject, env, exports as worker } from 'cloudflare:workers';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { setProvider } from '@flue/runtime';
import { getDurableObjectIdentity } from '@flue/runtime/cloudflare';
import { dispatchAssessment, prepareAssessment, readAssessment } from '../../../operators/dispatcher-assessment';
import { invokeDispatcherChild } from '../../../operators/dispatcher-child';
import { briefBundle } from './brief-child';
export { FixtureBriefSource } from './brief-child';
export { FlueOperatorAgent } from '../../../dispatcher-worker.mjs';

const repository = 'fixture/release';
const activityId = 'brief';
const parent = () => env.OPERATOR_ACTIVITY.getByName(activityId);
const answer = { summary: 'Release note', quote: `Fix for ${repository}.` };
async function child(input) {
  const scope = worker.FixtureBriefSource({ props: { principal: repository, generation: 1 } });
  const response = await invokeDispatcherChild(env.LOADER, briefBundle, scope, { ...input, repository });
  assert.equal(response.status, 200);
  return response.json();
}

// Interrupt only after the external fact committed, before the result reached Pi.
async function interrupt(stage) {
  console.log(`DISPATCHER_CHECKPOINT:${stage}`);
  await new Promise(resolve => setTimeout(resolve, 15000));
  throw new Error('Expected the CI process to terminate at the checkpoint');
}

export class ProofActivity extends DurableObject {
  async prepare() {
    const stored = await this.ctx.storage.get('prepared');
    if (stored) return stored;
    assert.equal(env.PHASE, 'start');
    const seed = await child({ kind: 'prepare' });
    const prepared = prepareAssessment({ ...seed, activityId, generation: 1, artifactDigest: 'a'.repeat(64),
      inputDigest: 'b'.repeat(64), model: 'offline-worker/brief' }, `Summarize ${repository}`);
    await this.ctx.storage.put('prepared', prepared);
    return prepared;
  }
  async recordGeneration(id, stage) {
    assert.equal(id, (await this.prepare()).id);
    assert.equal(await this.ctx.storage.get(stage), undefined, 'Repeated model send');
    await this.ctx.storage.put(stage, true);
    await this.ctx.storage.sync();
  }
  async readAssessmentTool(binding, name, args, taskId) {
    const { id, initialData } = await this.prepare();
    assert.deepEqual(binding, { assessmentId: id, activityId, generation: 1,
      artifactDigest: initialData.artifactDigest, inputDigest: initialData.inputDigest });
    assert.equal(name, 'read_release');
    assert.deepEqual(args, {});
    assert.ok(Number.isSafeInteger(taskId));
    const original = await this.ctx.storage.get('journal');
    if (original) {
      assert.equal(taskId, original.taskId);
      assert.equal(env.PHASE, 'resume');
      assert.equal(await this.ctx.storage.get('recovered'), undefined, 'Repeated journal recovery');
      await this.ctx.storage.put('recovered', true);
      return original.evidence;
    }
    assert.equal(env.PHASE, 'start');
    const evidence = await child({ kind: 'tool', name, args });
    await this.ctx.storage.put('journal', { taskId, evidence });
    await this.ctx.storage.sync();
    return interrupt('tool');
  }
  async remember(receipt) { await this.ctx.storage.put('receipt', receipt); }
  async receipt() { return this.ctx.storage.get('receipt'); }
  async facts() {
    const facts = await this.ctx.storage.list();
    return { stages: [...facts.keys()].sort(), evidence: facts.get('journal')?.evidence };
  }
}

// Pi otherwise generates a different API identity on every process start.
const model = fauxProvider({ api: 'offline-brief', provider: 'offline-worker', models: [{ id: 'brief' }] });
model.setResponses([async ({ messages }) => {
  const id = getDurableObjectIdentity().name;
  // Record entry before checking input: even a request with bad context counts.
  await parent().recordGeneration(id, env.PHASE === 'start' ? 'read' : 'finish');
  assert.ok(JSON.stringify(messages).includes(repository));
  if (env.PHASE === 'start') {
    if (env.SCENARIO === 'model') return interrupt('model');
    return fauxAssistantMessage(fauxToolCall('read_release', {}), { stopReason: 'toolUse' });
  }
  assert.equal(env.PHASE, 'resume');
  assert.equal(env.SCENARIO, 'tool');
  const result = messages.find(message => message.role === 'toolResult' && message.toolName === 'read_release');
  assert.ok(result, 'Missing release read on resume');
  assert.equal(result.isError, false, JSON.stringify(result.content));
  assert.ok(JSON.stringify(result.content).includes(answer.quote), 'Missing journaled release quote');
  return fauxAssistantMessage(fauxToolCall('finish', { result: JSON.stringify(answer) }), { stopReason: 'toolUse' });
}]);
setProvider(model.provider);

export default {
  async test() {
    const prepared = await parent().prepare();
    // The restart knows the exact intent, not the lost dispatch acknowledgement.
    const receipt = env.PHASE === 'reread' ? await parent().receipt() : await dispatchAssessment(prepared);
    if (env.PHASE === 'resume') await parent().remember(receipt);
    const result = await readAssessment(prepared, receipt, AbortSignal.timeout(20000));
    assert.notEqual(env.PHASE, 'start');
    const { stages, evidence } = await parent().facts();
    if (env.SCENARIO === 'model') {
      assert.deepEqual(stages, ['prepared', 'read', 'receipt']);
      assert.equal(result.status, 'unanswered');
      assert.equal(result.reason, 'interrupted');
      assert.deepEqual(result.data, {});
      return;
    }
    assert.equal(result.status, 'done', JSON.stringify({ phase: env.PHASE, stages,
      reason: result.reason, detail: result.detail }));
    assert.deepEqual(stages, ['finish', 'journal', 'prepared', 'read', 'receipt', 'recovered']);
    assert.deepEqual(result.data.read_release, evidence);
    assert.deepEqual(result.data.assessment, answer);
    const report = await child({ kind: 'settled', evidence, answer: result.data.assessment });
    assert.deepEqual(report, { repository, source: `https://api.github.com/repos/${repository}/releases/latest`,
      tag: 'v3', ...answer });
  },
};
