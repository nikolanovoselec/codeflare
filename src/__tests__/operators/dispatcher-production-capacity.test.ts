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
    await fixture(async f => {
      vi.stubGlobal('fetch', (request: Request) => { paid.push(request.url); return modelResponse(); });
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
        const transcript = normalizeContext({ messages: [{ role: 'user', content: 'Research', timestamp: 1 }] });
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await f.activity.streamAssessmentModel(id, transcript);
          await readModelEvents(response, event => { if (event.type === 'done') answers.push(event); });
        }
        return { id, requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>;
      });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, { requestId, submissionId }) =>
        ({ requestId, submissionId, status: 'done' as const, text: '', data: { assessment: { result: 'Research' } } }));
      await start(f);
      expect(answers).toHaveLength(2);
      expect(answers[1]).toEqual(answers[0]);
      expect(paid).toHaveLength(1);
      expect(observed).toEqual([200, 403]);
      expect(f.sent).toHaveLength(1023);
      expect(await f.activity.collectBrowserResult()).toMatchObject({ ok: true, detail: { result: { completed: true } } });
    }, { repositoryOnly: true, managedProviderDefault: true, realInterceptors: true, loggingEnabled: false,
      applicationPlan: async (body, capability) => {
        if (body.kind === 'prepare') {
          await fillReads({ capability }, 1023);
          observed.push((await capability.fetch(genericWire('source', { operationId: 'capacity-read-0', url: sourceUrl }))).status);
          expect(await receipt({ capability }, 'capacity-read-0')).toMatchObject({ operationCount: 1023, operationLimit: 1024 });
          return { kind: 'dispatch', instructions: 'Research', message: 'Research', tools: [], checkpoint: 1, context: null };
        }
        expect(await receipt({ capability }, 'capacity-read-0')).toMatchObject({ operationCount: 1024, operationLimit: 1024 });
        observed.push((await capability.fetch(genericWire('source', { operationId: 'new-over-default-read', url: sourceUrl }))).status);
        return { kind: 'complete', result: { completed: true }, checkpoint: null };
      } });
  }, 120000);
});
