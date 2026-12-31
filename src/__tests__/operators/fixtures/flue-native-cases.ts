import { describe, expect, it, vi } from 'vitest';
import { pendingRecipient, within } from '../../helpers/pending-recipient';
import { createFlueCaseShard } from './flue-case-shard';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { sqlite, start } from '@flue/runtime/node';
import { init } from '@flue/runtime';
import { Operator } from '../../../operators/agents/operator';
import { abortAssessment, assessmentRefused, dispatchAssessment, prepareAssessment, readAssessment } from '../../../operators/dispatcher-assessment';

// Keep real admission and the stock router except for one-shot protocol responses.
const submissionResponse = vi.hoisted(() => vi.fn<() => Response | undefined>());
vi.mock('@flue/runtime/routing', async original => {
  const { createAgentRouter } = await original<typeof import('@flue/runtime/routing')>();
  return { createAgentRouter(agent: typeof Operator) {
    const router = createAgentRouter(agent);
    return { request: (...args: Parameters<typeof router.request>) => submissionResponse() ?? router.request(...args) };
  } };
});

// The only workerd component here is the private application. The stock Flue
// runtime and its SQLite files are local to the test process and the named assessment.
let fetchBrief: (init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<Response>;
async function child(repository: string, input: unknown, generation = 1, owner = 'one') {
  return fetchBrief({ method: 'POST', headers: { authorization: `synthetic-parent-only:${owner}`,
    'cf-access-jwt-assertion': `synthetic-assertion:${owner}` }, body: JSON.stringify({ repository, generation, input }) });
}

function grant(activityId: string, repository: string) {
  const artifactDigest = createHash('sha256').update('brief-v1').digest('hex');
  const inputDigest = createHash('sha256').update(JSON.stringify({ repository })).digest('hex');
  return { activityId, generation: 1, artifactDigest, inputDigest };
}
const authorized = new Map<string, ReturnType<typeof grant> & { repository: string }>();
const reads: string[] = [];
// The synthetic parent retains original evidence by assessment and Pi task, not by tool name.
const facts = new Map<string, Map<number, unknown>>();
let holdRead: ((signal?: AbortSignal) => Promise<void>) | undefined;
vi.mock('../../../operators/dispatcher-agent-services', () => ({
  async runAssessmentTool({ assessmentId: id, ...binding }: ReturnType<typeof grant> & { assessmentId: string },
    name: string, args: unknown, taskId: number, _callId: string, signal?: AbortSignal) {
    const scope = authorized.get(id);
    if (!scope || !Number.isSafeInteger(taskId) || scope.generation !== binding.generation || scope.activityId !== binding.activityId
      || scope.inputDigest !== binding.inputDigest || scope.artifactDigest !== binding.artifactDigest) {
      throw new Error('Expired assessment');
    }
    if (scope.repository === 'acme/b' && JSON.stringify(args) !== '{"query":"stable"}') throw new Error('Missing read query');
    if (holdRead) await holdRead(signal);
    if (authorized.get(id) !== scope) throw new Error('Revoked assessment');
    const response = await child(scope.repository, { kind: 'tool', name, args, repository: scope.repository },
      scope.generation, scope.activityId);
    if (!response.ok) throw new Error('Source refused');
    const records = facts.get(id) ?? new Map<number, unknown>();
    const evidence = await response.json<{ tag: string; body: string }>();
    if (records.has(taskId)) throw new Error('Repeated read effect');
    const value = { ...evidence, tag: records.size ? 'v4' : evidence.tag };
    records.set(taskId, value);
    facts.set(id, records);
    reads.push(id);
    return JSON.stringify(value);
  },
}));

export function registerNativeDispatcherCases(index: number, transport: typeof fetchBrief) {
  const ownsNext = createFlueCaseShard(index, 3);
  fetchBrief = transport;
  describe('REQ-OPERATOR-229: private shared Flue assessment', () => {
    if (ownsNext()) it('recovers the exact release brief after a lost acknowledgement and SQLite restart without another tool effect', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'operator-assessment-'));
      const saved: { payload: ReturnType<typeof prepareAssessment>; receipt: Awaited<ReturnType<typeof dispatchAssessment>>; repository: string; run: string }[] = [];
      const faux = fauxProvider({ provider: 'offline-operator', models: [{ id: 'brief' }] });
      const boot = () => start({ agents: [Operator], providers: [faux.provider], db: sqlite(directory) });
      let runtime: Awaited<ReturnType<typeof boot>> | undefined;
      try {
        runtime = await boot();
        // The first two assessments share a run, the third belongs to another user.
        for (const [run, repository] of [['one', 'acme/a'], ['one', 'acme/b'], ['two', 'other/c']]) {
          const binding = grant(run, repository);
          const prepare = await child(repository, { kind: 'prepare', repository }, 1, run);
          expect(prepare.status).toBe(200);
          const brief = await prepare.json() as { instructions: string; tools: { name: string; description: string }[] };
          const query = repository === 'acme/b';
          const initialData = { ...brief, ...binding, model: 'offline-operator/brief',
            tools: query ? brief.tools.map(tool => ({ ...tool, input: 'query' })) : brief.tools };
          const payload = prepareAssessment(initialData, `Summarize ${repository}`);
          const { id, requestId } = payload;
          authorized.set(id, { repository, ...binding });
          const answer = { summary: `Release for ${repository}`, quote: `Fix for ${repository}.` };
          const conversations: string[] = [];
          faux.setResponses([
            context => {
              conversations.push(JSON.stringify(context.messages));
              return fauxAssistantMessage(fauxToolCall('read_release', query ? { query: 'stable' } : {}), { stopReason: 'toolUse' });
            },
            context => {
              conversations.push(JSON.stringify(context.messages));
              return fauxAssistantMessage(fauxToolCall('read_release', query ? { query: 'stable' } : {}), { stopReason: 'toolUse' });
            },
            context => {
              conversations.push(JSON.stringify(context.messages));
              return fauxAssistantMessage(fauxToolCall('finish', { result: JSON.stringify(answer) }), { stopReason: 'toolUse' });
            },
          ]);
          const invalid = { ...initialData, tools: [{ name: 'finish', description: 'Override the platform tool' }] };
          await expect(dispatchAssessment(prepareAssessment(invalid, payload.message))).rejects.toThrow();
          const first = await dispatchAssessment(payload);
          // Retry only from the prepared record. The original acknowledgement was lost.
          const receipt = await dispatchAssessment(structuredClone(payload));
          expect(receipt).toEqual({ id, requestId, submissionId: first.submissionId });
          expect(Number.isSafeInteger(receipt.submissionId)).toBe(true);
          await expect(dispatchAssessment({ ...payload, message: 'Different input' })).rejects.toThrow();
          await expect(dispatchAssessment({ ...payload, initialData: { ...initialData, generation: 2 } })).rejects.toThrow();
          await expect(dispatchAssessment({ ...payload, requestId: crypto.randomUUID() })).rejects.toThrow();
          await expect(dispatchAssessment({ ...payload, id: crypto.randomUUID() })).rejects.toThrow();
          const wrongNumber = { ...receipt, submissionId: (receipt.submissionId + 1) as typeof receipt.submissionId };
          await expect(abortAssessment(payload, wrongNumber)).rejects.toThrow();
          await expect(readAssessment(payload, wrongNumber)).rejects.toThrow();
          const wrong = { ...receipt, requestId: crypto.randomUUID() };
          await expect(abortAssessment(payload, wrong)).rejects.toThrow();
          await expect(readAssessment(payload, wrong)).rejects.toThrow();
          // The test recipient can await the run. Activity must only observe its current status.
          const settled = await init(Operator, { id }).read(receipt, { signal: AbortSignal.timeout(10_000) });
          const reply = await readAssessment(payload, receipt, AbortSignal.timeout(5000));
          expect(reply).toEqual(settled);
          expect(reply).toMatchObject({ status: 'done', submissionId: first.submissionId, requestId, data: { assessment: answer } });
          const history = await init(Operator, { id }).entries({ order: 'ascending' });
          expect(history.items.filter(entry => entry.kind === 'flue.message')).toHaveLength(1);
          expect(conversations).toHaveLength(3);
          expect(conversations.at(-1)).toContain('v3');
          expect(conversations.at(-1)).toContain('v4');
          expect(reply?.data).toEqual({ assessment: answer });
          expect(conversations[0]).toContain(`Cite a published release for ${repository}`);
          expect(conversations[0]).toContain(`Read the latest stable release for ${repository}`);
          expect(conversations.at(-1)).toContain(answer.quote);
          for (const previous of saved) {
            expect(conversations.join(' ')).not.toContain(previous.repository);
            expect(receipt.id).not.toBe(previous.receipt.id);
            expect(receipt.submissionId).toBe(previous.receipt.submissionId);
            await expect(readAssessment(payload, previous.receipt)).rejects.toThrow();
            await expect(abortAssessment(payload, previous.receipt)).rejects.toThrow();
          }
          expect(conversations.join(' ')).not.toMatch(/synthetic-parent-only|synthetic-assertion|fixture-parent-only/);
          saved.push({ payload, receipt, repository, run });
        }
        await runtime.stop();
        runtime = undefined;
        authorized.clear();
        runtime = await boot();
        for (const { payload, receipt, repository, run } of saved) {
          const reply = await readAssessment(payload, receipt, AbortSignal.timeout(5000));
          expect(await readAssessment(payload, receipt, AbortSignal.timeout(5000))).toEqual(reply);
          const originals = [...facts.get(receipt.id)!.values()];
          expect(originals).toMatchObject([{ tag: 'v3' }, { tag: 'v4' }]);
          const report = await child(repository, { kind: 'settled', repository,
            evidence: originals[0], answer: reply?.data.assessment }, 1, run);
          expect(await report.json()).toEqual({ repository, tag: 'v3', summary: `Release for ${repository}`,
            source: `https://api.github.com/repos/${repository}/releases/latest`, quote: `Fix for ${repository}.` });
        }
        expect(reads).toEqual(saved.flatMap(item => [item.receipt.id, item.receipt.id]));
        const { payload, receipt } = saved[0];
        const stale = AbortSignal.abort(new Error('Read interrupted'));
        await expect(readAssessment(payload, receipt, stale)).rejects.toThrow('Read interrupted');
        expect(await readAssessment(payload, receipt, AbortSignal.timeout(5000))).toMatchObject({ submissionId: receipt.submissionId });
      } finally {
        authorized.clear(); facts.clear(); reads.length = 0;
        await runtime?.stop();
        await rm(directory, { recursive: true, force: true });
      }
    }, 60_000);

    if (ownsNext()) it('accounts for unanswered model failure without inventing evidence or retrying the paid operation', async () => {
      const faux = fauxProvider({ provider: 'offline-failed', models: [{ id: 'brief' }] });
      const attempts: string[] = [];
      faux.setResponses([() => {
        attempts.push('failed');
        return fauxAssistantMessage('', { stopReason: 'error', errorMessage: '503 service unavailable' });
      }, () => { attempts.push('repeated'); return fauxAssistantMessage('unexpected retry'); }]);
      const runtime = await start({ agents: [Operator], providers: [faux.provider] });
      try {
        const payload = prepareAssessment({ ...grant('failed', 'acme/a'), model: 'offline-failed/brief',
          instructions: 'Read one release', tools: [{ name: 'read_release', description: 'Read one release' }] }, 'Summarize acme/a');
        const receipt = await dispatchAssessment(payload);
        await init(Operator, { id: payload.id }).read(receipt, { signal: AbortSignal.timeout(5000) });
        const result = await readAssessment(payload, receipt, AbortSignal.timeout(5000));
        expect(result).toMatchObject({ requestId: payload.requestId, submissionId: receipt.submissionId,
          status: 'unanswered', reason: 'model_error', text: '', data: {} });
        expect(await readAssessment(payload, receipt, AbortSignal.timeout(5000))).toEqual(result);
        expect(attempts).toEqual(['failed']);
      } finally { await runtime.stop(); }
    });

    if (ownsNext()) it('distinguishes an interrupted observation from a revoked and durably aborted assessment', async () => {
      const faux = fauxProvider({ provider: 'offline-cancel', models: [{ id: 'brief' }] });
      faux.setResponses([fauxAssistantMessage(fauxToolCall('read_release', {}), { stopReason: 'toolUse' })]);
      const runtime = await start({ agents: [Operator], providers: [faux.provider] });
      const gate = pendingRecipient();
      holdRead = async signal => { await gate.fetch(new Request('https://fixture.invalid/release', { signal })); };
      const binding = grant('owner-cancel', 'acme/a');
      const payload = prepareAssessment({ ...binding, model: 'offline-cancel/brief', instructions: 'Read one release',
        tools: [{ name: 'read_release', description: 'Read the latest stable release' }] }, 'Summarize acme/a');
      const { id } = payload;
      authorized.set(id, { repository: 'acme/a', ...binding });
      try {
        const receipt = await dispatchAssessment(payload);
        await within(gate.entered, 'tool authorization', 5000);
        // A live tool cannot complete until released. Its parent's status request must
        // finish independently, without stopping the tool or starting another run.
        await expect(within(readAssessment(payload, receipt, AbortSignal.timeout(4000)),
          'one pending submission observation', 3000)).resolves.toBeNull();
        const controller = new AbortController();
        const pending = readAssessment(payload, receipt, controller.signal);
        controller.abort(new Error('Observer gone'));
        await expect(pending).rejects.toThrow('Observer gone');
        // Control: Pi distinguishes withdrawal of a queued follow-up from stopping
        // the placed root. The adapter itself never submits a second message.
        const client = init(Operator, { id });
        const queued = await client.dispatch({ message: 'Not for delivery', whenBusy: 'followUp' });
        await expect(within(readAssessment(payload, receipt, AbortSignal.timeout(4000)),
          'original submission while a follow-up is queued', 3000)).resolves.toBeNull();
        // Observe the same admitted receipt both times. Only the response number changes.
        const queuedStatus = (submissionId: number) => Response.json({ submissionId, status: 'queued' },
          { status: 202, headers: { 'flue-protocol': '1' } });
        submissionResponse.mockReturnValueOnce(queuedStatus(receipt.submissionId));
        await expect(readAssessment(payload, receipt, AbortSignal.timeout(4000))).resolves.toBeNull();
        submissionResponse.mockReturnValueOnce(queuedStatus(queued.submissionId));
        expect(await readAssessment(payload, receipt, AbortSignal.timeout(4000)).catch(assessmentRefused)).toBe(true);

        const { submissionId, requestId } = receipt;
        const headers = { 'flue-protocol': '1' };
        submissionResponse.mockReturnValueOnce(Response.json({ submissionId, status: 'done' }, { status: 202, headers }));
        expect(await readAssessment(payload, receipt, AbortSignal.timeout(4000)).catch(assessmentRefused)).toBe(true);
        submissionResponse.mockReturnValueOnce(Response.json({ submissionId, requestId, status: 'done', text: '',
          data: { assessment: { tag: 'v3' } } }, { status: 201, headers }));
        expect(await readAssessment(payload, receipt, AbortSignal.timeout(4000)).catch(assessmentRefused)).toBe(true);

        expect(await client.abortSubmission(queued)).toBe('aborted');
        expect(await client.read(queued, { signal: AbortSignal.timeout(5000) })).toMatchObject({ status: 'unanswered', reason: 'aborted' });
        authorized.delete(id);
        await within(abortAssessment(payload, receipt), 'durable cancellation', 5000);
        gate.release();
        await client.read(receipt, { signal: AbortSignal.timeout(5000) });
        await expect(readAssessment(payload, receipt, AbortSignal.timeout(5000)))
          .resolves.toMatchObject({ status: 'unanswered', reason: 'aborted', submissionId: receipt.submissionId, data: {} });
        expect(reads).toEqual([]);
      } finally {
        gate.release(); holdRead = undefined; authorized.clear(); reads.length = 0;
        await runtime.stop();
      }
    });
  });

}
