import { SPINE } from './site';

export const MEMORY = {
  kicker: 'Memory Engineering',
  title: 'Your agent starts where you left off.',
  lead: 'Codeflare captures what worked, what failed, what you decided and why. Across sessions and projects, your agent builds on that experience instead of starting from scratch.',
  layers: [
    { name: 'Short-term', text: 'The current conversation, tool results and work in progress.' },
    { name: 'Medium-term', text: 'Recent decisions and open tasks, recalled automatically after context compaction.' },
    { name: 'Long-term', text: 'Saved preferences, corrections and engineering lessons the agent can look up later.' },
  ],
  context: 'In Advanced mode, Codeflare captures session notes automatically. A knowledge graph links decisions to the work behind them. When a Pi session shuts down cleanly, Codeflare consolidates saved lessons for future sessions.',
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
