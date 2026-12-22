export const DELIVERY = {
  kicker: 'Agentic Delivery',
  title: 'From intent to verified delivery.',
  lead: 'You set the goal and approve delivery. Agents follow the same governed path for a code change or an infrastructure rollout.',
  terminal: 'codeflare · delivery graph',
  intake: ['Human intent', 'Goal', 'Specification', 'Tasks & Graphs'],
  execution: {
    title: 'Autonomous execution',
    detail: 'Agents build and test against the acceptance criteria.',
  },
  validator: {
    title: 'Validator',
    detail: 'When enabled, checks each completed task against your intent.',
    retry: 'Reopen',
    reason: 'Send the task back to execution if it drifts.',
    path: 'Validator sends the task back to autonomous execution.',
    pass: 'Accept',
    next: 'Loop advances ready work when enabled.',
  },
  review: {
    title: 'Launch independent review',
    detail: 'Reviewers check code, specs and docs in parallel, each with a fresh context.',
  },
  triage: {
    title: 'Triage',
    detail: 'Decide which findings need a fix.',
    retry: 'Remediation',
    reason: 'Return accepted fixes to execution, then relaunch review.',
    path: 'Remediation sends fixes back to autonomous execution, then launches independent review again.',
    pass: 'No accepted fixes remain',
  },
  release: ['CI must pass', 'Human approval', 'Delivery', 'Verify the outcome'],
  foot: 'Code: verify the merged change against the spec. Infrastructure: patch only approved hosts and check service health.',
} as const;
