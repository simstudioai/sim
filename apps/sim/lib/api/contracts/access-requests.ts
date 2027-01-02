import { z } from 'zod'
import {
  ACCESS_REQUEST_MAX_ID_LENGTH,
  ACCESS_REQUEST_MAX_OFFSET,
  ACCESS_REQUEST_MAX_SEARCH_LENGTH,
} from '@/lib/access-requests/constants'
import { ACCESS_GRANTED_FOR, ACCESS_REQUESTED_FOR } from '@/lib/access-requests/requested-for'
import {
  ACCESS_REQUEST_GRANT_PLACES,
  ACCESS_REQUEST_OUTCOMES,
  requestableAccessRequestTargetSchema,
  storedAccessRequestContextSchema,
  storedAccessRequestDecisionSchema,
  storedAccessRequestPolicyChangeSchema,
  storedAccessRequestTargetSchema,
  workspaceBudgetChangeSchema,
  workspaceMembershipChangeSchema,
  workspacePermissionSchema,
} from '@/lib/access-requests/schemas'
import {
  ACCESS_REQUEST_TARGET_KINDS,
  type AccessRequestScope as DomainAccessRequestScope,
} from '@/lib/access-requests/targets'
import {
  organizationIdSchema,
  withMissingFieldMessage,
  workspaceIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { PERMISSION_GROUP_RESTRICTION_KEYS } from '@/lib/permission-groups/fields'

export const ACCESS_REQUEST_STATUSES = [
  'pending',
  'fulfilled',
  'declined',
  'cancelled',
  'closed',
] as const

const ACCESS_REQUEST_PAGE_SIZE = 50
const ACCESS_REQUEST_MAX_PAGE_SIZE = 100

const requestIdSchema = z
  .string()
  .min(1, 'Request ID cannot be empty')
  .max(ACCESS_REQUEST_MAX_ID_LENGTH)
  .describe('Access request identifier.')
const reasonSchema = z.string().trim().max(1000, 'Reason must be at most 1000 characters')
const fingerprintSchema = z.string().min(1, 'A current preview is required').max(128)
const usageLimitSchema = z
  .number()
  .int('Credit limit must be a whole number')
  .positive()
  .max(Number.MAX_SAFE_INTEGER)

/** A target a member can discover and request. */
const accessRequestTargetSchema = requestableAccessRequestTargetSchema
export type AccessRequestTarget = z.output<typeof accessRequestTargetSchema>
/** A stored request's target, which may also be one another flow filed. */
export type AccessRequestRecordTarget = z.output<typeof storedAccessRequestTargetSchema>

const accessRequestScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('workspace'), workspaceId: workspaceIdSchema }).strict(),
  z.object({ kind: z.literal('organization'), organizationId: organizationIdSchema }).strict(),
]) satisfies z.ZodType<DomainAccessRequestScope>
export type AccessRequestScope = z.output<typeof accessRequestScopeSchema>

const paginationShape = {
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ACCESS_REQUEST_MAX_PAGE_SIZE)
    .default(ACCESS_REQUEST_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).max(ACCESS_REQUEST_MAX_OFFSET).default(0),
}

const discoveryShape = {
  ...paginationShape,
  search: z.string().trim().max(ACCESS_REQUEST_MAX_SEARCH_LENGTH).optional(),
  targetKind: z.enum(ACCESS_REQUEST_TARGET_KINDS).optional(),
  targetKey: z.string().min(1, 'Target key cannot be empty').max(2048).optional(),
  state: z.enum(['allowed', 'requestable', 'unavailable']).optional(),
}

const discoverAccessRequestsQuerySchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('workspace'), workspaceId: workspaceIdSchema, ...discoveryShape })
    .strict(),
  z
    .object({
      kind: z.literal('organization'),
      organizationId: organizationIdSchema,
      ...discoveryShape,
    })
    .strict(),
])
export type DiscoverAccessRequestsQuery = z.input<typeof discoverAccessRequestsQuerySchema>

const listMyAccessRequestsQuerySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('workspace'),
      workspaceId: workspaceIdSchema,
      ...paginationShape,
      requestId: requestIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('organization'),
      organizationId: organizationIdSchema,
      ...paginationShape,
      requestId: requestIdSchema.optional(),
    })
    .strict(),
])

const accessRequestedForSchema = z
  .enum(ACCESS_REQUESTED_FOR)
  .describe(
    'Whom access is for: `requester` in the place they asked, `requester_everywhere` in every workspace whose permission group marks the item requestable, or `workspace` for everyone in the workspace and its automated runs.'
  )

export const createAccessRequestBodySchema = z
  .object({
    scope: accessRequestScopeSchema,
    target: accessRequestTargetSchema,
    reason: reasonSchema.default(''),
    requestedFor: accessRequestedForSchema
      .optional()
      .describe(
        'Whom to request access for, one of the item’s `choices` from discovery. Defaults to `workspace` for an item only automated runs use, such as a trigger, and to `requester` otherwise. People asking for the same workspace and item share one entry, decided once.'
      ),
  })
  .strict()
export type CreateAccessRequestBody = z.input<typeof createAccessRequestBodySchema>

export const accessRequestParamsSchema = z.object({ requestId: requestIdSchema })

const cancelAccessRequestBodySchema = z.object({ scope: accessRequestScopeSchema }).strict()

const organizationAccessRequestParamsSchema = z.object({
  id: organizationIdSchema,
})

const organizationAccessRequestDetailParamsSchema = organizationAccessRequestParamsSchema.extend({
  requestId: requestIdSchema,
})

export const listOrganizationAccessRequestsQuerySchema = z
  .object({
    ...paginationShape,
    search: z.string().trim().max(ACCESS_REQUEST_MAX_SEARCH_LENGTH).optional(),
    status: z.enum(ACCESS_REQUEST_STATUSES).optional(),
  })
  .strict()

const accessRequestOutcomeSchema = z
  .enum(ACCESS_REQUEST_OUTCOMES)
  .describe(
    'For a permission request: `grant` gives only the people who asked the item and each prerequisite it needs, such as a model’s provider or a tool’s integration, through an access grant and changes no group; `workspace_grant` gives them to everyone in the request’s workspace and its automated runs, and changes no group; `policy` changes their governing group for everyone it governs. Defaults to `policy`.'
  )

const accessRequestAppliesInSchema = z
  .enum(ACCESS_REQUEST_GRANT_PLACES)
  .describe(
    'For a `grant` outcome: `workspace` applies the grant only in the request’s workspace, `everywhere` in every workspace whose permission group marks the item requestable, and outside workspaces. Defaults to what was asked for.'
  )

/** What a reviewer chooses before previewing a permission request; the fingerprint covers it. */
export const previewAccessRequestQuerySchema = z
  .object({
    outcome: accessRequestOutcomeSchema.optional(),
    appliesIn: accessRequestAppliesInSchema.optional(),
  })
  .strict()

export const resolveAccessRequestBodySchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('apply'),
      expectedFingerprint: withMissingFieldMessage(
        fingerprintSchema,
        'expectedFingerprint is required; preview the request before applying it'
      ),
      newLimitCredits: usageLimitSchema.optional(),
      permission: workspacePermissionSchema
        .optional()
        .describe(
          'For a workspace membership request: the permission to grant, at most the one requested. Omit to grant the requested permission.'
        ),
      newWorkspaceLimitCredits: usageLimitSchema
        .optional()
        .describe(
          'For a workspace credit budget request: the new monthly budget in whole credits, above the current one.'
        ),
      outcome: accessRequestOutcomeSchema
        .optional()
        .describe(
          'For a permission request: the outcome the preview was taken with. `grant` gives only the people who asked the item and its prerequisites; `workspace_grant` gives them to the workspace and its automated runs; `policy` changes the governing group. Defaults to `policy`.'
        ),
      appliesIn: accessRequestAppliesInSchema.optional(),
      endsAt: z.iso
        .datetime({ offset: true })
        .optional()
        .describe(
          'For a `grant` or `workspace_grant` outcome: when access through the grant ends, in the future. Omit for access that does not end.'
        ),
      note: reasonSchema
        .min(1, 'Note cannot be empty')
        .optional()
        .describe('A note to everyone who asked, shown in Sim with the approval.'),
    })
    .strict(),
  z
    .object({
      action: z.literal('decline'),
      reason: withMissingFieldMessage(
        reasonSchema.min(1, 'Explain why this request was declined'),
        'reason is required when declining a request'
      ),
    })
    .strict(),
])
export type ResolveAccessRequestBody = z.input<typeof resolveAccessRequestBodySchema>

export const accessRequestSettingsSchema = z.object({ allowRequests: z.boolean() }).strict()

/** A person or organization API key that filed or decided a request. */
function accessRequestPartySchema(kindDescription: string, nameDescription: string) {
  return z.object({
    kind: z.enum(['user', 'organization_api_key']).describe(kindDescription),
    id: z
      .string()
      .nullable()
      .describe('User or organization API key identifier; null once it has been deleted.'),
    name: z.string().describe(nameDescription),
  })
}

export const accessRequestRecordSchema = z.object({
  id: requestIdSchema.describe('Access request identifier.'),
  organizationId: organizationIdSchema.describe('Organization that owns the request.'),
  workspaceId: workspaceIdSchema
    .nullable()
    .describe('Workspace where access was requested; null for an organization-level request.'),
  target: storedAccessRequestTargetSchema.describe(
    'The requested feature, integration, model, tool, authentication mode, member credit cap, workspace membership, or workspace credit budget.'
  ),
  targetLabel: z.string().min(1).max(512).describe('Human-readable name of the requested access.'),
  reason: reasonSchema.describe('Reason supplied by the requester.'),
  status: z.enum(ACCESS_REQUEST_STATUSES).describe('Current request status.'),
  decisionReason: reasonSchema
    .nullable()
    .describe(
      'Explanation for a declined or closed request, or the approver’s note on a fulfilled one; null when none was recorded.'
    ),
  createdAt: z.iso.datetime().describe('When the request was submitted.'),
  decidedAt: z.iso
    .datetime()
    .nullable()
    .describe('When the request was resolved; null while pending.'),
  groupName: z
    .string()
    .nullable()
    .describe(
      'Name of the governing group when the request was submitted; null for credit-cap, workspace credit budget, and workspace membership requests.'
    ),
  requester: z
    .object({
      id: z.string().min(1).max(128).describe('Requester user identifier.'),
      name: z.string().nullable().describe('Requester display name.'),
      email: z.string().max(320).describe('Requester email address.'),
    })
    .describe('User the request is for.'),
  requestedFor: accessRequestedForSchema,
  grantedFor: z
    .enum(ACCESS_GRANTED_FOR)
    .nullable()
    .describe(
      'Whom approval gave access to, which can differ from `requestedFor`: also `group` for everyone the permission group governs. Null until a permission request is fulfilled, and for a group change approved before this was kept.'
    ),
  requesters: z
    .array(
      z.object({
        requestId: requestIdSchema.describe('Their own request.'),
        id: z.string().min(1).max(128).describe('User identifier.'),
        name: z.string().nullable().describe('Display name.'),
        email: z.string().max(320).describe('Email address.'),
        reason: reasonSchema.describe('Reason they gave.'),
        createdAt: z.iso.datetime().describe('When they asked.'),
      })
    )
    .describe(
      'Everyone who asked for the same workspace and item, decided together, oldest first. Only the requester, except when an approver reads a `workspace` request.'
    ),
  filedBy: accessRequestPartySchema(
    'Whether an organization owner or admin, or an organization API key, filed it.',
    'Name of the user or key when the request was filed.'
  )
    .nullable()
    .describe('Who filed the request for the requester; null when the requester filed it.'),
  decidedBy: accessRequestPartySchema(
    'Whether a person (an organization owner or admin, or the requester or filer cancelling it) or an organization API key decided it.',
    'Name of the user or key when the request was decided.'
  )
    .nullable()
    .describe(
      'Who decided the request; null while pending, when it closed on its own (such as by expiry), and for requests decided before Sim recorded deciders.'
    ),
  context: storedAccessRequestContextSchema
    .nullable()
    .describe('The request context the filer recorded; null when none was given.'),
})
export type AccessRequestRecord = z.output<typeof accessRequestRecordSchema>
export type AccessRequestStatus = AccessRequestRecord['status']

export const accessRequestDiscoveryEntrySchema = z.object({
  target: accessRequestTargetSchema.describe(
    'Pass this target unchanged to Create Access Request.'
  ),
  label: z.string().min(1).max(512).describe('Human-readable access item name.'),
  state: z
    .enum(['allowed', 'requestable', 'unavailable'])
    .describe('Whether access is already allowed, can be requested, or is unavailable.'),
  reason: z
    .string()
    .max(1000)
    .nullable()
    .describe('Why access is unavailable or restricted; null when no explanation is needed.'),
  pendingRequestId: requestIdSchema
    .nullable()
    .describe('Existing pending request for this item; null when none exists.'),
  pendingRequestByAnother: z
    .boolean()
    .describe(
      'Whether the pending request is another member’s. A workspace has one credit budget request at a time, shared by its admins; only its requester sees it among their requests.'
    ),
  choices: z
    .array(
      z.object({
        requestedFor: accessRequestedForSchema,
        state: z
          .enum(['allowed', 'requestable', 'unavailable'])
          .describe('Whether they already have it, can request it, or cannot.'),
        reason: z
          .string()
          .max(1000)
          .nullable()
          .describe('Why it is unavailable or restricted; null when no explanation is needed.'),
        pendingRequestId: requestIdSchema
          .nullable()
          .describe('The person’s own pending request for this choice; null when none exists.'),
        openEntry: z
          .object({
            requestedBy: z.string().describe('Who asked first.'),
            createdAt: z.iso.datetime().describe('When they asked.'),
          })
          .nullable()
          .describe(
            'Someone else’s open request for the workspace, which requesting joins; null when none exists or the person cannot request it.'
          ),
      })
    )
    .describe('Whom the item can be requested for here, the default first. Empty for limits.'),
})
export type AccessRequestDiscoveryEntry = z.output<typeof accessRequestDiscoveryEntrySchema>

const discoverAccessRequestsResponseSchema = z.object({
  enabled: z.boolean(),
  organizationId: organizationIdSchema.nullable(),
  entries: z.array(accessRequestDiscoveryEntrySchema).max(ACCESS_REQUEST_MAX_PAGE_SIZE),
  total: z.number().int().nonnegative(),
  hasMore: z.boolean(),
})

const accessRequestListResponseSchema = z.object({
  requests: z.array(accessRequestRecordSchema).max(ACCESS_REQUEST_MAX_PAGE_SIZE),
  total: z.number().int().nonnegative(),
  hasMore: z.boolean(),
})

const accessRequestResponseSchema = z.object({ request: accessRequestRecordSchema })

const accessRequestPolicyChangeSchema = storedAccessRequestPolicyChangeSchema
export type AccessRequestPolicyChange = z.output<typeof accessRequestPolicyChangeSchema>

const previewShape = {
  newLimitCredits: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .describe(
      'Applied member credit cap for a fulfilled request; null before approval and for other requests.'
    ),
  request: accessRequestRecordSchema.describe('Access request being reviewed.'),
  changes: z
    .array(accessRequestPolicyChangeSchema)
    .max(PERMISSION_GROUP_RESTRICTION_KEYS.length)
    .describe('Permission changes proposed for the whole governing group.'),
  impact: storedAccessRequestDecisionSchema.shape.impact,
  fingerprint: fingerprintSchema.describe(
    'Pass to Resolve Organization Access Request after reviewing the changes and impact.'
  ),
  canApply: z.boolean().describe('Whether this request can currently be approved.'),
  unavailableReason: z
    .string()
    .max(1000)
    .nullable()
    .describe('Why approval is unavailable; null when canApply is true.'),
}

export const accessRequestPreviewResponseSchema = z.discriminatedUnion('resolutionKind', [
  z.object({
    ...previewShape,
    resolutionKind: z
      .literal('permission')
      .describe(
        'Approval gives the requester or the workspace the item through an access grant, or changes the governing permission group, as `outcome` says.'
      ),
    group: storedAccessRequestDecisionSchema.shape.group,
    currentLimitCredits: z.null().describe('Not applicable to permission changes.'),
    outcome: z
      .enum(ACCESS_REQUEST_OUTCOMES)
      .describe(
        'The outcome this preview and its fingerprint are for: `grant` (impact is the people who asked), `workspace_grant` (impact is everyone in the workspace) or `policy` (impact is everyone the group governs).'
      ),
    outcomes: z
      .array(z.enum(ACCESS_REQUEST_OUTCOMES))
      .describe('The outcomes this request can be approved with; empty once it is fulfilled.'),
    appliesIn: z
      .enum(ACCESS_REQUEST_GRANT_PLACES)
      .nullable()
      .describe('Where a `grant` outcome applies; null for other outcomes.'),
    grant: storedAccessRequestDecisionSchema.shape.grant,
    grantPlaces: z
      .object({
        appliesEverywhere: z
          .boolean()
          .describe(
            'Whether the grant applies everywhere: in every workspace whose permission group marks the item requestable, and outside workspaces. True for a request made outside any workspace.'
          ),
        workspaceIds: z
          .array(z.string())
          .describe('The workspaces it applies in, when it does not apply everywhere.'),
      })
      .nullable()
      .describe(
        'Where a `grant` or `workspace_grant` outcome gives the item; null for `policy` and for a fulfilled request.'
      ),
    grantItems: z
      .array(
        z.object({
          key: z.string().describe('The item key.'),
          label: z.string().describe('What the item is called.'),
          includedForKey: z
            .string()
            .nullable()
            .describe(
              'The requested item this one is a prerequisite of; null for the requested item itself.'
            ),
        })
      )
      .nullable()
      .describe(
        'What a `grant` or `workspace_grant` outcome gives: the requested item and each prerequisite it needs, such as a model’s provider or a tool’s integration. Each one is turned on for whoever it gives access to. Null for `policy` and for a fulfilled request.'
      ),
    alreadyAvailable: z
      .boolean()
      .describe(
        'For a `grant` or `workspace_grant` outcome: true when whoever it gives access to can already use the item and its prerequisites there, through their group or grants. Approving then fulfills the request without writing a grant. False otherwise.'
      ),
  }),
  z.object({
    ...previewShape,
    resolutionKind: z
      .literal('usage_limit')
      .describe('Approval raises the requester’s member credit cap.'),
    group: z.null().describe('Credit-cap requests do not change a permission group.'),
    currentLimitCredits: z
      .number()
      .finite()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .describe('Current member credit cap. Approval requires a higher newLimitCredits.'),
  }),
  z.object({
    ...previewShape,
    resolutionKind: z
      .literal('workspace_membership')
      .describe('Approval adds the requester to one workspace.'),
    group: z.null().describe('Membership requests do not change a permission group.'),
    currentLimitCredits: z.null().describe('Not applicable to membership requests.'),
    membership: workspaceMembershipChangeSchema.describe(
      'The workspace, the permission asked for, and the requester’s current permission there.'
    ),
  }),
  z.object({
    ...previewShape,
    resolutionKind: z
      .literal('workspace_usage_limit')
      .describe('Approval raises the workspace’s monthly credit budget.'),
    group: z.null().describe('Workspace credit budget requests do not change a permission group.'),
    currentLimitCredits: z
      .null()
      .describe('Not applicable to workspace credit budget requests; see workspaceBudget.'),
    workspaceBudget: workspaceBudgetChangeSchema.describe(
      'The workspace, its current monthly credit budget and the credits used against it this month, and the budget approval set.'
    ),
  }),
])
export type AccessRequestPreviewResponse = z.output<typeof accessRequestPreviewResponseSchema>

export const discoverAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/access-requests/discovery',
  query: discoverAccessRequestsQuerySchema,
  response: { mode: 'json', schema: discoverAccessRequestsResponseSchema },
})

export const listMyAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/access-requests',
  query: listMyAccessRequestsQuerySchema,
  response: { mode: 'json', schema: accessRequestListResponseSchema },
})

export const createAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/access-requests',
  body: createAccessRequestBodySchema,
  response: { mode: 'json', schema: accessRequestResponseSchema },
})

export const cancelAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/access-requests/[requestId]/cancel',
  params: accessRequestParamsSchema,
  body: cancelAccessRequestBodySchema,
  response: { mode: 'json', schema: accessRequestResponseSchema },
})

export const listOrganizationAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-requests',
  params: organizationAccessRequestParamsSchema,
  query: listOrganizationAccessRequestsQuerySchema,
  response: { mode: 'json', schema: accessRequestListResponseSchema },
})

export const previewAccessRequestContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-requests/[requestId]/preview',
  params: organizationAccessRequestDetailParamsSchema,
  query: previewAccessRequestQuerySchema,
  response: { mode: 'json', schema: accessRequestPreviewResponseSchema },
})

export const resolveAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/access-requests/[requestId]/resolve',
  params: organizationAccessRequestDetailParamsSchema,
  body: resolveAccessRequestBodySchema,
  response: {
    mode: 'json',
    schema: accessRequestResponseSchema.extend({
      changed: z
        .boolean()
        .describe('False when the request was already resolved, so this decision was not applied.'),
    }),
  },
})

export const getAccessRequestSettingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/access-requests/settings',
  params: organizationAccessRequestParamsSchema,
  response: { mode: 'json', schema: accessRequestSettingsSchema },
})

export const updateAccessRequestSettingsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/organizations/[id]/access-requests/settings',
  params: organizationAccessRequestParamsSchema,
  body: accessRequestSettingsSchema,
  response: { mode: 'json', schema: accessRequestSettingsSchema },
})
