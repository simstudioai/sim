import { z } from 'zod'
import { PLATFORM_FEATURES } from '@/lib/permission-groups/features'
import {
  FILE_SHARE_AUTH_TYPES,
  isReleasedConfigKey,
  PERMISSION_GROUP_FIELDS,
  PERMISSION_GROUP_RESTRICTION_KEYS,
} from '@/lib/permission-groups/fields'
import type { AccessRequestTarget as DomainAccessRequestTarget } from '@/ee/access-requests/lib/targets'

const targetIdSchema = z
  .string()
  .min(1, 'Target ID cannot be empty')
  .max(512)
  .describe('Identifier returned by access discovery.')
const fingerprintSchema = z.string().min(1, 'A current preview is required').max(128)

/** Canonical validators for the target and decision JSON persisted with a request. */
export const storedAccessRequestTargetSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('feature').describe('Kind of access being requested.'),
      configKey: z
        .enum(PLATFORM_FEATURES.map((feature) => feature.configKey))
        /** What the public API lists. An unreleased key is accepted, as one may be stored. */
        .meta({
          enum: PLATFORM_FEATURES.map(({ configKey }) => configKey).filter(isReleasedConfigKey),
        })
        .describe('Feature restriction key returned by access discovery.'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('integration').describe('Kind of access being requested.'),
      id: targetIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('provider').describe('Kind of access being requested.'),
      id: targetIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('model').describe('Kind of access being requested.'),
      id: targetIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('tool').describe('Kind of access being requested.'),
      id: targetIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('knowledge_connector').describe('Kind of access being requested.'),
      id: targetIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('file_share_auth').describe('Kind of access being requested.'),
      id: z.enum(FILE_SHARE_AUTH_TYPES).describe('Authentication mode to request.'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('chat_deploy_auth').describe('Kind of access being requested.'),
      id: z.enum(FILE_SHARE_AUTH_TYPES).describe('Authentication mode to request.'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('usage_limit').describe('Kind of access being requested.'),
      id: z
        .literal('member')
        .describe('Request an increase to the acting user’s member credit cap.'),
    })
    .strict(),
]) satisfies z.ZodType<DomainAccessRequestTarget>
const storedAccessRequestPolicyValueSchema = z.union([
  z.boolean(),
  PERMISSION_GROUP_FIELDS.allowedIntegrations.readSchema,
])

export const storedAccessRequestPolicyChangeSchema = z
  .object({
    configKey: z
      .enum(PERMISSION_GROUP_RESTRICTION_KEYS)
      .meta({ enum: PERMISSION_GROUP_RESTRICTION_KEYS.filter(isReleasedConfigKey) })
      .describe('Permission restriction changed by approval.'),
    label: z.string().min(1).max(512).describe('Human-readable permission name.'),
    before: storedAccessRequestPolicyValueSchema.describe('Current value of the restriction.'),
    after: storedAccessRequestPolicyValueSchema.describe('Value after applying the request.'),
  })
  .superRefine((change, context) => {
    const schema = PERMISSION_GROUP_FIELDS[change.configKey].readSchema
    for (const side of ['before', 'after'] as const) {
      if (!schema.safeParse(change[side]).success) {
        context.addIssue({
          code: 'custom',
          path: [side],
          message: `Invalid ${side} value for ${change.configKey}`,
        })
      }
    }
  })

export const storedAccessRequestDecisionSchema = z.object({
  resolutionKind: z
    .enum(['permission', 'usage_limit'])
    .describe('Whether approval changes group permissions or a member credit cap.'),
  changes: z
    .array(storedAccessRequestPolicyChangeSchema)
    .max(PERMISSION_GROUP_RESTRICTION_KEYS.length)
    .describe('Permission changes applied to the governing group.'),
  impact: z
    .object({
      memberCount: z.number().int().nonnegative().describe('Number of affected members.'),
      workspaceCount: z.number().int().nonnegative().describe('Number of affected workspaces.'),
      workspaceNames: z
        .array(z.string())
        .max(100)
        .describe('Names of affected workspaces, capped at 100.'),
      truncated: z
        .boolean()
        .describe('Whether the workspace-name list is truncated; counts include the full impact.'),
    })
    .describe('Members and workspaces affected by approval.'),
  group: z
    .object({
      id: z.string().min(1).max(128).describe('Governing group identifier.'),
      name: z.string().describe('Governing group name.'),
    })
    .nullable()
    .describe('Group affected by a permission approval; null for credit-cap changes.'),
  currentLimitCredits: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .describe('Current member credit cap; null for permission changes.'),
  newLimitCredits: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .describe('Applied member credit cap; null before approval or for permission changes.'),
  fingerprint: fingerprintSchema.describe(
    'Fingerprint binding approval to this policy and membership snapshot.'
  ),
})
export type AccessRequestDecision = z.output<typeof storedAccessRequestDecisionSchema>

/**
 * The filer's own record of a request, stored with it and its audit record. The same shape as the
 * request context of `POST /api/v2/organizations/{id}/workspaces`.
 */
export const storedAccessRequestContextSchema = z
  .object({
    externalRef: z
      .string()
      .trim()
      .min(1, 'context.externalRef cannot be empty')
      .max(200, 'context.externalRef cannot exceed 200 characters')
      .optional()
      .describe('Your reference for the request, such as an approval or ticket identifier.'),
    reason: z
      .string()
      .trim()
      .max(2000, 'context.reason cannot exceed 2000 characters')
      .optional()
      .describe('Why your system filed the request.'),
    approvedBy: z
      .string()
      .trim()
      .max(320, 'context.approvedBy cannot exceed 320 characters')
      .optional()
      .describe('Who approved the request, as your system names them.'),
    evidence: z
      .array(
        z.string().trim().min(1).max(2048, 'Each evidence entry cannot exceed 2048 characters')
      )
      .max(20, 'context.evidence cannot have more than 20 entries')
      .optional()
      .describe('Links or notes supporting the request.'),
  })
  .strict()
export type AccessRequestFilingContext = z.output<typeof storedAccessRequestContextSchema>
