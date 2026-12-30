/** Operator-owned capacities. Defaults are shared by the parent, management wire and UI reset controls. */
export const dispatcherCapacityFields = {
  inferenceMessageLimit: { default: 256, label: 'Max inference messages', help: 'Maximum complete JSON messages per inference request. The independent inference byte limit and model context still apply.' },
  inferenceToolLimit: { default: 128, label: 'Max inference tools', help: 'Maximum declared tools per inference request. The selected provider may support fewer tools.' },
  inferenceTokenLimit: { default: 32768, label: 'Max completion tokens', help: 'Maximum requested output tokens per inference. Provider output limits still apply; this does not increase model context.' },
  inferenceDefaultTokens: { default: 8192, label: 'Default completion tokens', help: 'Requested output tokens only when the caller omits max_tokens. Must not exceed Max completion tokens.' },
  dispatcherRequestBytes: { default: 1048576, label: 'Non-inference transport limit (bytes)', help: 'Maximum complete request and non-source response envelopes for protected operations other than inference. Source responses and inference use their separate admitted byte limits.' },
  sourceRequestChars: { default: 262144, label: 'Source request text limit', help: 'Maximum source request body length, counted in UTF-16 units. The complete request must also fit the non-inference byte limit.' },
  sourceUrlChars: { default: 16384, label: 'Source URL length limit', help: 'Maximum source URL length, counted in UTF-16 units. Approved HTTPS destinations and source scope remain mandatory.' },
  resolutionReadbackLimit: { default: 128, label: 'Max resolution readbacks', help: 'Maximum matching readback receipts submitted to resolve one uncertain operation. This never authorizes replay of the write.' },
  assessmentBytes: { default: 1048576, label: 'Final assessment limit (bytes)', help: 'Maximum serialized assessment, checkpoint or report size. A complete report requires confirmed outcomes and accounted operations.' },
  sourceTimeoutMs: { default: 30000, label: 'Source transport timeout (ms)', help: 'Maximum time for a generic source transport operation. The originally admitted authority deadline may end it sooner.' },
  driveTimeoutMs: { default: 120000, label: 'Non-SDK drive timeout (ms)', help: 'Maximum time for the separate non-SDK drive path. This is not the Dispatcher SDK inference deadline and cannot extend human authority.' },
  driveResponseBytes: { default: 1048576, label: 'Non-SDK drive response limit (bytes)', help: 'Maximum complete non-SDK drive response and serialized drive checkpoint/result update. The final assessment limit is independent.' },
} as const;
export type DispatcherCapacityKey = keyof typeof dispatcherCapacityFields;
export type DispatcherCapacityPolicy = Partial<Record<DispatcherCapacityKey, number>>;
export type DispatcherCapacities = Record<DispatcherCapacityKey, number>;
export const dispatcherCapacityKeys = Object.keys(dispatcherCapacityFields) as DispatcherCapacityKey[];
export function dispatcherCapacities(policy?: DispatcherCapacityPolicy): DispatcherCapacities {
  return Object.fromEntries(dispatcherCapacityKeys.map(key => [key, policy?.[key] ?? dispatcherCapacityFields[key].default])) as DispatcherCapacities;
}
export function validDispatcherCapacities(policy?: DispatcherCapacityPolicy): boolean {
  if (policy !== undefined && (!policy || typeof policy !== 'object' || Array.isArray(policy))) return false;
  if (!Object.entries(policy ?? {}).every(([key, value]) => Object.prototype.hasOwnProperty.call(dispatcherCapacityFields, key)
    && (value === undefined || (Number.isSafeInteger(value) && value > 0)))) return false;
  const limits = dispatcherCapacities(policy);
  return limits.inferenceDefaultTokens <= limits.inferenceTokenLimit;
}
export function pickDispatcherCapacities(policy: DispatcherCapacityPolicy): DispatcherCapacityPolicy {
  return Object.fromEntries(dispatcherCapacityKeys.filter(key => policy[key] !== undefined).map(key => [key, policy[key]]));
}
