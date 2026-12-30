/// <reference types="@cloudflare/vitest-plugin/types" />
import { describe, expect, it, vi } from 'vitest';
import { normalizeContext, type AssistantMessageEvent } from '@earendil-works/pi-ai';
import { fixture, start, genericWire, modelResponse, capacitySourceUrl as sourceUrl,
  capacityReceipt as receipt, fillCapacityReads as fillReads } from './fixtures/dispatcher-production';
import * as assessments from '../../operators/dispatcher-assessment';
import { readModelEvents } from '../../operators/dispatcher-model-stream';

describe('REQ-OPERATOR-103: full-capacity Dispatcher operation accounting', () => {
  it('REQ-OPERATOR-047: default 1024 journal counts distinct reads and inference while cached operations reuse slots', async () => {
    const paid: string[] = [];
    const observed: number[] = [];
    const answers: AssistantMessageEvent[] = [];
    let phase = 'admission';
    await fixture(async f => {
      vi.stubGlobal('fetch', (request: Request) => { paid.push(request.url); return modelResponse(); });
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
        const transcript = normalizeContext({ messages: [{ role: 'user', content: 'Research', timestamp: 1 }] });
        for (let attempt = 0; attempt < 2; attempt++) {
          phase = attempt ? 'model replay' : 'model reservation';
          const response = await f.activity.streamAssessmentModel(id, transcript);
          phase = attempt ? 'replay stream' : 'model stream';
          await readModelEvents(response, event => { if (event.type === 'done') answers.push(event); });
        }
        return { id, requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>;
      });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, { requestId, submissionId }) =>
        ({ requestId, submissionId, status: 'done' as const, text: '', data: { assessment: { result: 'Research' } } }));
      const drive = await start(f);
      if (!drive.ok || drive.state.status !== 'completed') {
        const summary = await f.activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
        throw new Error(`Capacity run stopped during ${phase}: ${JSON.stringify({ reads: f.sent.length, sends: paid.length,
          answers: answers.length, drive: drive.ok ? drive.state.status : drive.reason,
          diagnostic: summary.status === 200 ? summary.value.diagnosis : summary.code })}`);
      }
      expect(answers).toHaveLength(2);
      expect(answers[1]).toEqual(answers[0]);
      expect(paid).toHaveLength(1);
      expect(observed).toEqual([200, 403]);
      expect(f.sent).toHaveLength(1023);
      expect(await f.activity.collectBrowserResult()).toMatchObject({ ok: true, detail: { result: { completed: true } } });
    }, { repositoryOnly: true, managedProviderDefault: true, realInterceptors: true, loggingEnabled: false,
      applicationPlan: async (body, capability) => {
        if (body.kind === 'prepare') {
          phase = 'distinct source reads';
          await fillReads({ capability }, 1023);
          phase = 'cached source and receipt';
          observed.push((await capability.fetch(genericWire('source', { operationId: 'capacity-read-0', url: sourceUrl }))).status);
          expect(await receipt({ capability }, 'capacity-read-0')).toMatchObject({ operationCount: 1023, operationLimit: 1024 });
          phase = 'assessment admission';
          return { kind: 'dispatch', instructions: 'Research', message: 'Research', tools: [], checkpoint: 1, context: null };
        }
        phase = 'full journal receipt and refusal';
        expect(await receipt({ capability }, 'capacity-read-0')).toMatchObject({ operationCount: 1024, operationLimit: 1024 });
        observed.push((await capability.fetch(genericWire('source', { operationId: 'new-over-default-read', url: sourceUrl }))).status);
        return { kind: 'complete', result: { completed: true }, checkpoint: null };
      } });
  }, 120000);
});
