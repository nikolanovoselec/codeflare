import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryProbe } from '../../src/__tests__/operators/fixtures/recovery-probe.mjs';

for (const failure of ['journal.lookup', 'model.input']) {
  test(`REQ-OPERATOR-229: identify ${failure} even when the final marker is missing`, async () => {
    const events = [];
    const { step, settlement } = recoveryProbe('tool', 'resume', event => events.push(event));
    const cause = new Error('private-canary');
    await assert.rejects(async () => {
      await step('journal.lookup', () => { if (failure === 'journal.lookup') throw cause; });
      await step('model.input', async () => { throw cause; });
    }, error => error === cause);
    settlement({ status: 'unanswered', reason: 'model_error', detail: cause.message, data: { private: cause.message } });
    assert.deepEqual(events.filter(e => e.outcome === 'failed').map(e => e.stage), [failure]);
    assert.deepEqual(events.filter(e => e.outcome === 'ok').map(e => e.stage), failure === 'model.input' ? ['journal.lookup'] : []);
    assert.deepEqual(events.at(-1), { scenario: 'tool', phase: 'resume', stage: 'settlement', outcome: 'unanswered', reason: 'model_error' });
    assert.doesNotMatch(JSON.stringify(events), /private-canary/);
  });
}

test('tool JSON rejection survives a model_error wrapper without exposing tool output', () => {
  const events = [];
  const probe = recoveryProbe('tool', 'resume', event => events.push(event));
  probe.toolFailure([{ type: 'text', text: '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>' }]);
  probe.settlement({ status: 'unanswered', reason: 'model_error', detail: 'private-canary' });
  probe.toolFailure([{ type: 'text', text: 'private-canary' }]);
  assert.deepEqual(events.map(event => event.reason), ['non_json_symbol', 'model_error', 'unknown']);
  assert.doesNotMatch(JSON.stringify(events), /private-canary|<harness>/);
});

test('lost observation leaves a started step, not an invented settlement; unknown reasons stay private', async () => {
  const events = [];
  const { step, settlement } = recoveryProbe('model', 'resume', event => events.push(event));
  const pending = Promise.withResolvers();
  const operation = step('read', () => pending.promise);
  assert.deepEqual(events, [{ scenario: 'model', phase: 'resume', stage: 'read', outcome: 'started' }]);
  pending.resolve(42);
  assert.equal(await operation, 42);
  settlement({ status: 'unanswered', reason: 'interrupted' });
  assert.equal(events.at(-1).reason, 'interrupted');
  settlement({ status: 'unanswered', reason: 'private-canary' });
  assert.equal(events.at(-1).reason, 'unknown');
  assert.doesNotMatch(JSON.stringify(events), /private-canary/);
});
