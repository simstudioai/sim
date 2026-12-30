import { z } from 'zod'
import { ACCESS_REQUEST_TARGET_KINDS } from '@/lib/access-requests/targets'
import {
  ACCESS_REQUEST_STATUSES,
  accessRequestDiscoveryEntrySchema,
  accessRequestParamsSchema,
  accessRequestPreviewResponseSchema,
  accessRequestRecordSchema,
  accessRequestSettingsSchema,
  createAccessRequestBodySchema,
  previewAccessRequestQuerySchema,
  resolveAccessRequestBodySchema,
} from '@/lib/api/contracts/access-requests'
import {
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
  workspaceIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2RequestContextSchema } from '@/lib/api/contracts/v2/request-context'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SearchSchema,
  v2SortFields,
} from '@/lib/api/contracts/v2/shared'

const v2AccessRequestSchema = accessRequestRecordSchema.meta({ id: 'V2AccessRequest' })
const v2AccessRequestDiscoveryEntrySchema = accessRequestDiscoveryEntrySchema.meta({
  id: 'V2AccessRequestDiscoveryEntry',
})
const v2AccessRequestPreviewSchema = z.discriminatedUnion('resolutionKind', [
  accessRequestPreviewResponseSchema.options[0].meta({ id: 'V2PermissionAccessRequestPreview' }),
  accessRequestPreviewResponseSchema.options[1].meta({ id: 'V2CreditLimitAccessRequestPreview' }),
  accessRequestPreviewResponseSchema.options[2].meta({
    id: 'V2WorkspaceMembershipAccessRequestPreview',
  }),
  accessRequestPreviewResponseSchema.options[3].meta({
    id: 'V2WorkspaceBudgetAccessRequestPreview',
  }),
])

const v2OrganizationAccessRequestParamsSchema = z.object({
  organizationId: organizationIdSchema.describe('Organization that owns the access requests.'),
})
const v2WorkspaceAccessRequestParamsSchema = z.object({
  workspaceId: workspaceIdSchema.describe('Workspace in which the acting user requests access.'),
})
const v2OrganizationAccessRequestDetailParamsSchema =
  v2OrganizationAccessRequestParamsSchema.extend(accessRequestParamsSchema.shape)
const v2WorkspaceAccessRequestDetailParamsSchema = v2WorkspaceAccessRequestParamsSchema.extend(
  accessRequestParamsSchema.shape
)

const v2ListAccessRequestsQuerySchema = z
  .object({
    status: z
      .enum(ACCESS_REQUEST_STATUSES)
      .optional()
      .describe('Filter by request status; omit to include all statuses.'),
    ...v2SortFields(['createdAt', 'targetLabel'] as const, {
      sortBy: 'createdAt',
      sortOrder: 'desc',
    }),
    ...v2PaginationFields({ description: 'Maximum access requests to return per page.' }),
  })
  .strict()
const v2ListOrganizationAccessRequestsQuerySchema = v2ListAccessRequestsQuerySchema
  .extend({
    search: v2SearchSchema.describe(
      'Case-insensitive substring match against the target label or requester name or email.'
    ),
  })
  .strict()
const v2DiscoverAccessRequestsQuerySchema = z
  .object({
    search: v2SearchSchema.describe(
      'Case-insensitive substring match against the access item label.'
    ),
    targetKind: z
      .enum(ACCESS_REQUEST_TARGET_KINDS)
      .optional()
      .describe('Category of access to discover.'),
    state: z
      .enum(['allowed', 'requestable', 'unavailable'])
      .optional()
      .describe(
        'Filter by the current access of the acting user, or with `forUserId` the named member. Requestable items can be submitted for review.'
      ),
    forUserId: nonEmptyIdSchema
      .optional()
      .describe(
        'User identifier of the organization member to discover for, as they see it in Sim. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.'
      ),
    ...v2SortFields(['label'] as const, { sortBy: 'label', sortOrder: 'asc' }),
    ...v2PaginationFields({ description: 'Maximum access items to return per page.' }),
  })
  .strict()
const v2AccessRequestContextSchema = v2RequestContextSchema({
  externalRef: 'Your reference for the request, such as an approval or ticket identifier.',
  reason: 'Why your system filed the request. Stored with the request and its audit record.',
  context:
    'Your record of the request, stored with it and its audit record. Every field is optional. For organization owners and Admins, and organization API keys with `access-requests:create`.',
})

const v2CreateAccessRequestBodySchema = createAccessRequestBodySchema
  .omit({ scope: true })
  .extend({
    target: createAccessRequestBodySchema.shape.target.describe(
      'Target returned by Discover Workspace Access Requests or Discover Organization Access Requests. The target must currently be requestable.'
    ),
    reason: createAccessRequestBodySchema.shape.reason.describe(
      'Why the requester needs this access. Shown to reviewers.'
    ),
    requesterUserId: nonEmptyIdSchema
      .optional()
      .describe(
        'User identifier of the organization member to file the request for; the request is theirs. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.'
      ),
    context: v2AccessRequestContextSchema.optional(),
  })
  .strict()
export const v2ResolveAccessRequestBodySchema = z.discriminatedUnion('action', [
  resolveAccessRequestBodySchema.options[0].extend({
    action: z
      .literal('apply')
      .describe(
        'Apply the reviewed change to the governing group, member credit cap, workspace membership, or workspace credit budget.'
      ),
    expectedFingerprint:
      resolveAccessRequestBodySchema.options[0].shape.expectedFingerprint.describe(
        'Fingerprint from Preview Organization Access Request. Review its changes and impact before applying; a stale preview returns a conflict.'
      ),
    newLimitCredits: resolveAccessRequestBodySchema.options[0].shape.newLimitCredits.describe(
      'Required only for a usage-limit request: a whole-number credit cap greater than the current cap. Omit for other requests.'
    ),
    permission: resolveAccessRequestBodySchema.options[0].shape.permission.describe(
      'Only for a workspace membership request: the workspace permission to grant, at most the one requested and above any the requester holds. Omit to grant the requested permission.'
    ),
    newWorkspaceLimitCredits:
      resolveAccessRequestBodySchema.options[0].shape.newWorkspaceLimitCredits.describe(
        'Required only for a workspace credit budget request: the new monthly budget in whole credits, greater than the current budget. Omit for other requests.'
      ),
    outcome: resolveAccessRequestBodySchema.options[0].shape.outcome.describe(
      'Only for a permission request, and the same outcome the preview was taken with. `grant` gives only the people who asked the item and each prerequisite it needs, such as a model’s provider or a tool’s integration, through an access grant and changes no group; `workspace_grant` gives them to everyone in the workspace and its automated runs, and changes no group; `policy` changes the governing group for everyone it governs. Defaults to `policy`.'
    ),
    appliesIn: resolveAccessRequestBodySchema.options[0].shape.appliesIn,
    endsAt: resolveAccessRequestBodySchema.options[0].shape.endsAt,
    note: resolveAccessRequestBodySchema.options[0].shape.note,
  }),
  resolveAccessRequestBodySchema.options[1].extend({
    action: z
      .literal('decline')
      .describe('Decline the request without changing permissions, credit limits, or budgets.'),
    reason: resolveAccessRequestBodySchema.options[1].shape.reason.describe(
      'Required explanation for declining this request.'
    ),
  }),
])
const v2AccessRequestSettingsSchema = accessRequestSettingsSchema.extend({
  allowRequests: accessRequestSettingsSchema.shape.allowRequests.describe(
    'Allow new requests and approvals. Disabling requests preserves history and still allows cancellation and decline.'
  ),
})

const v2AccessRequestSettingsDataSchema = v2AccessRequestSettingsSchema.meta({
  id: 'V2AccessRequestSettings',
})

export const v2DiscoverWorkspaceAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/workspaces/[workspaceId]/access-requests/discovery',
  params: v2WorkspaceAccessRequestParamsSchema,
  query: v2DiscoverAccessRequestsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2AccessRequestDiscoveryEntrySchema) },
})

export const v2ListMyWorkspaceAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/workspaces/[workspaceId]/access-requests',
  params: v2WorkspaceAccessRequestParamsSchema,
  query: v2ListAccessRequestsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2AccessRequestSchema) },
})

export const v2CreateWorkspaceAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/workspaces/[workspaceId]/access-requests',
  params: v2WorkspaceAccessRequestParamsSchema,
  query: noInputSchema,
  body: v2CreateAccessRequestBodySchema,
  response: { mode: 'json', status: [201, 200], schema: v2DataResponse(v2AccessRequestSchema) },
})

export const v2CancelWorkspaceAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/workspaces/[workspaceId]/access-requests/[requestId]/cancel',
  params: v2WorkspaceAccessRequestDetailParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestSchema) },
})

export const v2DiscoverOrganizationAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-requests/discovery',
  params: v2OrganizationAccessRequestParamsSchema,
  query: v2DiscoverAccessRequestsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2AccessRequestDiscoveryEntrySchema) },
})

export const v2ListMyOrganizationAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-requests/mine',
  params: v2OrganizationAccessRequestParamsSchema,
  query: v2ListAccessRequestsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2AccessRequestSchema) },
})

export const v2CreateOrganizationAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/access-requests',
  params: v2OrganizationAccessRequestParamsSchema,
  query: noInputSchema,
  body: v2CreateAccessRequestBodySchema,
  response: { mode: 'json', status: [201, 200], schema: v2DataResponse(v2AccessRequestSchema) },
})

export const v2CancelOrganizationAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/cancel',
  params: v2OrganizationAccessRequestDetailParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestSchema) },
})

export const v2ListOrganizationAccessRequestsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-requests',
  params: v2OrganizationAccessRequestParamsSchema,
  query: v2ListOrganizationAccessRequestsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2AccessRequestSchema) },
})

export const v2PreviewOrganizationAccessRequestContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/preview',
  params: v2OrganizationAccessRequestDetailParamsSchema,
  query: previewAccessRequestQuerySchema.extend({
    outcome: previewAccessRequestQuerySchema.shape.outcome.describe(
      'Only for a permission request: preview giving the people who asked a grant (`grant`), giving the workspace one (`workspace_grant`), or changing the governing group (`policy`). The fingerprint covers the choice, so resolve with the same `outcome` and `appliesIn`. Defaults to `policy`.'
    ),
  }),
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestPreviewSchema) },
})

export const v2ResolveOrganizationAccessRequestContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve',
  params: v2OrganizationAccessRequestDetailParamsSchema,
  query: noInputSchema,
  body: v2ResolveAccessRequestBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestSchema) },
})

export const v2GetOrganizationAccessRequestSettingsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-requests/settings',
  params: v2OrganizationAccessRequestParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestSettingsDataSchema) },
})

export const v2UpdateOrganizationAccessRequestSettingsContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/access-requests/settings',
  params: v2OrganizationAccessRequestParamsSchema,
  query: noInputSchema,
  body: v2AccessRequestSettingsSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessRequestSettingsDataSchema) },
})
