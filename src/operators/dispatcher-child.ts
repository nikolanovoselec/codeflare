import type { OperatorBundle } from './distribution';
import { loadOperatorWorker, type OperatorLoaderBinding } from './loader';

/** REQ-OPERATOR-229. The caller has verified the artifact and scoped this step's capability.
 * Never clone a parent Request, pass its context, or retain an entrypoint between steps. */
export function invokeDispatcherChild(loader: OperatorLoaderBinding, approved: OperatorBundle, capability: Fetcher, input: unknown) {
  const request = new Request('https://operator.internal/step', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), redirect: 'manual',
  });
  return loadOperatorWorker(loader, approved, capability, null).fetch(request);
}
