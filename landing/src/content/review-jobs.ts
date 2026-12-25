// PR #1813, develop at 7bc967bf. Preserve launch and finish order even
// though the waits between the eight events are compressed for playback.
export const jobs = [
  ['code-reviewer', 'Review Chat font startup', 9, '4 tool uses · 24.6k token · 28.6s'],
  ['spec-reviewer', 'Review first-paint acceptance criteria', 12, '6 tool uses · 69.5k token · 69.2s'],
  ['doc-updater', 'Check Chat startup documentation', 10.5, '5 tool uses · 35.8k token · 54.4s'],
  ['ci-monitor', 'Monitor PR #1813 CI', 14, '1 tool use · 5.4k token · 141.0s'],
] as const;
