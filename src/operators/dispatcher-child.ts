import { clientModule, clientSource } from '../../scripts/operator-package/dispatcher-runtime.mjs';
import type { DispatcherApplication } from './distribution';
import { loadOperatorWorker, type OperatorLoaderBinding } from './loader';

/** REQ-OPERATOR-229. The caller has verified the artifact and scoped this step's capability.
 * Never clone a parent Request, pass its context, or retain an entrypoint between steps. */
export function invokeDispatcherChild(loader: OperatorLoaderBinding, approved: DispatcherApplication, capability: Fetcher | null, input: unknown, signal?: AbortSignal) {
  const request = new Request('https://operator.internal/step', {
    method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), redirect: 'manual',
  });
  if (Object.hasOwn(approved.modules, clientModule)) throw new Error('Dispatcher client module is reserved');
  const modules = { ...approved.modules, [clientModule]: { js: clientSource } };
  return loadOperatorWorker(loader, { ...approved, modules }, capability, null).fetch(request);
}
