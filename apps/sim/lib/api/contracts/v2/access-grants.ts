import { z } from 'zod'
import {
  accessGrantDetailSchema,
  accessGrantImpactSchema,
  accessGrantSchema,
  accessItemHoldersQuerySchema,
  accessItemHoldersSchema,
  addAccessGrantMembersBodySchema,
  createAccessGrantBodySchema,
  effectiveAccessQuerySchema,
  effectiveAccessSchema,
  listAccessGrantsQuerySchema,
  updateAccessGrantBodySchema,
} from '@/lib/api/contracts/access-grants'
import {
  MAX_ID_LENGTH,
  noInputSchema,
  nonEmptyIdSchema,
  organizationIdSchema,
} from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2CursorListResponse, v2DataResponse } from '@/lib/api/contracts/v2/shared'

const v2AccessGrantOrganizationParamsSchema = z.object({
  organizationId: organizationIdSchema.describe('Organization that owns the grants.'),
})
const v2AccessGrantParamsSchema = v2AccessGrantOrganizationParamsSchema.extend({
  grantId: nonEmptyIdSchema.max(MAX_ID_LENGTH).describe('Access grant identifier.'),
})
const v2AccessGrantMemberParamsSchema = v2AccessGrantParamsSchema.extend({
  userId: nonEmptyIdSchema.max(MAX_ID_LENGTH).describe('User identifier of the person to remove.'),
})
const v2OrganizationMemberParamsSchema = v2AccessGrantOrganizationParamsSchema.extend({
  userId: nonEmptyIdSchema
    .max(MAX_ID_LENGTH)
    .describe('User identifier of the organization member.'),
})

const v2AccessGrantSchema = accessGrantSchema.meta({
  id: 'V2AccessGrant',
  title: 'Access grant',
  description:
    'Items given to named people and a directory group on top of the permission group that governs them, everywhere or in chosen workspaces, until an optional end date.',
})

const v2AccessGrantWithImpactSchema = z
  .object({
    grant: accessGrantDetailSchema.describe('The grant, with the people it names by hand.'),
    impact: accessGrantImpactSchema,
  })
  .meta({
    id: 'V2AccessGrantWithImpact',
    title: 'Access grant with impact',
    description: 'A grant with the people it names by hand, and how far it reaches.',
  })

export const v2ListAccessGrantsContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-grants',
  params: v2AccessGrantOrganizationParamsSchema,
  query: listAccessGrantsQuerySchema,
  response: {
    mode: 'json',
    schema: v2CursorListResponse(v2AccessGrantSchema, { paged: false }),
  },
})

export const v2CreateAccessGrantContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/access-grants',
  params: v2AccessGrantOrganizationParamsSchema,
  query: noInputSchema,
  body: createAccessGrantBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessGrantWithImpactSchema), status: 201 },
})

export const v2GetAccessGrantContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
  params: v2AccessGrantParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessGrantWithImpactSchema) },
})

export const v2UpdateAccessGrantContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
  params: v2AccessGrantParamsSchema,
  query: noInputSchema,
  body: updateAccessGrantBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessGrantWithImpactSchema) },
})

export const v2DeleteAccessGrantContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
  params: v2AccessGrantParamsSchema,
  query: noInputSchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z
        .object({
          id: z.string().describe('Identifier of the deleted grant.'),
          deleted: z.literal(true).describe('Whether the grant was deleted.'),
        })
        .meta({
          id: 'V2AccessGrantDeletion',
          title: 'Access grant deletion',
          description: 'Acknowledges that the grant was deleted.',
        })
    ),
  },
})

export const v2AddAccessGrantMembersContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]/members',
  params: v2AccessGrantParamsSchema,
  query: noInputSchema,
  body: addAccessGrantMembersBodySchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessGrantWithImpactSchema) },
})

export const v2RemoveAccessGrantMemberContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]',
  params: v2AccessGrantMemberParamsSchema,
  query: noInputSchema,
  response: { mode: 'json', schema: v2DataResponse(v2AccessGrantWithImpactSchema) },
})

export const v2ListAccessItemHoldersContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/access-grants/holders',
  params: v2AccessGrantOrganizationParamsSchema,
  query: accessItemHoldersQuerySchema,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      accessItemHoldersSchema.meta({
        id: 'V2AccessItemHolders',
        title: 'Access item holders',
        description: 'Who has an item at a place, and why.',
      })
    ),
  },
})

export const v2GetMemberEffectiveAccessContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/organizations/[organizationId]/members/[userId]/effective-access',
  params: v2OrganizationMemberParamsSchema,
  query: effectiveAccessQuerySchema.omit({ userId: true }),
  response: {
    mode: 'json',
    schema: v2DataResponse(
      effectiveAccessSchema.meta({
        id: 'V2EffectiveAccess',
        title: 'Effective access',
        description:
          'Every setting a member has at a place, with the permission group or grants that decided it.',
      })
    ),
  },
})
