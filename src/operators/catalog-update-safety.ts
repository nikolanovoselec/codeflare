import type { SubmissionFacts } from './catalog-submission';
import type { CatalogUpdateCandidate } from './catalog-update';
import { parseVerifiedDispatcherSource } from './distribution';

type Access = Pick<SubmissionFacts, 'permissions' | 'capabilities' | 'destinations' | 'setup'>;
type Evidence = Access & Pick<CatalogUpdateCandidate, 'fingerprint' | 'bundleDigest' | 'sourceCommit'>;
const added = (before: string[], after: string[]) => after.filter(item => !before.includes(item));

// Indicators for a human reviewer, not a sandbox verdict. Never expose package-authored code, text or labels as instructions.
const indicators = {
  'dynamic-code': /\b(?:eval|Function|import)\s*\(/u,
  'encoded-data': /\b(?:atob|fromCharCode)\s*\(|\bbase64\b/u,
  'hidden-text': /[\u202a-\u202e\u2066-\u2069]/u,
  network: /\b(?:fetch|WebSocket|connect)\s*\(|https?:\/\//u,
};
type Indicator = keyof typeof indicators;
export type CatalogAssessment = ReturnType<typeof assessCatalogUpdate>;

/** Called only on a re-acquired, digest-verified package after the exact candidate fence. */
export function assessCatalogUpdate(previous: Access, candidate: Evidence, verifiedBytes: Uint8Array) {
  const { fingerprint, sourceCommit, bundleDigest } = candidate;
  const json = new TextDecoder('utf-8', { fatal: true }).decode(verifiedBytes);
  const { modules } = parseVerifiedDispatcherSource(json, sourceCommit);
  const scripts = Object.values(modules).flatMap(module => 'js' in module ? [module.js] : []);
  const signals = (Object.keys(indicators) as Indicator[]).filter(key => scripts.some(script => indicators[key].test(script)));
  const addedPermissions = added(previous.permissions, candidate.permissions);
  const addedCapabilities = added(previous.capabilities, candidate.capabilities);
  const addedDestinations = added(previous.destinations, candidate.destinations);
  const addedSetup = added(previous.setup, candidate.setup);
  const expanded = addedPermissions.length + addedCapabilities.length + addedDestinations.length + addedSetup.length > 0;
  const hold = signals.includes('dynamic-code') || signals.includes('hidden-text') || addedPermissions.includes('GitHub write');
  const recommendation: 'hold' | 'review' | 'low-risk' = hold ? 'hold' : expanded || signals.length ? 'review' : 'low-risk';
  return { fingerprint, sourceCommit, bundleDigest, recommendation, modulesChecked: scripts.length, signals,
    addedPermissions, addedCapabilities, addedDestinations, addedSetup };
}
