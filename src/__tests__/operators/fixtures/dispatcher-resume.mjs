/** CI-only second build: same generated agent, real Worker Loader, synthetic parent and model.
 * Each workerd process opens the same two SQLite namespaces. No listener or live service. */
import assert from 'node:assert/strict';
import { DurableObject, env, exports as worker } from 'cloudflare:workers';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { init } from '@flue/runtime';
import { Operator } from '../../../operators/agents/operator';
import { dispatchAssessment, prepareAssessment, readAssessment } from '../../../operators/dispatcher-assessment';
import { invokeDispatcherChild } from '../../../operators/dispatcher-child';
import { briefBundle } from './brief-child';
import { modelEventResponse } from '../../../operators/dispatcher-model-stream';
import { dispatcherOAuthRefresh } from '../../../operators/dispatcher-sdk-storage';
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
      inputDigest: 'b'.repeat(64), model: 'codeflare/owner' }, `Summarize ${repository}`);
    await this.ctx.storage.put('prepared', prepared);
    return prepared;
  }
  async recordGeneration(id, stage) {
    assert.equal(id, (await this.prepare()).id);
    assert.equal(await this.ctx.storage.get(stage), undefined, 'Repeated model send');
    await this.ctx.storage.put(stage, true);
    await this.ctx.storage.sync();
  }
  async sibling() {
    const owner = this.ctx.id.name;
    assert.ok(['sibling-a', 'sibling-b'].includes(owner));
    const prepared = prepareAssessment({ activityId: owner, generation: 1, artifactDigest: 'e'.repeat(64),
      inputDigest: 'd'.repeat(64), model: 'codeflare/owner', tools: [], instructions: `Answer only for ${owner}` }, `Request for ${owner}`);
    await this.ctx.storage.put('prepared', prepared);
    return prepared;
  }
  async streamAssessmentModel(id, { messages }) {
    // Real fixed provider and private RPC in both processes. Only this test
    // recipient is synthetic. A crossed locator cannot adopt another prompt.
    const { step } = probe();
    await step('model.identity', async () => assert.equal(id, (await this.prepare()).id));
    const owner = this.ctx.id.name;
    const respond = call => {
      const message = fauxAssistantMessage(call, { stopReason: 'toolUse' });
      const start = { type: 'start', partial: { ...message, content: [], stopReason: 'pending' } };
      const events = async function* () { yield start; yield { type: 'done', reason: 'toolUse', message }; };
      return modelEventResponse(events(), AbortSignal.timeout(20000), async wire => {
        assert.deepEqual(JSON.parse(wire).message.content, message.content);
      }, async () => { console.error('DISPATCHER_RECOVERY model.stream.refused'); }, []);
    };
    if (owner !== activityId) {
      assert.ok(JSON.stringify(messages).includes(`Request for ${owner}`));
      assert.ok(!JSON.stringify(messages).includes(owner === 'sibling-a' ? 'sibling-b' : 'sibling-a'));
      await this.recordGeneration(id, 'finish');
      return respond(fauxToolCall('finish', { result: JSON.stringify({ owner }) }));
    }
    await step('model.record', () => this.recordGeneration(id, env.PHASE === 'start' ? 'read' : 'finish'));
    await step('model.context', () => assert.ok(JSON.stringify(messages).includes(repository)));
    if (env.PHASE === 'start') {
      if (env.SCENARIO === 'model') return interrupt('model');
      return respond(fauxToolCall('read_release', {}));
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
    return respond(fauxToolCall('finish', { result: JSON.stringify(answer) }));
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
        return JSON.stringify(original.evidence);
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

// No ambient network exists in this workerd. Both real SDKs must use the
// original request's recipient, including after an overlapping asynchronous hop.
async function isolatedRenewals() {
  const both = Promise.withResolvers();
  const seen = new Set();
  const renew = async (owner, provider) => {
    const codex = provider === 'openai-codex';
    const token = codex ? `header.${btoa(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: owner } }))}.sig` : owner;
    const deadline = AbortSignal.timeout(5000);
    let current = true;
    const gateway = { async fetch(request) {
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'manual');
      assert.equal(request.url, `https://auth.openai.com/${codex ? '' : 'api/accounts/'}oauth/token`);
      assert.equal(new URLSearchParams(await request.text()).get('refresh_token'), `old-${owner}`);
      assert.ok(!seen.has(owner));
      seen.add(owner);
      if (seen.size === 2) both.resolve();
      await both.promise;
      return Response.json({ access_token: token, refresh_token: `next-${owner}`, expires_in: 3600,
        scope: 'openid chatgpt.tokens.use.direct' });
    } };
    const refresh = dispatcherOAuthRefresh({ ENTERPRISE_MODE: 'active', KV: { get: async () => 'active' }, EGRESS: gateway },
      provider, async () => { if (!current) throw new Error('Revoked'); }, deadline);
    const saved = { type: 'oauth', clientId: 'fixture', access: 'expired', refresh: `old-${owner}`, expires: 1 };
    const result = await refresh(saved, deadline);
    assert.equal(result.access, token);
    assert.equal(result.refresh, `next-${owner}`);
    if (codex) assert.equal(result.accountId, owner);
    current = false;
    await assert.rejects(refresh(saved, deadline));
  };
  await Promise.all([renew('a', 'openai'), renew('b', 'openai-codex')]);
  assert.equal(seen.size, 2);
}

// Only the test recipient waits. The adapter observes the same receipt once.
async function readSettled(prepared, receipt) {
  const signal = AbortSignal.timeout(20000);
  await init(Operator, { id: prepared.id }).read(receipt, { signal });
  const result = await readAssessment(prepared, receipt, signal);
  assert.ok(result, 'Submission still pending after Flue settlement');
  return result;
}

async function simultaneousOwners() {
  const names = ['sibling-a', 'sibling-b'];
  const parents = names.map(name => env.OPERATOR_ACTIVITY.getByName(name));
  const prepared = await Promise.all(parents.map(stub => stub.sibling()));
  await assert.rejects(parents[1].streamAssessmentModel(prepared[0].id, { messages: [] }));
  const receipts = await Promise.all(prepared.map(intent => dispatchAssessment(intent)));
  assert.notEqual(receipts[0].id, receipts[1].id);
  await Promise.all(prepared.map(async (intent, index) => {
    const result = await readSettled(intent, receipts[index]);
    assert.equal(result.status, 'done');
    assert.deepEqual(result.data, { assessment: { owner: names[index] } });
  }));
}

export default {
  async test() {
    const { step, settlement } = probe();
    const prepared = await step('intent', () => parent().prepare());
    // The restart knows the exact intent, not the lost dispatch acknowledgement.
    const receipt = env.PHASE === 'reread' ? await step('receipt.load', () => parent().receipt())
      : await step('dispatch', () => dispatchAssessment(prepared));
    if (env.PHASE === 'resume') await step('receipt.commit', () => parent().remember(receipt));
    const result = await step('read', () => readSettled(prepared, receipt));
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
    assert.deepEqual(result.data, { assessment: answer });
    assert.deepEqual(evidence, { tag: 'v3', body: answer.quote });
    const report = await step('child.validate', () => child({ kind: 'settled', evidence, answer: result.data.assessment }));
    assert.deepEqual(report, { repository, source: `https://api.github.com/repos/${repository}/releases/latest`,
      tag: 'v3', ...answer });
    if (env.PHASE === 'reread') {
      await step('model.isolation', simultaneousOwners);
      await step('oauth.isolation', isolatedRenewals);
    }
  },
};
