/** Negative fixtures only. Retired bytes and authenticated callback requests must never select an execution path. */
const normalHosting = {
  kind: 'normal', binding: 'FLUE_DISPATCHER_AGENT', className: 'FlueDispatcherAgent', migrationTag: 'v1',
} as const;

export function normalDispatcherBundle() {
  return {
    schemaVersion: 2 as const, hosting: { ...normalHosting }, sourceCommit: 'a'.repeat(40),
    versions: { runtime: '2.3.0', vitePlugin: '2.3.0', agents: '0.30.1' } as const,
    className: 'FlueDispatcherAgent' as const, compatibilityDate: '2026-09-10' as const,
    compatibilityFlags: ['nodejs_compat'] as ['nodejs_compat'], mainModule: 'index.js',
    modules: {
      'index.js': { js: 'export class FlueDispatcherAgent {}\nexport default { fetch() { throw new Error("Must not execute during acquisition") } };' },
      'resources/intent.txt': { text: 'Trusted installed application\néxact resource bytes\n' },
    },
  };
}

const connectionSecret = 'fixture-installation-secret-not-a-provider-credential';
const normalDeployment = {
  controlOrigin: 'https://installed-dispatcher.example.test',
  workerName: 'installed-dispatcher', workerVersionId: '11111111-2222-4333-8444-555555555555',
  sourceCommit: 'a'.repeat(40), compilerCommit: 'c'.repeat(40),
};

export function normalCallback(activityId: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://operator.internal/v1/dispatcher/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${connectionSecret}`,
      'x-codeflare-operator-installation': 'installation',
      'x-codeflare-operator-worker-version': normalDeployment.workerVersionId, 'x-codeflare-operator-activity': activityId,
      'x-codeflare-operator-generation': '1', 'x-codeflare-operator-release': 'release',
      'x-codeflare-operator-connection-revision': '1', ...headers }, body: JSON.stringify(body),
  });
}
