import { clientModule, clientSource } from '../../scripts/operator-package/dispatcher-runtime.mjs';
import type { DispatcherApplication } from './distribution';
import { loadOperatorWorker, type OperatorLoaderBinding } from './loader';

/** The compiler and existing author projects pin the original client bytes. Wrap
 * its public application() entry only in the private Worker. '+' is outside the
 * approved bundle path alphabet. Neither module has any parent bindings. */
const implementation = 'codeflare+dispatcher-v1.js';
export const diagnosticClientSource = String.raw`
export * from './${implementation}';
import { application as create, TransportDenied, UnknownEffect, CapacityExceeded } from './${implementation}';

// A child report, not parent authority. Never inspect a thrown message, stack,
// body or property. The pinned client still chooses the response and status.
function failureReason(error) {
  try {
    if (error instanceof TransportDenied) return 'transport-denied';
    if (error instanceof UnknownEffect) return 'effect-unknown';
    if (error instanceof CapacityExceeded) return 'capacity-exceeded';
    if (error instanceof SyntaxError) return 'syntax-error';
    if (error instanceof TypeError) return 'type-error';
    if (error instanceof RangeError) return 'range-error';
  } catch { /* Inaccessible throw. */ }
  return 'handler-error';
}
export function application(handlers) {
  return { async fetch(request, env) {
    let reason;
    function observe(handler) {
      if (!handler) return handler;
      return async (...args) => {
        try {
          const result = await Reflect.apply(handler, handlers, args);
          reason = 'result-serialization';
          return result;
        } catch (error) {
          reason = failureReason(error);
          throw error;
        }
      };
    }
    const reply = await create({
      get plan() { return observe(handlers.plan); },
      get tool() { return observe(handlers.tool); },
      get recovery() { return handlers.recovery; },
    }).fetch(request, env);
    if (!reply.ok) {
      try {
        if (!reason && reply.status === 403) reason = 'handler-unavailable';
        if (!reason && [400, 404, 415].includes(reply.status)) reason = 'invalid-step';
        if (reason) reply.headers.set('x-codeflare-dispatcher-failure', reason);
      } catch { /* A diagnostic cannot change the response. */ }
    }
    return reply;
  } };
}
`;

/** REQ-OPERATOR-229. The caller has verified the artifact and scoped this step's capability.
 * Never clone a parent Request, pass its context, or retain an entrypoint between steps. */
export function invokeDispatcherChild(loader: OperatorLoaderBinding, approved: DispatcherApplication, capability: Fetcher | null, input: unknown, signal?: AbortSignal) {
  const request = new Request('https://operator.internal/step', {
    method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), redirect: 'manual',
  });
  if (Object.hasOwn(approved.modules, clientModule) || Object.hasOwn(approved.modules, implementation)) {
    throw new Error('Dispatcher client module is reserved');
  }
  const modules = { ...approved.modules, [clientModule]: { js: capability ? diagnosticClientSource : clientSource },
    ...(capability ? { [implementation]: { js: clientSource } } : {}) };
  return loadOperatorWorker(loader, { ...approved, modules }, capability, null).fetch(request);
}
