// CI only. Each process runs one synthetic assessment. Never serialize a thrown
// error, SDK detail, prompt or tool result; the original error still propagates.
const reasons = new Set(['model_error', 'no_model', 'aborted', 'reset', 'faulted', 'orphaned',
  'interrupted', 'restart_limit', 'nothing_to_answer', 'turn_limit']);

export function recoveryProbe(scenario, phase, emit = event => console.log('DISPATCHER_RECOVERY', JSON.stringify(event))) {
  const mark = (stage, outcome) => emit({ scenario, phase, stage, outcome });
  return {
    async step(stage, action) {
      mark(stage, 'started');
      try {
        const value = await action();
        mark(stage, 'ok');
        return value;
      } catch (error) {
        mark(stage, 'failed');
        throw error;
      }
    },
    toolFailure(content) {
      // Synthetic Pi 1.8 diagnostic only. Never copy a tool message into the log.
      const symbol = content.some(block => block.type === 'text' && block.text ===
        '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>');
      emit({ scenario, phase, stage: 'tool.diagnostic', outcome: 'failed', reason: symbol ? 'non_json_symbol' : 'unknown' });
    },
    settlement(reply) {
      if (reply.status === 'done') return mark('settlement', 'done');
      emit({ scenario, phase, stage: 'settlement', outcome: 'unanswered',
        reason: reasons.has(reply.reason) ? reply.reason : 'unknown' });
    },
  };
}
