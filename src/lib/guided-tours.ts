// Shared wire constraints. Step names belong to the UI and can evolve independently.
export const operatorTourIds = [
  'operator-runs', 'operator-catalog', 'operator-installed', 'operator-release', 'operator-updates',
  'operator-import', 'operator-create', 'operator-configure', 'operator-schedule', 'operator-submit',
  'operator-run', 'operator-remove', 'operator-result', 'operator-diagnostics', 'operator-recovery',
  'operator-management', 'operator-access', 'operator-audience', 'operator-limits', 'operator-register',
  'operator-shared', 'operator-versions', 'operator-permissions', 'operator-policy', 'operator-publication',
  'operator-submissions', 'operator-review', 'operator-activity',
] as const;
export const tourIds = ['dashboard', 'vibe', 'code', 'tasks', 'storage', 'github', 'switcher', 'vscode', 'settings', ...operatorTourIds] as const;
export const tourStepPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const tourStepLimit = 48;
