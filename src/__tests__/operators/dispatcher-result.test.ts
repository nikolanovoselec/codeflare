import { describe, expect, it } from 'vitest';
import { assessmentOutcome, proposalValue } from '../../operators/dispatcher-result';

const receipt = { id: `run.${'a'.repeat(64)}`, requestId: 'original', submissionId: 1 };
const answer = { requestId: receipt.requestId, submissionId: 1, status: 'done', text: 'Not evidence' };

describe('REQ-OPERATOR-048: one exact Flue 3 assessment', () => {
  it('keeps only the proposal, independent of text size and field order', () => {
    const assessment = { quote: '漢字 🧪', evidence: [{ id: 'release' }], available: false, other: null };
    const bytes = new TextEncoder().encode(JSON.stringify(assessment)).length;
    const first = { ...answer, text: 'x'.repeat(1024 * 1024), data: { assessment } };
    const outcome = assessmentOutcome(receipt, first, bytes);
    expect(outcome).toEqual({ status: 'answered', assessment });
    expect(assessmentOutcome(receipt, { data: first.data, ...answer }, bytes)).toEqual(outcome);
    expect(() => assessmentOutcome(receipt, first, bytes - 1)).toThrow('Assessment exceeds admitted capacity');
    first.data.assessment.evidence[0].id = 'replacement';
    expect(outcome).toMatchObject({ assessment: { evidence: [{ id: 'release' }] } });
  });

  it('refuses overflow in a finish argument instead of serializing it as null', () => {
    expect(() => JSON.parse('{"decision":{"confidence":1e999}}', proposalValue)).toThrow('Invalid proposal JSON');
  });

  it.each(['dispatcher-progress', 'dispatcher-readiness', 'seal-preflight', 'completion', 'result'])(
    'does not adopt a legacy %s part as settlement or progress', name => {
      const part = { [name]: { success: true, submissionId: '1' } };
      for (const data of [part, { ...part, assessment: {} }]) {
        expect(() => assessmentOutcome(receipt, { ...answer, data }, 1024)).toThrow('Unconfirmed assessment');
      }
    });

  it.each(['model_error', 'faulted'])('exposes a closed failure for %s without provider detail or invented progress', reason => {
    const reply = { ...answer, status: 'unanswered', reason, detail: 'PRIVATE', data: {}, text: '' };
    expect(assessmentOutcome(receipt, reply, 1024)).toEqual({ status: 'failed', reason });
    expect(() => assessmentOutcome(receipt, { ...reply, data: { assessment: {} } }, 1024)).toThrow();
  });

  it.each(['interrupted', 'aborted', 'reset', 'queued', 'unknown'])('holds %s without a reportable row', reason => {
    expect(() => assessmentOutcome(receipt, { ...answer, status: 'unanswered', reason, text: '', data: {} }, 1024)).toThrow();
  });
});
