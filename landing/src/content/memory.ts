import { SPINE } from './site';

export const MEMORY = {
  kicker: 'Memory Engineering',
  title: 'Your agent remembers why.',
  lead: 'You fixed a double charge in web checkout. Weeks later, you ask your agent to add retries on mobile. It retrieves your decision to reuse the original payment key and the test that caught the duplicate charge.',
  layers: [
    { name: 'Short-term', action: 'Follow the work', text: 'Your agent keeps the failing test, the latest tool output and your corrections in view as you debug.' },
    { name: 'Medium-term', action: 'Pick up the thread', text: 'Codeflare saves decisions and open questions as you work. When the conversation fills up, it automatically recalls what you were working on.' },
    { name: 'Long-term', action: 'Reuse the lesson', text: 'Codeflare consolidates what worked, what failed and why. Your agent can draw on that experience when the same problem surfaces in another project.' },
  ],
  context: 'The knowledge graph links decisions to requirements, tests and pull requests. You can trace the agent’s advice back to the code that proved it.',
  rows: [
    { actor: 'Session 1', label: 'failed', text: 'After a timeout, retrying with a new key charged the customer twice.', state: 'is-fail' },
    { actor: 'Decision', label: 'captured', text: 'Reuse the same key so the provider returns the original charge.', state: 'is-work' },
    { actor: 'Memory', label: 'consolidated', text: 'Saved the failed approach, the fix and the reason for it.', state: 'is-work' },
    { actor: 'Knowledge graph', label: 'linked', text: `${SPINE.req} → retry policy → regression test → ${SPINE.pr}`, state: 'is-work' },
    { actor: 'Session 2', label: 'recalled', text: 'The agent finds the policy while adding retries to mobile checkout.', state: 'is-work' },
    { actor: 'Retry test', label: 'passed', text: 'Two attempts, one charge. Both returned the same receipt.', state: 'is-pass' },
  ],
  caption: 'The new checkout uses the original decision without asking the engineer to explain it again.',
};
