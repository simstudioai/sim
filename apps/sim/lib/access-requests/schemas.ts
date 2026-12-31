import { z } from 'zod'
import type {
  AccessRequestTarget as DomainAccessRequestTarget,
  StoredAccessRequestTarget,
  WorkspaceMembershipTarget,
} from '@/lib/access-requests/targets'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { creditLimitSchema } from '@/lib/billing/application/usage-limit-validation'
import { PLATFORM_FEATURES } from '@/lib/permission-groups/features'
import {
  FILE_SHARE_AUTH_TYPES,
  isReleasedConfigKey,
  PERMISSION_GROUP_FIELDS,
  PERMISSION_GROUP_RESTRICTION_KEYS,
} from '@/lib/permission-groups/fields'

const targetIdSchema = z
  .string()
  .min(1, 'Target ID cannot be empty')
  .max(512)
  .describe('Identifier returned by access discovery.')
const fingerprintSchema = z.string().min(1, 'A current preview is required').max(128)

/** How an approved permission request is applied. */
export const ACCESS_REQUEST_OUTCOMES = ['grant', 'workspace_grant', 'policy'] as const
export type AccessRequestApplyOutcome = (typeof ACCESS_REQUEST_OUTCOMES)[number]

/** Where a `grant` outcome gives its people the item. */
export const ACCESS_REQUEST_GRANT_PLACES = ['workspace', 'everywhere'] as const
export type AccessRequestGrantPlace = (typeof ACCESS_REQUEST_GRANT_PLACES)[number]

export const workspacePermissionSchema = z.enum(['admin', 'write', 'read'])

/** The targets discovery lists and the request API accepts. */
export const requestableAccessRequestTargetSchema = z.discriminatedUnion('kind', [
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
  z
    .object({
      kind: z.literal('workspace_usage_limit').describe('Kind of access being requested.'),
      id: z
        .literal('workspace')
        .describe(
          'Request a higher monthly credit budget for the workspace. Only its admins can request one, and only while it has a budget.'
        ),
    })
    .strict(),
]) satisfies z.ZodType<DomainAccessRequestTarget>

const workspaceMembershipTargetSchema = z
  .object({
    kind: z.literal('workspace_membership').describe('Kind of access being requested.'),
    id: z.literal('member').describe('Add the requester to the request’s workspace.'),
    permission: workspacePermissionSchema.describe('Workspace permission the inviter asked for.'),
  })
  .strict() satisfies z.ZodType<WorkspaceMembershipTarget>

/**
 * Canonical validators for the target and decision JSON persisted with a request. A stored
 * target may also be one another flow files, such as a workspace invitation that needs approval.
 */
export const storedAccessRequestTargetSchema = z.discriminatedUnion('kind', [
  ...requestableAccessRequestTargetSchema.options,
  workspaceMembershipTargetSchema,
]) satisfies z.ZodType<StoredAccessRequestTarget>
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

/** One person's access to one workspace, as a membership request asks for or approval set it. */
export const workspaceMembershipChangeSchema = z.object({
  workspace: z
    .object({
      id: z.string().min(1).max(128).describe('Workspace identifier.'),
      name: z.string().describe('Workspace name.'),
    })
    .describe('Workspace the requester joins.'),
  requestedPermission: workspacePermissionSchema.describe('Permission the inviter asked for.'),
  currentPermission: workspacePermissionSchema
    .nullable()
    .describe('The requester’s permission in the workspace before approval; null for none.'),
  appliedPermission: workspacePermissionSchema
    .nullable()
    .describe('Permission approval set, at most the requested one; null before approval.'),
})
export type WorkspaceMembershipChange = z.output<typeof workspaceMembershipChangeSchema>

/** A workspace's monthly credit budget, as a budget request asks to raise it or approval set it. */
export const workspaceBudgetChangeSchema = z.object({
  workspace: z
    .object({
      id: z.string().min(1).max(128).describe('Workspace identifier.'),
      name: z.string().describe('Workspace name.'),
    })
    .describe('Workspace whose budget the request raises.'),
  currentLimitCredits: creditLimitSchema
    .nullable()
    .describe(
      'The workspace’s monthly credit budget before approval; null once it has none. Approval requires a higher newWorkspaceLimitCredits.'
    ),
  creditsUsed: creditLimitSchema.describe(
    'Credits counted against the budget this budget month, when the preview was read or the request applied.'
  ),
  appliedLimitCredits: creditLimitSchema
    .nullable()
    .describe('The monthly credit budget approval set; null before approval.'),
})
export type WorkspaceBudgetChange = z.output<typeof workspaceBudgetChangeSchema>

export const storedAccessRequestDecisionSchema = z.object({
  resolutionKind: z
    .enum(['permission', 'usage_limit', 'workspace_membership', 'workspace_usage_limit'])
    .describe(
      'Whether approval changes group permissions, a member credit cap, one person’s workspace access, or a workspace’s credit budget.'
    ),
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
  membership: workspaceMembershipChangeSchema
    .nullable()
    .default(null)
    .describe('The workspace access a membership approval set; null for other requests.'),
  workspaceBudget: workspaceBudgetChangeSchema
    .nullable()
    .default(null)
    .describe('The workspace credit budget a budget approval set; null for other requests.'),
  outcome: z
    .enum(ACCESS_REQUEST_OUTCOMES)
    .nullable()
    .default(null)
    .describe(
      'How a permission request is applied: `grant` gives the requester an access grant, `workspace_grant` gives everyone in the workspace and its automated runs one, `policy` changes the governing group for everyone it governs. Null for other requests and for permission requests approved before grants existed, which changed the group.'
    ),
  appliesIn: z
    .enum(ACCESS_REQUEST_GRANT_PLACES)
    .nullable()
    .default(null)
    .describe(
      'Where a `grant` outcome applies: only the request’s workspace, or every workspace whose group marks the item requestable. Null for other outcomes and for approvals recorded before this was kept, which applied where the request was made.'
    ),
  grant: z
    .object({
      id: z.string().min(1).max(128).describe('Access grant identifier.'),
      name: z.string().describe('Access grant name.'),
      /** A value no approval writes any more reads as absent, so its stored decision stays readable. */
      change: z
        .enum(['created', 'items_added'])
        .optional()
        .catch(undefined)
        .describe(
          'What approval did: created the grant, or added the item to one an earlier approval created. Absent in a preview, and when approval added the requester to a shared grant.'
        ),
      items: z
        .array(z.string())
        .optional()
        .describe(
          'The item keys this approval added to the grant: the requested item and each prerequisite it needs that the grant did not already hold. Absent for approvals recorded before this was kept.'
        ),
    })
    .nullable()
    .default(null)
    .describe(
      'The access grant a `grant` or `workspace_grant` outcome used: the requester’s personal grant, a shared grant they were added to, or the workspace’s grant. Null otherwise, in a preview, and when the access was already there.'
    ),
})
export type AccessRequestDecision = z.output<typeof storedAccessRequestDecisionSchema>

/**
 * Reads back a filer's request context, which `v2RequestContextSchema` validated on the way in.
 * Lenient on purpose: no length limits, and unknown fields are dropped rather than refused, so a
 * stored context stays readable whatever that schema later accepts.
 */
export const storedAccessRequestContextSchema = z.object({
  externalRef: z.string().optional().describe('The filer’s reference for the request.'),
  reason: z.string().optional().describe('Why the filer filed the request.'),
  approvedBy: z.string().optional().describe('Who approved the request, as the filer names them.'),
  evidence: z.array(z.string()).optional().describe('Links or notes supporting the request.'),
}) satisfies z.ZodType<V2RequestContext>
export type AccessRequestFilingContext = z.output<typeof storedAccessRequestContextSchema>
