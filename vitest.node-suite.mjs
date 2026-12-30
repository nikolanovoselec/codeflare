// The backend test files that run under plain Node instead of the Workers pool.
//
// Single source of truth for three consumers that must never drift: the Workers
// config excludes this list, the Node config includes it, and the CI
// completeness gate uses it to partition the expected file set. When the three
// were separate literals, a file could be dropped from both configs and simply
// stop running while CI stayed green.
export const NODE_SUITE_FILES = [
  // Isolated Wrangler/workerd fixture verifies the real Worker Loader boundary.
  'src/__tests__/operators/loader-runtime.test.ts',
  // Fresh root-export RPC + automatically scheduled parent alarms; no Flue workload.
  'src/__tests__/operators/dispatcher-plan-rpc.test.ts',
  'src/__tests__/operators/loader-flue.test.ts',
  'src/__tests__/operators/loader-flue-1.test.ts',
  'src/__tests__/operators/loader-flue-2.test.ts',
  // Materialize the shipped application in an empty directory for offline acquisition.
  'src/__tests__/operators/operator-authoring.test.ts',
  // Synchronous Dispatcher staging against real, reopenable SQLite.
  'src/__tests__/operators/dispatcher-capture.test.ts',
  // Phase-1 regression fence for canonical local-review packet bytes.
  'src/__tests__/operators/legacy-review-unchanged.test.ts',
  'src/__tests__/operators/approved-git-pack.test.ts',
  // CI gate scripts: spawned as subprocesses against temp trees.
  'src/__tests__/ci/suite-gates.test.ts',
  'src/__tests__/ci/usage-d1-deploy.test.ts',
  'src/__tests__/lib/local-statusline-repo.test.ts',
  // Pi extension coverage that requires native filesystem behavior.
  'src/__tests__/lib/pi-classic-session-binding.test.ts',
  // Pi graph tools use Node filesystem and subprocess APIs.
  'src/__tests__/lib/graphify-native.test.ts',
  'src/__tests__/lib/pi-read-only-graph.test.ts',
  'src/__tests__/lib/pi-vault-repository.test.ts',
  'src/__tests__/lib/pi-memory-inject.test.ts',
  'src/__tests__/lib/pi-memory-vault-delivery.test.ts',
  'src/__tests__/lib/pi-native-notifications.test.ts',
  'src/__tests__/lib/pi-post-compaction-recall.test.ts',
  'src/__tests__/lib/pi-smart-compact-config.test.ts',
  'src/__tests__/lib/pi-review-scope.test.ts',
  'src/__tests__/lib/pi-sidebar-approval.test.ts',
  'src/__tests__/lib/review-enforcement.test.ts',
  // The dedicated Pi selector/consumer import the native shell-backed local
  // Review extension; workerd has no node:child_process module.
  'src/__tests__/lib/operator-review-selector.test.ts',
  'src/__tests__/lib/operator-review-remote.test.ts',
  'src/__tests__/operators/review-boundary-selector.test.ts',
  'src/__tests__/operators/review-published-result.test.ts',
  'src/__tests__/operators/review-connected-lifecycle.test.ts',
  'src/__tests__/operators/conductor-prepared-runtime.test.ts',
  // Node Action transport plus the existing native Wrangler producer fixture.
  'src/__tests__/operators/conductor-protected-publication.test.ts',
  'src/__tests__/lib/review-completion-state.test.ts',
  'src/__tests__/lib/review-helpers.test.ts',
  // Executes browser-script bytes after an esbuild keepNames bundle; workerd
  // cannot evaluate the isolated page realm used by these injected scripts.
  'src/__tests__/lib/vault-browser-bundle.test.ts',
  'src/__tests__/lib/vault-manifest-detection.test.ts',
];

// Both real Wrangler/workerd fixtures get independent process boundaries.
// Ordinary filesystem tests cannot obscure a native hang.
export function nodeSuiteFiles(group = 'all') {
  if (group === 'all') return NODE_SUITE_FILES;
  if (group === 'native') return ['src/__tests__/operators/loader-runtime.test.ts'];
  if (group === 'flue') return [
    'src/__tests__/operators/loader-flue.test.ts',
    'src/__tests__/operators/loader-flue-1.test.ts',
    'src/__tests__/operators/loader-flue-2.test.ts',
  ];
  if (group === 'rest') return NODE_SUITE_FILES.filter(file => !nodeSuiteFiles('native').includes(file) && !nodeSuiteFiles('flue').includes(file));
  throw new Error(`Unsupported Node test group: ${group}`);
}
