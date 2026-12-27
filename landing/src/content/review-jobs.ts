// PR #1813 at 7bc967bf. Keep launch and completion order on the compressed replay clock.
export const jobs = [
  { name: 'code-reviewer', task: 'Review Chat font startup', start: 14.5, finish: 18.7,
    activity: 'read image/pi-web/prepare-client.mjs', stats: '4 tool uses · 28.6s' },
  { name: 'spec-reviewer', task: 'Review first-paint acceptance criteria', start: 15.2, finish: 22.2,
    activity: 'read sdd/spec/agents.md', stats: '6 tool uses · 69.2s' },
  { name: 'doc-updater', task: 'Check Chat startup documentation', start: 15.9, finish: 20.5,
    activity: 'read documentation/lanes/architecture.md', stats: '5 tool uses · 54.4s' },
  { name: 'ci-monitor', task: 'Monitor PR #1813 CI', start: 16.6, finish: 24,
    activity: 'Watching PR Checks for 7bc967bf', stats: '1 tool use · 141.0s · CI failed' },
];

const events = jobs.flatMap(job => [job.start, job.finish]).sort((a, b) => a - b);
// Stop counting as soon as CI returns, but leave the results readable.
export const dismissAt = events[events.length - 1] + 1.5;
export const counts = events.slice(0, -1).map((at, i) => ({
  at, until: events[i + 1], active: jobs.filter(job => job.start <= at && at < job.finish).length,
}));
