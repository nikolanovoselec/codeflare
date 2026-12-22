import { SPINE } from './site';

export const EVALUATION = {
  kicker: 'Eval Engineering',
  title: 'The agent doesn’t get to grade its own work.',
  lead: 'At Codeflare, we design agent workflows around five questions.',
  stages: [
    { name: 'Prompt', question: 'What should change?' },
    { name: 'Context', question: 'What does the agent need to know?' },
    { name: 'Loop', question: 'When should it stop?' },
    { name: 'Graph', question: 'Which tasks depend on others?' },
    { name: 'Eval', question: 'Does the work match the request?' },
  ],
  validation:
    'While task validation is enabled, policy locks the task definition. At completion, an isolated Validator ' +
    'automatically checks a sample of the changes against your request without the agent’s conversation or tools. ' +
    'It can reopen the task for drift, extra scope or needless complexity.',
  gate: {
    req: SPINE.req,
    criterion: `${SPINE.ac}: payment idempotency`,
    mode: 'Example · Validator and Loop enabled',
    rows: [
      { actor: 'Task #14', label: 'locked', text: 'A payment retry with the same key must return the original charge.' },
      { actor: 'Agent', label: 'submitted', text: 'Added idempotency checks to payments and refunds.' },
      { actor: 'Validator', label: 'reopened', state: 'is-fail', text: 'Scope expansion: task #14 does not cover refunds.' },
      { actor: 'Agent', label: 'corrected', state: 'is-work', text: 'Removed the refund changes. Payment retries reuse the original charge.' },
      { actor: 'Validator', label: 'accepted', state: 'is-pass', text: 'Only payment retries changed, as requested.' },
      { actor: 'Loop', label: 'advanced', state: 'is-pass', text: 'Started task #15: document the payment retry response.' },
    ],
    caption: `Task acceptance checks intent. Separate reviewers check the code, spec and docs on ${SPINE.pr}.`,
  },
};
