import { z } from 'zod';
import { canInvokeOperator, canManageOperator, inOperatorAudience } from '../lib/access';
import type { VerifiedHumanAccessClaims } from '../lib/jwt';
import type { ManagementExecutionSelection } from './registry';

/** A published registration, not a private import, submitted definition or central timer.
 * The Registry supplies the global manager audience only for eligible Catalog selections. */
export function canDelegateCatalogReview(human: VerifiedHumanAccessClaims, selection: ManagementExecutionSelection) {
  const { installation, operator, release, sourceLimits, reviewManagers } = selection;
  return !!reviewManagers && !!installation.personalOwnerKey && installation.catalog === true
    && installation.enabled && operator.profile === 'dispatcher' && !!operator.catalogAudience && !!operator.scheduleAudience
    && sourceLimits?.automatic === true && inOperatorAudience(human, operator.scheduleAudience)
    && canInvokeOperator(human, operator) && canManageOperator(human, operator, reviewManagers)
    && release.requestedCapabilities.includes('catalog-review') && operator.policy.capabilities.includes('catalog-review')
    && installation.policy.capabilities.includes('catalog-review');
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const revision = z.number().int().positive().safe();
const pin = z.strictObject({ id, revision, controlsRevision: revision, fingerprint: digest, bundleDigest: digest, manifestDigest: digest });
export const catalogReviewRequest = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('pending'), cursor: id.nullable() }),
  z.strictObject({ operation: z.literal('decide'), pin, decision: z.enum(['approve', 'flag']), reason: z.string().trim().min(1).max(2048) }),
]);
export type CatalogReviewRequest = z.infer<typeof catalogReviewRequest>;

/** Only administrators see the decision trace, never the application or submitter. */
export interface AutomaticReview {
  decision: 'approve' | 'flag'; reason: string; manager: string; at: string;
  reviewerId: string; reviewerReleaseId: string; activityId: string;
}
