export const DELIVERY = {
  kicker: 'Agentic Delivery',
  title: 'From intent to verified delivery.',
  lead: 'Codeflare is an agentic engineering engine for software delivery, infrastructure engineering and operations.',
  lifecycle: 'In the agentic delivery lifecycle (ADLC), you define the goal and scope. Codeflare runs the tasks. Independent reviewers and CI check the same revision. You decide whether to release, then verify the result.',
  workspace: 'Explore the workspace',
  graphLabel: 'codeflare · delivery graph',
  define: {
    title: 'Define',
    steps: [
      { label: 'Human intent', icon: 'M3 4h18v13H9l-6 4zM7 9h10M7 12.5h6' },
      { label: 'Goal', icon: 'M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12 21 3M17 3v4h4' },
      { label: 'Specification', icon: 'M5 2h10l4 4v16H5zM14 2v5h5M9 12h6M9 16h6' },
      { label: 'Tasks & Graphs', icon: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4' },
    ],
  },
  execution: {
    title: 'Autonomous execution',
    detail: 'Agents build and test against the acceptance criteria.',
  },
  validator: {
    title: 'Validator',
    detail: 'When enabled, checks a sample of the work against your request.',
    retry: 'Reopen',
    reason: 'Task drifted from scope.',
    path: 'Validator sends the task back to autonomous execution.',
    pass: 'Accept',
    next: 'Loop can start the next ready task.',
  },
  review: {
    title: 'Independent review',
    detail: 'Isolated reviewers check code, specs and docs in parallel.',
  },
  triage: {
    title: 'Triage',
    detail: 'Decide which findings to fix.',
    retry: 'Remediation',
    reason: 'Apply fixes and repeat the review.',
    path: 'Remediation sends fixes back to autonomous execution, then launches independent review again.',
    pass: 'No accepted fixes remain',
  },
  release: {
    title: 'Release',
    steps: [
      { label: 'CI must pass', icon: 'M2 12h5l3-7 4 14 3-7h5' },
      { label: 'Human approval', icon: 'M15 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 21v-2a6 6 0 0 1 6-6h3M14 17l3 3 5-6' },
      { label: 'Delivery', icon: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5' },
      { label: 'Verify the outcome', icon: 'M21 12a9 9 0 1 1-9-9 9 9 0 1 1 9 9M8 12l3 3 5-6' },
    ],
  },
} as const;
