import { z } from 'zod'
import { connectorPermissionGrantsSchema } from '@/lib/api/contracts/knowledge/connector-permissions'
import {
  memberSeatClassSchema,
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
  organizationRoleSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2RequestContextSchema } from '@/lib/api/contracts/v2/request-context'
import {
  v2CursorListResponse,
  v2DataResponse,
  v2PaginationFields,
  v2SearchSchema,
  v2SortFields,
  v2TimestampSchema,
} from '@/lib/api/contracts/v2/shared'
import { workspacePermissionSchema } from '@/lib/api/contracts/workspaces'
import { workspaceBudgetUpdateSchema } from '@/lib/billing/application/usage-limit-validation'

export const v2OrganizationParamsSchema = z
  .object({
    organizationId: organizationIdSchema.describe('Organization identifier.'),
  })
  .strict()
export const v2OrganizationMemberParamsSchema = v2OrganizationParamsSchema.extend({
  userId: nonEmptyIdSchema.describe('User identifier of the organization member.'),
})
const v2OrganizationInvitationParamsSchema = v2OrganizationParamsSchema.extend({
  invitationId: nonEmptyIdSchema.describe('Invitation identifier.'),
})

const v2OrganizationSchema = z
  .object({
    id: z.string().describe('Organization identifier.'),
    name: z.string().describe('Organization display name.'),
    slug: z.string().describe('Organization slug.'),
    logo: z.string().nullable().describe('Organization logo URL, or null when unset.'),
    role: organizationRoleSchema.describe('The acting user’s role in this organization.'),
    createdAt: v2TimestampSchema.describe('When the organization was created.'),
  })
  .meta({
    id: 'V2Organization',
    title: 'Organization',
    description: 'An organization the acting user belongs to.',
  })

const SEAT_CLASS_DESCRIPTION = '`platform` uses a seat; `search` is Sim Search only and uses none.'

const v2OrganizationMemberSchema = z
  .object({
    userId: z
      .string()
      .describe('User identifier; use this identifier to update or remove the member.'),
    name: z.string().describe('Member display name.'),
    email: z.string().describe('Member email address.'),
    role: organizationRoleSchema.describe(
      'Organization role; separate from workspace permissions.'
    ),
    seatClass: memberSeatClassSchema.describe(SEAT_CLASS_DESCRIPTION),
    joinedAt: v2TimestampSchema.describe('When the user joined the organization.'),
  })
  .meta({
    id: 'V2OrganizationMember',
    title: 'Organization member',
    description: 'An organization membership identified by user ID.',
  })

const v2OrganizationWorkspaceIdentitySchema = z.object({
  id: z.string().describe('Workspace identifier.'),
  name: z.string().describe('Workspace display name.'),
})

const v2OrganizationWorkspaceKindSchema = z
  .enum(['team', 'member', 'managed'])
  .describe(
    "What the workspace is: `member` is a member's own member workspace, `managed` was created through Create organization workspace, and `team` is any other organization workspace."
  )

const v2OrganizationWorkspaceSchema = v2OrganizationWorkspaceIdentitySchema
  .extend({
    kind: v2OrganizationWorkspaceKindSchema,
    retiredAt: v2TimestampSchema
      .nullable()
      .describe(
        'When the member this member workspace belongs to left the organization or became Search-only, or null while it is active. A retired workspace is read-only and runs nothing.'
      ),
    member: z
      .object({
        userId: z.string().describe('User identifier of the member.'),
        name: z.string().describe('Member display name.'),
        email: z.string().describe('Member email address.'),
      })
      .nullable()
      .describe(
        "The member a member workspace belongs to, or null for other workspaces and for a retired one whose member's account was deleted."
      ),
  })
  .meta({
    id: 'V2OrganizationWorkspace',
    title: 'Organization workspace',
    description: 'A workspace owned by the organization.',
  })

const v2OrganizationInvitationWorkspaceSchema = v2OrganizationWorkspaceIdentitySchema
  .extend({
    permission: workspacePermissionSchema.describe(
      'Workspace permission offered by the invitation.'
    ),
    archivedAt: v2TimestampSchema
      .nullable()
      .describe('When the workspace was archived, or null while active.'),
  })
  .meta({
    id: 'V2OrganizationInvitationWorkspace',
    title: 'Organization invitation workspace',
    description:
      'A workspace grant attached to an invitation, separate from organization membership.',
  })

export const v2OrganizationInvitationSchema = z
  .object({
    id: z.string().describe('Invitation identifier.'),
    organizationId: z.string().describe('Organization that owns the invitation.'),
    email: z.string().describe('Email address of the invitee.'),
    role: z.enum(['member', 'admin']).describe('Organization role offered to an internal invitee.'),
    seatClass: memberSeatClassSchema.describe(
      `What an internal invitee joins with. ${SEAT_CLASS_DESCRIPTION}`
    ),
    kind: z
      .enum(['organization', 'workspace'])
      .describe('Whether the invitation originated from organization or workspace administration.'),
    membershipIntent: z
      .enum(['internal', 'external'])
      .describe('Whether acceptance joins the organization or grants workspace access only.'),
    status: z
      .enum(['pending', 'accepted', 'rejected', 'cancelled', 'expired'])
      .describe('Current invitation status; elapsed pending invitations are reported as expired.'),
    createdAt: v2TimestampSchema.describe('When the invitation was created.'),
    expiresAt: v2TimestampSchema.describe('When the invitation expires.'),
  })
  .meta({
    id: 'V2OrganizationInvitation',
    title: 'Organization invitation',
    description: 'Invitation metadata without its acceptance token.',
  })

const v2ListOrganizationsQuerySchema = z
  .object({
    search: v2SearchSchema.describe(
      'Case-insensitive substring match against the organization name.'
    ),
    ...v2SortFields(['name', 'createdAt'] as const, { sortBy: 'name', sortOrder: 'asc' }),
    ...v2PaginationFields({ description: 'Maximum organizations to return per page.' }),
  })
  .strict()
const v2ListOrganizationMembersQuerySchema = z
  .object({
    search: v2SearchSchema.describe(
      'Case-insensitive substring match against member name or email.'
    ),
    ...v2SortFields(['name', 'email', 'joinedAt'] as const, { sortBy: 'name', sortOrder: 'asc' }),
    ...v2PaginationFields({ description: 'Maximum members to return per page.' }),
  })
  .strict()
const v2ListOrganizationInvitationWorkspacesQuerySchema = z
  .object({
    search: v2SearchSchema.describe('Case-insensitive substring match against the workspace name.'),
    ...v2SortFields(['name', 'id'] as const, { sortBy: 'name', sortOrder: 'asc' }),
    ...v2PaginationFields({ description: 'Maximum workspaces to return per page.' }),
  })
  .strict()
const v2ListOrganizationWorkspacesQuerySchema = v2ListOrganizationInvitationWorkspacesQuerySchema
  .extend({
    search: v2SearchSchema.describe(
      'Case-insensitive substring match against the workspace name, or the name or email of the member a member workspace belongs to.'
    ),
    kind: v2OrganizationWorkspaceKindSchema
      .optional()
      .describe('Return only workspaces of this kind. Omit to include every kind.'),
    status: z
      .enum(['active', 'retired'])
      .optional()
      .describe(
        'Return only active workspaces, or only retired member workspaces. Omit to include both.'
      ),
    memberUserId: nonEmptyIdSchema
      .optional()
      .describe('Return only the member workspace of this member.'),
  })
  .strict()
const v2ListOrganizationInvitationsQuerySchema = z
  .object({
    search: v2SearchSchema.describe('Case-insensitive substring match against the invitee email.'),
    status: z
      .enum(['pending', 'accepted', 'rejected', 'cancelled', 'expired'])
      .optional()
      .describe('Filter by current invitation status. Omit to include all statuses.'),
    ...v2SortFields(['email', 'createdAt'] as const, { sortBy: 'createdAt', sortOrder: 'desc' }),
    ...v2PaginationFields({ description: 'Maximum invitations to return per page.' }),
  })
  .strict()
const v2UpdateOrganizationMemberBodySchema = z
  .object({
    role: z
      .enum(['member', 'admin'])
      .optional()
      .describe('New organization role. Ownership transfers use a separate operation.'),
    seatClass: memberSeatClassSchema
      .optional()
      .describe(
        `New seat class. ${SEAT_CLASS_DESCRIPTION} Switching to \`search\` ends the member's workspace access and hands what they own there to the organization owner; switching to \`platform\` returns \`409\` when no seat is available. Admins must be \`platform\`.`
      ),
  })
  .strict()
  .refine(
    (body) => body.role !== undefined || body.seatClass !== undefined,
    'Send role, seatClass, or both'
  )
const v2CreateOrganizationInvitationBodySchema = z
  .object({
    email: z
      .string()
      .trim()
      .min(1, 'email is required')
      .max(254, 'email cannot exceed 254 characters')
      .email('email must be a valid email address')
      .describe('Email address of the person to invite.'),
    role: z
      .enum(['member', 'admin'])
      .default('member')
      .describe(
        'Organization role to offer. Defaults to member; grants no workspace-specific permissions.'
      ),
    seatClass: memberSeatClassSchema
      .default('platform')
      .describe(
        `What the invitee joins with. ${SEAT_CLASS_DESCRIPTION} Admins must be \`platform\`.`
      ),
  })
  .strict()

const v2OrganizationWorkspaceRequestContextSchema = v2RequestContextSchema({
  externalRef:
    'Your reference for the request this fulfils, such as an approval or ticket identifier. Unique within the organization: repeating a call with the same reference and the same body returns the workspace it created; a different body, or a reference whose workspace was deleted, returns 409.',
  reason: 'Why the workspace is being created. Stored with the audit record.',
  context: 'The request this workspace fulfils. Every field is optional.',
})

const v2CreateOrganizationWorkspaceBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'name is required')
      .max(100, 'name cannot exceed 100 characters')
      .describe('Workspace display name.'),
    ownerUserId: nonEmptyIdSchema.describe(
      'User identifier of the organization member who owns the workspace and gets admin access to it.'
    ),
    permissionGroupId: nonEmptyIdSchema
      .optional()
      .describe(
        "Permission group of this organization that governs the workspace. The organization's default group already governs every workspace and cannot be named."
      ),
    creditLimit: workspaceBudgetUpdateSchema.shape.creditLimit
      .optional()
      .describe(
        "The workspace's monthly credit budget in whole credits, set with the workspace. Runs in the workspace then answer to it instead of member credit limits; organization limits still apply. An organization API key needs the usage-limits:write scope to send it. Omit for no budget."
      ),
    context: v2OrganizationWorkspaceRequestContextSchema.optional(),
  })
  .strict()

const v2CreatedOrganizationWorkspaceSchema = v2OrganizationWorkspaceIdentitySchema
  .extend({
    ownerUserId: z.string().describe('User identifier of the workspace owner.'),
    permissionGroupId: z
      .string()
      .nullable()
      .describe('Permission group that governs the workspace, or null when none was named.'),
    externalRef: z
      .string()
      .nullable()
      .describe('Your reference for the request, or null when none was given.'),
    createdAt: v2TimestampSchema.describe('When the workspace was created.'),
  })
  .meta({
    id: 'V2CreatedOrganizationWorkspace',
    title: 'Created organization workspace',
    description:
      'A workspace the organization created. Only organization owners and admins can delete it.',
  })

export const v2ListOrganizationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations',
  query: v2ListOrganizationsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationSchema) },
})
export const v2GetOrganizationContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationSchema) },
})
export const v2ListOrganizationWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/workspaces',
  params: v2OrganizationParamsSchema,
  query: v2ListOrganizationWorkspacesQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationWorkspaceSchema) },
})
export const v2CreateOrganizationWorkspaceContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/workspaces',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  body: v2CreateOrganizationWorkspaceBodySchema,
  response: {
    mode: 'json',
    status: [201, 200],
    schema: v2DataResponse(v2CreatedOrganizationWorkspaceSchema),
  },
})
export type V2CreateOrganizationWorkspaceBody = z.output<
  typeof v2CreateOrganizationWorkspaceBodySchema
>
export type V2CreatedOrganizationWorkspace = z.output<typeof v2CreatedOrganizationWorkspaceSchema>
export const v2ListOrganizationMembersContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/members',
  params: v2OrganizationParamsSchema,
  query: v2ListOrganizationMembersQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationMemberSchema) },
})
export const v2UpdateOrganizationMemberContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/members/[userId]',
  params: v2OrganizationMemberParamsSchema,
  query: noInputSchema,
  body: v2UpdateOrganizationMemberBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationMemberSchema) },
})
export const v2RemoveOrganizationMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/members/[userId]',
  params: v2OrganizationMemberParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z
        .object({
          userId: z.string().describe('User removed from the organization.'),
          deleted: z
            .literal(true)
            .describe('Whether membership and organization workspace access were removed.'),
        })
        .meta({
          id: 'V2OrganizationMemberDeletion',
          title: 'Organization member removal',
          description: 'Acknowledges removal of an organization member.',
        })
    ),
  },
})
export const v2ListOrganizationInvitationsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/invitations',
  params: v2OrganizationParamsSchema,
  query: v2ListOrganizationInvitationsQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationInvitationSchema) },
})
export const v2CreateOrganizationInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/invitations',
  params: v2OrganizationParamsSchema,
  query: noInputSchema,
  body: v2CreateOrganizationInvitationBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationInvitationSchema), status: 201 },
})
export const v2GetOrganizationInvitationContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]',
  params: v2OrganizationInvitationParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationInvitationSchema) },
})
export const v2ListOrganizationInvitationWorkspacesContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]/workspaces',
  params: v2OrganizationInvitationParamsSchema,
  query: v2ListOrganizationInvitationWorkspacesQuerySchema,
  response: { mode: 'json', schema: v2CursorListResponse(v2OrganizationInvitationWorkspaceSchema) },
})
export const v2RevokeOrganizationInvitationContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]',
  params: v2OrganizationInvitationParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z
        .object({
          id: z.string().describe('Revoked invitation identifier.'),
          status: z
            .literal('cancelled')
            .describe('Revocation cancels the invitation and prevents acceptance.'),
        })
        .meta({
          id: 'V2OrganizationInvitationRevocation',
          title: 'Organization invitation revocation',
          description: 'Acknowledges cancellation of a pending invitation.',
        })
    ),
  },
})
export const v2ResendOrganizationInvitationContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]/resend',
  params: v2OrganizationInvitationParamsSchema,
  query: noInputSchema,
  body: noInputSchema.optional().default({}),
  response: { mode: 'json', schema: v2DataResponse(v2OrganizationInvitationSchema) },
})

const searchSourceParamsSchema = v2OrganizationParamsSchema.extend({
  sourceId: nonEmptyIdSchema.max(255).describe('Identifier of the configured Search source.'),
})
const searchSourceRevisionResponse = v2DataResponse(
  z
    .object({ revision: z.number().int().nonnegative().describe('Current permission revision.') })
    .meta({
      id: 'SearchSourcePermissionRevision',
      title: 'Search source permission revision',
      description: 'Revision of this source’s permission grants.',
    })
)

export const v2GetSearchSourcePermissionsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions',
  params: searchSourceParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: searchSourceRevisionResponse },
})

export const v2ReplaceSearchSourcePermissionsContract = defineRouteContract({
  method: 'PUT',
  path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions',
  params: searchSourceParamsSchema,
  query: noInputSchema,
  body: z.strictObject({
    discoveryId: z
      .uuid()
      .optional()
      .describe('Completed permission discovery for this source and revision.'),
    expectedRevision: z
      .number()
      .int()
      .nonnegative()
      .describe('Permission revision read before exporting the grants.'),
    permissions: connectorPermissionGrantsSchema.describe(
      'Complete permission grants in the source provider’s format.'
    ),
  }),
  response: { mode: 'json', schema: searchSourceRevisionResponse },
})
