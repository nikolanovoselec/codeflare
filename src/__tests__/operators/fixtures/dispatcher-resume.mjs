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
import { recoveryProbe } from './recovery-probe.mjs';
export { FixtureBriefSource } from './brief-child';
export { FlueOperatorAgent } from '../../../dispatcher-worker.mjs';

const repository = 'fixture/release';
const activityId = 'brief';
const parent = () => env.OPERATOR_ACTIVITY.getByName(activityId);
const probe = () => recoveryProbe(env.SCENARIO, env.PHASE);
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
    const seed = await probe().step('child.prepare', () => child({ kind: 'prepare' }));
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
    const { step } = probe();
    await step('tool.authorize', async () => {
      const { id, initialData } = await this.prepare();
      assert.deepEqual(binding, { assessmentId: id, activityId, generation: 1,
        artifactDigest: initialData.artifactDigest, inputDigest: initialData.inputDigest });
      assert.equal(name, 'read_release');
      assert.deepEqual(args, {});
      assert.ok(Number.isSafeInteger(taskId));
    });
    const original = await step('journal.lookup', async () => {
      const record = await this.ctx.storage.get('journal');
      if (env.PHASE !== 'start') assert.ok(record, 'Missing committed read on resume');
      return record;
    });
    if (original) {
      return step('journal.recover', async () => {
        assert.equal(taskId, original.taskId);
        assert.equal(env.PHASE, 'resume');
        assert.equal(await this.ctx.storage.get('recovered'), undefined, 'Repeated journal recovery');
        await this.ctx.storage.put('recovered', true);
        return original.evidence;
      });
    }
    const evidence = await step('child.read', () => child({ kind: 'tool', name, args }));
    await step('journal.commit', async () => {
      await this.ctx.storage.put('journal', { taskId, evidence });
      await this.ctx.storage.sync();
    });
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
  const { step } = probe();
  const id = await step('model.identity', () => getDurableObjectIdentity().name);
  await step('model.record', () => parent().recordGeneration(id, env.PHASE === 'start' ? 'read' : 'finish'));
  await step('model.context', () => assert.ok(JSON.stringify(messages).includes(repository)));
  if (env.PHASE === 'start') {
    if (env.SCENARIO === 'model') return interrupt('model');
    return fauxAssistantMessage(fauxToolCall('read_release', {}), { stopReason: 'toolUse' });
  }
  const result = await step('model.tool-result', () => {
    assert.equal(env.PHASE, 'resume');
    assert.equal(env.SCENARIO, 'tool');
    const read = messages.find(message => message.role === 'toolResult' && message.toolName === 'read_release');
    assert.ok(read, 'Missing release read on resume');
    return read;
  });
  await step('tool.outcome', () => {
    if (result.isError) {
      probe().toolFailure(result.content);
      assert.fail('Release tool returned an error');
    }
  });
  await step('model.input', () => assert.ok(JSON.stringify(result.content).includes(answer.quote), 'Missing journaled release quote'));
  return fauxAssistantMessage(fauxToolCall('finish', { result: JSON.stringify(answer) }), { stopReason: 'toolUse' });
}]);
setProvider(model.provider);

export default {
  async test() {
    const { step, settlement } = probe();
    const prepared = await step('intent', () => parent().prepare());
    // The restart knows the exact intent, not the lost dispatch acknowledgement.
    const receipt = env.PHASE === 'reread' ? await step('receipt.load', () => parent().receipt())
      : await step('dispatch', () => dispatchAssessment(prepared));
    if (env.PHASE === 'resume') await step('receipt.commit', () => parent().remember(receipt));
    const result = await step('read', () => readAssessment(prepared, receipt, AbortSignal.timeout(20000)));
    settlement(result);
    assert.notEqual(env.PHASE, 'start');
    const { stages, evidence } = await step('journal.inspect', () => parent().facts());
    if (env.SCENARIO === 'model') {
      assert.deepEqual(stages, ['prepared', 'read', 'receipt']);
      assert.equal(result.status, 'unanswered');
      assert.equal(result.reason, 'interrupted');
      assert.deepEqual(result.data, {});
      return;
    }
    assert.equal(result.status, 'done', `Confirmed parent facts: ${stages.join(', ')}`);
    assert.deepEqual(stages, ['finish', 'journal', 'prepared', 'read', 'receipt', 'recovered']);
    assert.deepEqual(result.data.read_release, evidence);
    assert.deepEqual(result.data.assessment, answer);
    const report = await step('child.validate', () => child({ kind: 'settled', evidence, answer: result.data.assessment }));
    assert.deepEqual(report, { repository, source: `https://api.github.com/repos/${repository}/releases/latest`,
      tag: 'v3', ...answer });
  },
};
