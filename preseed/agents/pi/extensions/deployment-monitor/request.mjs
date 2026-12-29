// Shared by the CLI and review extensions. The worker receives only the five
// identity fields; the target label belongs to the public launch description.
export function validDeploymentIdentity({ repo, workflowId, run, branch, head, pr, cwd }) {
  return pr === undefined && cwd === undefined
    && typeof repo === 'string' && /^[\w-]+\/[\w.-]+$/.test(repo) && !/\/\.{1,2}$/.test(repo)
    && Number.isSafeInteger(workflowId) && workflowId > 0 && Number.isSafeInteger(run) && run > 0
    && typeof branch === 'string' && /^[\w.-][\w./-]{0,254}$/.test(branch)
    && typeof head === 'string' && /^[0-9a-f]{40}$/.test(head);
}

export function deploymentDescription(target, run) {
  return typeof target === 'string' && /^[\w.-]{1,60}$/.test(target) ? `Watch ${target} #${run}` : undefined;
}

// Only a standalone resolver receipt can bypass PR admission and accounting.
export function isDeploymentLaunch(args) {
  if (args?.subagent_type !== 'ci-monitor' || args.run_in_background !== true || args.inherit_context !== false
    || typeof args.prompt !== 'string' || typeof args.description !== 'string' || Object.keys(args).length !== 5) return false;
  let request;
  try { request = JSON.parse(args.prompt); } catch { return false; }
  return request !== null && Object.keys(request).length === 5 && validDeploymentIdentity(request)
    && args.description === deploymentDescription(args.description.split(' ')[1], request.run);
}
