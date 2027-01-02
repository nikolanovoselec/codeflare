/** Untrusted workspace input. Authority, identities, immutable pins and secrets come from the browser, never this envelope. */
import { z } from 'zod';
import { dispatcherCapacityKeys, piReasoningLevels, policySchema, type DispatcherCapacityKey } from './operator-management';

const positive = z.number().int().positive().safe();
const counter = z.number().int().nonnegative().safe();
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const profile = z.enum(['dispatcher', 'conductor']);
const text = (limit = 256) => z.string().min(1).max(limit).refine(value => value === value.trim());
const repositoryUrl = z.string().regex(/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/)
  .toLowerCase().refine(value => !value.endsWith('/.') && !value.endsWith('/..') && !value.endsWith('.git'));
const unique = <T extends z.ZodType>(item: T, max = 128) => z.array(item).max(max)
  .refine(items => new Set(items.map(value => JSON.stringify(value))).size === items.length);
const group = z.strictObject({ issuer: z.url({ protocol: /^https$/ }).max(2048), id: text() });
const grant = z.strictObject({ users: unique(z.email().max(320).toLowerCase()), groups: unique(group) });
const grants = { managers: grant, invokers: grant };
const selected = grant.extend({ mode: z.literal('selected') }).refine(value => !!(value.users.length || value.groups.length));
const audience = z.union([selected, grant.extend({ mode: z.enum(['nobody', 'everyone']) })
  .refine(value => !value.users.length && !value.groups.length)]);
const permissions = z.strictObject({ use: audience, createPrivate: audience, schedule: audience, manageShared: audience })
  .partial().refine(value => Object.keys(value).length > 0);
const portal = z.string().max(128).regex(/^mcp:[a-z][a-z0-9_-]{0,63}:[A-Za-z0-9_.-]+$/);
const capabilities = unique(z.union([z.enum(['session', 'pi', 'storage', 'inference', 'fetch']), portal]), 32);
const policy = policySchema.extend({ capabilities, resourceProfileId: id.nullable() });
const host = z.string().max(253).toLowerCase().refine(rule => {
  const name = rule.startsWith('*.') ? rule.slice(2) : rule;
  return name.includes('.') && !/^[\d.]+$/.test(name) && !name.endsWith('.localhost')
    && name.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
});
const limits = z.strictObject({ inference: z.boolean(), githubRead: z.boolean(), githubWrite: z.boolean(),
  httpHosts: unique(host), portalTools: unique(portal, 32), r2: z.boolean(), automatic: z.boolean() })
  .refine(value => !value.githubWrite || value.githubRead);
const ceiling = z.strictObject({ capabilities, resourceProfileIds: unique(id), sourceResponseBytes: positive })
  .partial().refine(value => Object.keys(value).length > 0);
const capacity = Object.fromEntries(dispatcherCapacityKeys.map(key => [key, positive.optional()])) as
  Record<DispatcherCapacityKey, z.ZodOptional<z.ZodNumber>>;
const target = { operatorId: id, revision: positive };
const installation = { ...target, installationId: id };
const publication = { ...target, releaseId: id, publicationRevision: counter };
const cursor = id.optional();
const commands = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('admin.list'), cursor, query: text().optional(), profile: profile.optional(),
    realm: z.enum(['internal', 'external']).optional(), state: z.enum(['enabled', 'disabled']).optional() }),
  z.strictObject({ action: z.literal('admin.detail'), operatorId: id }),
  z.strictObject({ action: z.literal('admin.assessUpdate'), operatorId: id, revision: positive, releaseId: id,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  z.strictObject({ action: z.literal('admin.options') }),
  z.strictObject({ action: z.literal('admin.access') }),
  z.strictObject({ action: z.literal('admin.setAccess'), revision: counter, permissions: permissions.optional(),
    capabilityLimits: z.strictObject({ private: limits, curated: limits }).optional(), ceiling: ceiling.optional(),
    allowLocalBuilds: z.boolean().optional() }).refine(value => value.allowLocalBuilds !== undefined
      || value.permissions || value.capabilityLimits || value.ceiling),
  z.strictObject({ action: z.literal('admin.submissions'), cursor }),
  z.strictObject({ action: z.literal('admin.review'), submissionId: id, revision: positive, cursor,
    decision: z.enum(['approve', 'changes']), feedback: text(2048).optional() })
    .refine(value => (value.decision === 'changes') === (value.feedback !== undefined)),
  z.strictObject({ action: z.literal('admin.publish'), ...publication, audience: selected.optional() }),
  z.strictObject({ action: z.literal('admin.withdraw'), ...publication }),
  z.strictObject({ action: z.literal('admin.rename'), ...target, displayName: text() }),
  z.strictObject({ action: z.literal('admin.register'), repositoryUrl, profile, ...grants, policy }),
  z.strictObject({ action: z.literal('admin.source'), ...target, repositoryUrl }),
  z.strictObject({ action: z.literal('admin.refresh'), ...target }),
  z.strictObject({ action: z.literal('admin.grants'), ...target, ...grants }),
  z.strictObject({ action: z.literal('admin.capabilities'), ...target, capabilities, ...capacity,
    inference: policy.shape.inference, sourceResponseBytes: positive.optional(), inferenceRequestBytes: positive.optional(),
    operationLimit: positive.optional(), submissionAttemptLimit: positive.optional(), loggingEnabled: z.boolean().optional() }),
  z.strictObject({ action: z.literal('admin.createInstallation'), ...target, name: text(), policy,
    piReasoningOverride: z.enum(piReasoningLevels).optional() }),
  z.strictObject({ action: z.literal('admin.promote'), ...installation, releaseId: id }),
  z.strictObject({ action: z.literal('admin.enable'), ...installation, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('admin.configure'), ...installation, policy: policy.optional(),
    piReasoningOverride: z.enum(piReasoningLevels).nullable().optional(),
    configuration: z.record(text(), z.json()).refine(value => Object.keys(value).length > 0).optional() })
    .refine(value => value.piReasoningOverride !== undefined || value.configuration || value.policy),
  z.strictObject({ action: z.literal('admin.recoveryPreview'), ...installation }),
  z.strictObject({ action: z.literal('admin.recoveryReset'), ...installation, preview: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
export type AdminCommand = z.infer<typeof commands>;

// Includes nested application edits. Neither credentials nor hidden control characters belong in a proposal or a label.
const credentialKey = /password|passwd|secret|credential|privatekey|apikey|accesskey|authorization|cookie|githubpat|token$|^(?:auth|pat|proto|constructor|prototype)$/i;
const unsafeText = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]|github_pat_|gh[pousr]_|\b(?:Bearer\s|sk-[A-Za-z0-9_-]{16})|-----BEGIN .*PRIVATE KEY|:\/\/[^/\s]*@|(?:token|secret|password|api[_-]?key)\s*[:=]/iu;
export const safeLabel = (value?: string) => value && value.length <= 256 && !unsafeText.test(value) && !value.includes('://') ? value : undefined;
export function safeRepository(value?: string | null) {
  if (!value || unsafeText.test(value)) return;
  const parsed = repositoryUrl.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
export function parseAdminCommand(command: unknown): AdminCommand {
  const encoded = JSON.stringify(command, (key, value: unknown) => {
    if (credentialKey.test(key.replace(/[-_ ]/g, '')) || unsafeText.test(key)
      || typeof value === 'string' && unsafeText.test(value) || value === undefined) throw Error();
    return value;
  });
  if (new TextEncoder().encode(encoded).length > 64 * 1024) throw Error();
  return commands.parse(JSON.parse(encoded));
}
